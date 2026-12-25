"""一部片的声音：每个角色的声音、每句对白、每个镜头的音效、整片的配乐。

声音由 VoxCPM、MMAudio、ACE-Step 做，这里只排任务、把做好的记到镜头和项目上，时间线照着摆。
"""
from __future__ import annotations

import json
import logging
import random
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.ai_director import DirectorError
from adapters.media_engine import find_ffmpeg_binary, probe_media

from . import production, quality, series_ledger
from .helpers import lay_sounds, load_config, pace_of
from .models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, ShotModel, TakeModel


def shots_of(db: Session, project_id: str) -> list[ShotModel]:
    return list(db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)))


def person(db: Session, project: ProjectModel, name: str, make: bool = False) -> CharacterBibleModel | None:
    row = db.scalar(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id, CharacterBibleModel.name == name))
    if row is None and project.series_id:
        inherited = db.scalar(select(CharacterBibleModel).where(CharacterBibleModel.series_id == project.series_id, CharacterBibleModel.name == name).order_by(CharacterBibleModel.project_id.is_not(None), CharacterBibleModel.created_at))
        if not make:
            return inherited
        row = CharacterBibleModel(
            project_id=project.id, series_id=project.series_id, name=name,
            appearance=inherited.appearance if inherited else "",
            costume=inherited.costume if inherited else "",
            ref_asset_ids=list(inherited.ref_asset_ids or []) if inherited else [],
            voice_profile=dict(inherited.voice_profile or {}) if inherited else {},
            lora_lock_id=inherited.lora_lock_id if inherited else None,
        )
        db.add(row)
        db.flush()
    elif row is None and make:
        row = CharacterBibleModel(project_id=project.id, series_id=project.series_id, name=name, voice_profile={})
        db.add(row)
        db.flush()
    return row


def voice_of(db: Session, project: ProjectModel, name: str) -> dict[str, Any]:
    prof = series_ledger.find_series_character(db, project, name) if name else None
    return dict(prof.voice_profile or {}) if prof else {}


def _job(db: Session, project_id: str, kind: str, params: dict[str, Any], note: dict[str, Any], files: list[str], key: str | None = None) -> JobModel:
    return production.add_job(db, project_id, kind, {**params, "seed": random.randrange(2**31), "sound": note}, asset_ids=files, idempotency_key=key)


def audition(db: Session, project: ProjectModel, name: str, say: str, key: str | None = None) -> JobModel:
    """照描述给角色造一个声音，念一段试听。"""
    row = person(db, project, name, make=True)
    row.voice_profile = {**(row.voice_profile or {}), "say": say}
    return _job(db, project.id, "audio.tts", {"text": load_config("sound.json")["voice_line"], "control": say}, {"what": "voice", "who": name}, [], key)


def speak(db: Session, project: ProjectModel, shot: ShotModel, index: int, key: str | None = None) -> JobModel:
    """念一句：角色定过声音就用那个声音，语气照剧本写的来。"""
    line = shot.sound_cues[index]
    voice = voice_of(db, project, line.get("who", ""))
    how = "，".join(x for x in ("" if voice.get("asset_id") else voice.get("say", ""), line.get("how", "")) if x)
    return _job(db, project.id, "audio.tts", {"text": line["text"], **({"control": how} if how else {})}, {"what": "line", "shot_id": shot.id, "index": index, "text": line["text"]}, [voice["asset_id"]] if voice.get("asset_id") else [], key)


def foley(db: Session, project: ProjectModel, shot: ShotModel, want: str, key: str | None = None) -> JobModel:
    """看着画面配动作声和环境声。"""
    film = shot.preview_url.split("/")[-2]
    seconds = float(shot.duration_frames / production.project_fps(project))
    return _job(db, project.id, "audio.sfx", {"prompt": want, "duration_s": seconds}, {"what": "foley", "shot_id": shot.id}, [film], key)


def lips(db: Session, project: ProjectModel, shot: ShotModel, key: str | None = None) -> JobModel:
    """照配好的对白改口型：先把这个镜头的几句按各自的时刻混成一条和画面一样长的声音，再交给 MuseTalk。"""
    film = db.get(AssetModel, shot.preview_url.split("/")[-2])
    lines, long = [x for x in shot.sound_cues if x.get("say")], film.media_info["duration_s"]
    files = [production.vault().object_path(db.get(AssetModel, x["say"]["asset_id"]).sha256) for x in lines]
    each = [f"[{i}]atempo={pace_of(x):.4f},adelay={round(x['at'] * 1000)}:all=1,asetpts=N/SR/TB,apad=whole_dur={long:.3f},atrim=0:{long:.3f}[a{i}]" for i, x in enumerate(lines)]
    mix = "".join(f"[a{i}]" for i in range(len(lines))) + f"amix=inputs={len(lines)}:normalize=0[out]"
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "said.wav"
        subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", *(a for f in files for a in ("-i", str(f))), "-filter_complex", ";".join([*each, mix]), "-map", "[out]", "-ar", "48000", str(out)], check=True, timeout=120)
        _, size, digest = production.vault().store_bytes(out.read_bytes())
        said = AssetModel(project_id=project.id, sha256=digest, size=size, mime="audio/wav", media_info=probe_media(out), source={"origin": "sound"}, original_name=f"镜头 {shot.order_index} 对白.wav")
    db.add(said)
    db.flush()
    job = _job(db, project.id, "audio.lip", {}, {"what": "lips", "shot_id": shot.id}, [film.id, said.id], key)
    now = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
    db.add(TakeModel(shot_id=shot.id, job_id=job.id, input_digest=job.input_digest, params={"source": "lips", "seen": (now.scores if now else None) or []}, model_lock_ids=job.model_ids))
    return job


def listen(db: Session, project: ProjectModel, shot: ShotModel, language: str) -> JobModel:
    """自己的素材里有人说话：听出来，写成这个镜头的对白和字幕。"""
    return _job(db, project.id, "asr.transcribe", {"language": language}, {"what": "heard", "shot_id": shot.id}, [shot.preview_url.split("/")[-2]])


def score(db: Session, project: ProjectModel, tags: str, lyrics: str = "", key: str | None = None) -> JobModel:
    total = sum(s.duration_frames for s in shots_of(db, project.id)) / production.project_fps(project)
    return _job(db, project.id, "audio.music", {"prompt": tags, "duration_s": max(10.0, float(total)), **({"lyrics": lyrics} if lyrics else {})}, {"what": "music"}, [], key)


def music_brief(project: ProjectModel, shots: list[ShotModel], want: str) -> str:
    """AI 照剧情想配乐该是什么样。"""
    d = production.director(project.id)
    context = {"片名": project.title, "故事": (project.script_data or {}).get("logline") or project.prompt, "镜头": [{"秒": round(float(s.duration_frames / production.project_fps(project))), "画面": (s.camera or {}).get("summary") or s.title} for s in shots]}
    return d.consult("music_brief", d.question("music_brief", context, want), production.director_dir(project))["tags"]


def cast_voices(db: Session, project: ProjectModel, run_id: str, existing: dict[str, JobModel]) -> list[JobModel]:
    """自动成片出片之前：每个要开口的人先定好一个声音，全片都用它。"""
    speakers = dict.fromkeys(x["who"] for s in shots_of(db, project.id) for x in s.sound_cues or [] if x.get("who"))
    todo = [(n, v) for n in speakers if not (v := voice_of(db, project, n)).get("asset_id") and v.get("say") and f"{run_id}:voice:{n}" not in existing]
    return [audition(db, project, n, v["say"], f"{run_id}:voice:{n}") for n, v in todo] if todo and production.can_do(db, "audio.tts") else []


def finish(db: Session, project: ProjectModel, run_id: str, existing: dict[str, JobModel]) -> list[JobModel]:
    """自动成片出完片：画面自己带声音的不动；没声音的、说的不是那句词的，或者用户要求全部重新配音的，配对白、对口型、配音效；最后配乐。"""
    able = {k: production.can_do(db, k) for k in ("audio.tts", "audio.sfx", "audio.lip")}
    first, then = [], []
    for shot in shots_of(db, project.id):
        film = db.get(AssetModel, shot.preview_url.split("/")[-2]) if shot.preview_url else None
        if film is None or shot.locked or not film.mime.startswith("video/"):
            continue
        quiet, lines = not (film.media_info or {}).get("audio"), shot.sound_cues or []
        redo = project.settings.get("auto_dub") or quality.unspoken(db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None)
        key = f"{run_id}:{{}}:{shot.id}".format
        if able["audio.tts"] and (quiet or redo):
            first += [speak(db, project, shot, i, key(f"say{i}")) for i, x in enumerate(lines) if not x.get("say") and key(f"say{i}") not in existing]
        if able["audio.sfx"] and quiet and not (shot.camera or {}).get("foley") and key("foley") not in existing:
            first.append(foley(db, project, shot, "", key("foley")))
        if able["audio.lip"] and any(x.get("say") for x in lines) and any(key(f"say{i}") in existing for i in range(len(lines))) and key("lips") not in existing:
            then.append((shot, key("lips")))
    return first or [lips(db, project, s, k) for s, k in then] or auto_music(db, project, run_id, existing)


def auto_music(db: Session, project: ProjectModel, run_id: str, existing: dict[str, JobModel]) -> list[JobModel]:
    """自动成片：镜头都妥了、还没有配乐，就照剧情配一段。没有能做的电脑或者没想出来，就不配，不耽误成片。"""
    key = f"{run_id}:music"
    if not project.settings.get("auto_music", True) or project.settings.get("music") or key in existing or not production.can_do(db, "audio.music"):
        return []
    shots = shots_of(db, project.id)
    try:
        return [score(db, project, music_brief(project, shots, ""), key=key)]
    except (DirectorError, ValueError):
        logging.exception("没想出配乐，这次先不配")
        return []


def voices_for(db: Session, project: ProjectModel, shot: ShotModel, most: int) -> tuple[list[str], str]:
    """这个镜头里说话的人，谁有定好的声音就把样本带上；提示词里按说话先后写明哪段样本是谁。"""
    cfg = load_config("platform.json")["voice_reference"]
    speakers = list(dict.fromkeys(x["who"] for x in shot.sound_cues or [] if x.get("who")))
    known = [(i, v["asset_id"]) for i, name in enumerate(speakers, 1) if (v := voice_of(db, project, name)).get("asset_id") and db.get(AssetModel, v["asset_id"])][: min(most, cfg["max"])]
    return [a for _, a in known], " ".join(cfg["note"].format(n=n, speaker=i) for n, (i, _) in enumerate(known, 1))


def talk(db: Session, job: JobModel) -> list[JobModel]:
    """口播：话念好了，接着让照片里的人开口说；太长的换能分段接着算的那个模型。"""
    if job.kind != "audio.tts" or not job.params.get("photo") or not job.outputs:
        return []
    act = next(k for k in load_config("quick.json")["kinds"] if k["id"] == job.params["made"])["then"]
    photo, voice = db.get(AssetModel, job.params["photo"]), db.get(AssetModel, job.outputs[0])
    long = voice.media_info["duration_s"]
    look = production.frame(production.shape(photo), act["megapixels"])
    model = act["long"] if long > act["over_seconds"] else act["model"]
    return [production.add_job(db, job.project_id, "video.generate", {"prompt": act["prompt"], "duration_s": long, "seed": random.randrange(2**31), "made": job.params["made"], **look}, asset_ids=[photo.id, voice.id], model_ids=[model], as_is=True)]


def on_job_done(db: Session, job: JobModel) -> None:
    note = (job.params or {}).get("sound")
    project = db.get(ProjectModel, job.project_id) if note else None
    if project is None or not job.outputs:
        return
    asset = db.get(AssetModel, job.outputs[0])
    if note["what"] == "heard":
        shot = db.get(ShotModel, note["shot_id"])
        heard = next(a for a in (db.get(AssetModel, i) for i in job.outputs) if a.original_name.endswith(".json"))
        if shot is None:
            return
        length = float(shot.duration_frames / production.project_fps(project))
        said = json.loads(production.vault().object_path(heard.sha256).read_text(encoding="utf-8"))["segments"]
        shot.sound_cues = [{"at": round(s["start"], 2), "seconds": round(min(s["end"], length) - s["start"], 2), "text": s["text"].strip()} for s in said if s["start"] < length - 0.2 and s["text"].strip()]
        db.flush()
        lay_sounds(project, shots_of(db, project.id))
        return
    if note["what"] == "lips":
        shot, take = db.get(ShotModel, note["shot_id"]), db.scalar(select(TakeModel).where(TakeModel.job_id == job.id))
        if shot is not None and take is not None and not shot.locked:
            shot.selected_take_id, shot.camera = take.id, {**(shot.camera or {}), "lips": asset.id}
            production.show_on_shot(db, shot, asset.id)
        return
    if note["what"] == "voice":
        row = person(db, project, note["who"], make=True)
        row.voice_profile = {**(row.voice_profile or {}), "asset_id": asset.id, "consent": None}
        return
    made = {"asset_id": asset.id, "seconds": (asset.media_info or {}).get("duration_s") or probe_media(production.vault().object_path(asset.sha256))["duration_s"]}
    if note["what"] == "music":
        project.settings = {**project.settings, "music": {**made, "tags": job.params.get("prompt", "")}}
    else:
        shot = db.get(ShotModel, note["shot_id"])
        if shot is None:
            return
        if note["what"] == "foley":
            shot.camera = {**(shot.camera or {}), "foley": made}
        else:
            lines = json.loads(json.dumps(shot.sound_cues or []))
            if note["index"] >= len(lines) or lines[note["index"]]["text"] != note["text"]:
                return  # 念的时候词已经改了，这一条不算
            lines[note["index"]]["say"] = made
            shot.sound_cues = lines
            shot.camera = {k: v for k, v in (shot.camera or {}).items() if k != "lips"}  # 换了配音，口型要重新对
            if not (shot.camera or {}).get("own_sound"):  # 重新配了对白，原来片子里的说话声就先关掉，免得两个人一起说
                shot.camera = {**(shot.camera or {}), "own_sound": "off"}
    db.flush()
    lay_sounds(project, shots_of(db, project.id))
