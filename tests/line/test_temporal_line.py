"""真线检查：真 Temporal 服务端 + 真主控进程 + 真执行机进程 + 真 FFmpeg，不用替身。

环境变量 TEMPORAL_SERVER_EXE 指向官方 temporal-server（安装包里装的就是它）。
"""
from __future__ import annotations

import hashlib
import json
import os
import socket
import subprocess
import time
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[2]
BIN = "Scripts" if os.name == "nt" else "bin"
HOST = "http://127.0.0.1:18101"


def _wait(check, seconds: float, what: str):
    end = time.time() + seconds
    while time.time() < end:
        try:
            value = check()
            if value:
                return value
        except httpx.HTTPError:
            pass
        time.sleep(0.5)
    raise AssertionError(f"{seconds} 秒内没有等到：{what}")


class Line:
    def __init__(self, tmp: Path) -> None:
        self.tmp, self.procs = tmp, {}
        self.env = {**os.environ, "PYTHONUTF8": "1", "NARRALUME_DATA_DIR": str(tmp / "data"), "NARRALUME_DATABASE_PORT": "17497", "NARRALUME_DATABASE_KEY": str(tmp / "postgres/key"), "NARRALUME_PAIRING_CODE": "NARRALUME-LOCAL-PAIR", "NARRALUME_PORT": "18101"}
        self.env["PATH"] = os.pathsep.join([str(ROOT / "tests/line/stand_in_ai"), str(ROOT / "apps/hypit/node_modules/.bin"), self.env["PATH"]])

    def start(self, name: str, *cmd: str, cwd: Path = ROOT) -> None:
        log = (self.tmp / f"{name}.log").open("ab")
        self.procs[name] = subprocess.Popen(cmd, cwd=cwd, env=self.env, stdout=log, stderr=subprocess.STDOUT)

    def stop(self, name: str) -> None:
        p = self.procs.pop(name)
        p.kill()
        p.wait()

    def database(self, do: str) -> None:
        svc = ROOT / "services/controller"
        subprocess.run([str(svc / ".venv" / BIN / "python"), "-m", "narralume_controller.desktop_entry", "--database", do], cwd=svc, env=self.env, check=True, timeout=120)

    def temporal(self) -> None:
        self.start("temporal", os.environ["TEMPORAL_SERVER_EXE"], "--config-file", str(ROOT / "config/temporal-server.yaml"), "start", "--service", "history", "--service", "matching", "--service", "frontend", "--service", "internal-frontend", "--service", "worker")
        _wait(lambda: socket.socket().connect_ex(("127.0.0.1", 17233)) == 0, 40, "Temporal 端口")

    def controller(self) -> None:
        svc = ROOT / "services/controller"
        self.start("controller", str(svc / ".venv" / BIN / "python"), "-m", "uvicorn", "narralume_controller.main:app", "--port", "18101", cwd=svc)
        _wait(lambda: httpx.get(f"{HOST}/api/v1/health").is_success, 60, "主控启动")

    def connected(self) -> None:
        _wait(lambda: httpx.get(f"{HOST}/api/v1/health").json()["orchestrator"]["connected"], 40, "主控连上 Temporal")

    def worker(self) -> None:
        if "worker" in self.procs:
            return
        svc = ROOT / "services/worker"
        self.start("worker", str(svc / ".venv" / BIN / "python"), "-m", "narralume_worker.worker_entry", "--controller-url", HOST, cwd=svc)


@pytest.fixture(scope="module")
def line(tmp_path_factory, request):
    ln = Line(tmp_path_factory.mktemp("line"))
    request.addfinalizer(lambda: ln.database("down"))
    ln.database("up")
    ln.temporal()
    ln.controller()
    ln.connected()
    yield ln
    for name in list(ln.procs):
        ln.stop(name)


def _upload(line, name: str, mime: str, *ffmpeg: str, project: str = "line") -> str:
    src = line.tmp / name
    subprocess.run(["ffmpeg", "-v", "error", "-y", *ffmpeg, str(src)], check=True)
    raw = src.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    up = httpx.post(f"{HOST}/api/v1/assets/uploads", json={"sha256": sha, "size": len(raw), "media_type": mime, "filename": name}).json()
    httpx.put(f"{HOST}/api/v1/assets/uploads/{up['upload_id']}/chunks/0", content=raw).raise_for_status()
    return httpx.post(f"{HOST}/api/v1/assets/uploads/{up['upload_id']}/commit", json={"sha256": sha, "project_id": project}).json()["id"]


@pytest.fixture(scope="module")
def video(line) -> str:
    return _upload(line, "in.mp4", "video/mp4", "-f", "lavfi", "-i", "testsrc2=d=2:s=1920x1080:r=24", "-f", "lavfi", "-i", "sine=d=2", "-shortest")


def _create(asset: str) -> dict:
    r = httpx.post(f"{HOST}/api/v1/jobs", json={"project_id": "line", "capability": "media.proxy", "asset_ids": [asset]}, timeout=30)
    assert r.status_code == 200, r.text
    return r.json()


def _job(job_id: str) -> dict:
    return httpx.get(f"{HOST}/api/v1/jobs/{job_id}").json()


def _until(job_id: str, state: str, seconds: float = 60) -> dict:
    return _wait(lambda: (j := _job(job_id))["state"] == state and j, seconds, f"任务变成 {state}，现在是 {_job(job_id)}")


def _act(job_id: str, verb: str) -> dict:
    r = httpx.post(f"{HOST}/api/v1/jobs/{job_id}/{verb}", json={}, timeout=30)
    assert r.status_code == 200, r.text
    return r.json()


def test_waits_honestly_then_cancels(line, video):
    job = _create(video)
    assert job["state"] == "WAITING_DEVICE"
    assert _act(job["id"], "cancel")["state"] == "cancelled"


def test_pause_holds_job_and_resume_runs_it(line, video):
    held, free = _create(video), _create(video)
    _act(held["id"], "pause")
    line.worker()
    done = _until(free["id"], "succeeded")
    assert _job(held["id"])["state"] == "paused"
    _act(held["id"], "resume")
    _until(held["id"], "succeeded")

    out = httpx.get(f"{HOST}/api/v1/assets/{done['outputs'][0]}/content").content
    proxy = line.tmp / "proxy.mp4"
    proxy.write_bytes(out)
    size = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=height", "-of", "csv=p=0", str(proxy)], capture_output=True, text=True, check=True)
    assert size.stdout.strip() == "720"


def _pixel(path: Path, second: float, x: int, y: int) -> tuple[int, int, int]:
    out = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", str(second), "-i", str(path), "-frames:v", "1", "-vf", f"crop=2:2:{x}:{y},scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True, check=True,
    )
    return tuple(out.stdout[:3])


def test_mlt_renders_real_multitrack(line, video):
    """红蓝两段溶接 + 右上角叠图 + 字幕 + 音乐，成片逐处取色核对。"""
    red = _upload(line, "red.mp4", "video/mp4", "-f", "lavfi", "-i", "color=red:d=3:s=640x360:r=24", "-pix_fmt", "yuv420p")
    blue = _upload(line, "blue.mp4", "video/mp4", "-f", "lavfi", "-i", "color=blue:d=3:s=640x360:r=24", "-pix_fmt", "yuv420p")
    badge = _upload(line, "badge.png", "image/png", "-f", "lavfi", "-i", "color=black@0.0:s=1920x1080,format=rgba,drawbox=x=1620:y=0:w=300:h=200:color=lime@1.0:t=fill:replace=1", "-frames:v", "1")
    tone = _upload(line, "tone.wav", "audio/wav", "-f", "lavfi", "-i", "sine=frequency=440:d=5")

    def clip(cid: str, start: int, length: int, **extra) -> dict:
        return {"id": cid, "label": cid, "timeline_start_frame": start, "timeline_duration_frames": length, "source_pts": 0, "source_time_base": {"num": 1, "den": 24}, "effects": [], **extra}

    project = httpx.post(f"{HOST}/api/v1/projects", json={"title": "合成", "prompt": "x"}).json()
    tracks = [
        {"id": "V2", "kind": "graphic", "order": 0, "clips": [clip("角标", 0, 48, asset_id=badge)]},
        {"id": "V1", "kind": "video", "order": 1, "clips": [clip("红", 0, 60, asset_id=red), clip("蓝", 48, 72, asset_id=blue, transform={"x": 0, "y": 0, "scale": 1, "rotation": 0, "crop": {"left": 0.25, "right": 0, "top": 0, "bottom": 0}})]},
        {"id": "T1", "kind": "subtitle", "order": 2, "clips": [clip("字", 72, 48, text="████████")]},
        {"id": "A2", "kind": "audio", "order": 4, "clips": [clip("乐", 0, 120, asset_id=tone)]},
    ]
    r = httpx.post(f"{HOST}/api/v1/projects/{project['id']}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tracks}})
    assert r.status_code == 200, r.text
    r = httpx.post(f"{HOST}/api/v1/projects/{project['id']}/renders", json={"preset": "h264_standard"}, timeout=30)
    assert r.status_code == 200, r.text
    job = _until(r.json()["id"], "succeeded", 90)
    assert job["events"][-1]["metrics"]["engine"] == "mlt"

    final = line.tmp / "final.mp4"
    final.write_bytes(httpx.get(f"{HOST}/api/v1/assets/{job['outputs'][0]}/content", timeout=60).content)
    r1, _, b1 = _pixel(final, 0.5, 300, 500)
    assert r1 > 180 and b1 < 60, "开头应是红色"
    assert _pixel(final, 0.5, 1700, 80)[1] > 180, "右上角应叠着绿色角标"
    r2, _, b2 = _pixel(final, 2.25, 300, 300)
    assert 40 < r2 < 215 and 40 < b2 < 215, "2.25 秒应在溶接"
    r3, _, b3 = _pixel(final, 4, 300, 300)
    assert b3 > 180 and r3 < 60, "后段应是蓝色"
    assert _pixel(final, 4, 100, 300)[2] < 40, "裁掉四分之一后两侧应留黑边"
    assert min(_pixel(final, 4, 960, y)[0] for y in range(860, 1060, 4)) != max(_pixel(final, 4, 960, y)[0] for y in range(860, 1060, 4)), "底部应有字幕"
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(final)], capture_output=True, text=True, check=True)
    assert abs(float(probe.stdout) - 5) < 0.15
    level = subprocess.run(["ffmpeg", "-i", str(final), "-af", "volumedetect", "-f", "null", "-"], capture_output=True, text=True)
    assert float(level.stderr.split("max_volume:")[1].split("dB")[0]) > -30, "成片应有声音"

    # 别的格式一起交上去，各出各的，打开来核对是不是真的那种格式
    wanted = {
        "hevc_small": ("hevc", "aac"), "prores_mov": ("prores", "pcm_s24le"), "webm_vp9": ("vp9", "opus"), "wav": ("pcm_s24le",), "mp3": ("mp3",), "png": ("png",), "h264_standard": ("h264", "aac"),
    }
    sent = {}
    for preset in wanted:
        r = httpx.post(f"{HOST}/api/v1/projects/{project['id']}/exports", json={"format": "mp4", "preset": preset, "aspect": "9:16", "fast": preset == "h264_standard", "at": 4}, timeout=30)
        assert r.status_code == 200, r.text
        sent[preset] = r.json()["id"]
    for preset, codecs in wanted.items():
        made = httpx.get(f"{HOST}/api/v1/assets/{_until(sent[preset], 'succeeded', 200)['outputs'][0]}/content", timeout=60).content
        out = line.tmp / f"{preset}.bin"
        out.write_bytes(made)
        seen = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(out)], capture_output=True, text=True, check=True).stdout)["streams"]
        assert tuple(s["codec_name"] for s in seen) == codecs, (preset, seen)
        if seen[0]["codec_type"] == "video":
            assert (seen[0]["width"], seen[0]["height"]) == (1080, 1920), preset
    assert _pixel(line.tmp / "png.bin", 0, 540, 960)[2] > 180, "要的是第 4 秒，那时是蓝色"
    kept = httpx.get(f"{HOST}/api/v1/projects/{project['id']}").json()["settings"]["film"]["asset_id"]
    assert httpx.get(f"{HOST}/api/v1/assets/{kept}/content", timeout=60).headers["content-type"].startswith("video/"), "只导声音或画面，不能把成片换掉"


@pytest.mark.skipif(not (ROOT / "apps/web/dist/editor/index.html").is_file(), reason="还没有构建剪辑器")
def test_film_looks_like_the_editing_desk(line, video):
    """剪辑台里打的关键帧、加的文字，后台导出要一样有；几种格式共用同一次出的画面。"""
    line.worker()
    pid = httpx.post(f"{HOST}/api/v1/projects", json={"title": "剪过的", "prompt": "x"}).json()["id"]
    red = _upload(line, "red4.mp4", "video/mp4", "-f", "lavfi", "-i", "color=red:d=4:s=1920x1080:r=24", "-f", "lavfi", "-i", "sine=frequency=440:d=4", "-pix_fmt", "yuv420p", "-shortest", project=pid)
    clip = {"id": "c1", "label": "红", "asset_id": red, "timeline_start_frame": 0, "timeline_duration_frames": 96, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []}
    tracks = [{"id": "T9", "name": "文字", "kind": "video", "order": 0, "locked": False, "muted": False, "clips": []}, {"id": "V1", "name": "画面", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": [clip]}]
    still = {"position": {"x": 0, "y": 0}, "scale": {"x": 1, "y": 1}, "rotation": 0, "anchor": {"x": 0.5, "y": 0.5}, "opacity": 1, "fitMode": "contain"}
    fade = [{"id": f"k{i}", "time": at, "property": "opacity", "value": value, "easing": "linear"} for i, (at, value) in enumerate([(0, 1), (2, 1), (3, 0)])]
    cut = {"id": "c1", "mediaId": red, "trackId": "V1", "startTime": 0, "duration": 4, "inPoint": 0, "outPoint": 4, "speed": 1, "effects": [], "audioEffects": [], "transform": still, "volume": 1, "keyframes": fade}
    words = {"id": "w1", "trackId": "T9", "startTime": 0, "duration": 4, "text": "████", "transform": {**still, "position": {"x": 0.5, "y": 0.5}}, "keyframes": [], "style": {"fontFamily": "Arial", "fontSize": 200, "fontWeight": "bold", "fontStyle": "normal", "color": "#00ff00", "textAlign": "center", "verticalAlign": "middle", "lineHeight": 1.2, "letterSpacing": 0}}
    lane = {"locked": False, "hidden": False, "muted": False, "solo": False, "transitions": []}
    project = {"id": pid, "name": "剪过的", "createdAt": 1, "modifiedAt": 1, "settings": {"width": 1920, "height": 1080, "frameRate": 24, "sampleRate": 48000, "channels": 2}, "mediaLibrary": {"items": []}, "textClips": [words],
               "timeline": {"duration": 4, "subtitles": [], "markers": [], "tracks": [{"id": "T9", "type": "text", "name": "文字", "clips": [], **lane}, {"id": "V1", "type": "video", "name": "画面", "role": "general", "clips": [cut], **lane}]}}
    r = httpx.post(f"{HOST}/api/v1/projects/{pid}/timeline/commands", json={"command": "save_editor", "payload": {"tracks": tracks, "editor": {"project": project, "assets": {}, "base": tracks}}})
    assert r.status_code == 200, r.text
    sent = {}
    for preset in ("h264_standard", "webm_vp9", "png"):
        r = httpx.post(f"{HOST}/api/v1/projects/{pid}/exports", json={"format": "mp4", "preset": preset, "at": 3.5}, timeout=30)
        assert r.status_code == 200, r.text
        sent[preset] = r.json()["id"]
    done = {p: _until(j, "succeeded", 720) for p, j in sent.items()}
    for preset, job in done.items():
        (line.tmp / f"desk_{preset}.bin").write_bytes(httpx.get(f"{HOST}/api/v1/assets/{job['outputs'][0]}/content", timeout=60).content)
    film = line.tmp / "desk_h264_standard.bin"
    corner = _pixel(film, 1, 100, 100)
    assert corner[0] > 180 and corner[1] < 60, corner
    assert _pixel(film, 1, 960, 540)[1] > 150, "中间应有剪辑台里加的绿色文字"
    assert _pixel(film, 3.5, 100, 100)[0] < 40, "打了关键帧，这时画面应已淡出"
    assert _pixel(film, 3.5, 960, 540)[1] > 150, "文字不跟着淡出"
    assert _pixel(line.tmp / "desk_png.bin", 0, 100, 100)[0] < 40, "单张画面也要是剪过的样子"
    seen = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(film)], capture_output=True, text=True, check=True).stdout)
    assert abs(float(seen["format"]["duration"]) - 4) < 0.15 and {s["codec_type"] for s in seen["streams"]} == {"video", "audio"}
    assert done["h264_standard"]["input_assets"] == done["webm_vp9"]["input_assets"], "同一条时间线只画一次"
    names = [a["original_name"] for a in httpx.get(f"{HOST}/api/v1/assets", params={"project_id": pid}).json()["items"]]
    assert "剪辑台整片.mp4" not in names, "中间用的整片不当素材列出来"


def test_render_without_pictures_is_refused(line, video):
    project = httpx.post(f"{HOST}/api/v1/projects", json={"title": "空", "prompt": "x"}).json()
    r = httpx.post(f"{HOST}/api/v1/projects/{project['id']}/renders", json={"preset": "h264_standard"}, timeout=30)
    assert r.status_code == 409


def _run(run_id: str) -> dict:
    return httpx.get(f"{HOST}/api/v1/runs/{run_id}").json()


def test_storyboard_to_film(line, video):
    """分镜导入（方法库自带样例《渡口》）→ 用户审批 → 自备角色图和部分镜头 → 合成带字幕成片。"""
    skills = ROOT / "vendor/shuohao-skills/skills"
    up = skills / "novel-storyboard/references/test-fixtures/upstream"
    read = lambda p: p.read_text(encoding="utf-8")  # noqa: E731
    files = {
        "story": read(skills / "novel-characters/examples/渡口.txt"),
        "outline": read(up / "渡口-outline.json"),
        "characters": read(up / "渡口-cast.json"),
        "art": read(up / "渡口-art.json"),
        "script": read(up / "渡口-script.json"),
        "storyboard": read(skills / "novel-storyboard/examples/渡口-storyboard.json"),
    }
    pid = httpx.post(f"{HOST}/api/v1/projects", json={"title": "渡口", "prompt": "雾里渡口"}).json()["id"]
    broken = {**files, "storyboard": files["storyboard"].replace("Tracking Shot", "Static Shot", 1)}
    r = httpx.post(f"{HOST}/api/v1/projects/{pid}/director/import", json={"production_type": "drama", "files": broken}, timeout=60)
    assert r.status_code == 422 and "没有通过检查" in r.text
    r = httpx.post(f"{HOST}/api/v1/projects/{pid}/director/import", json={"production_type": "drama", "files": files}, timeout=60)
    assert r.status_code == 200, r.text
    shots = r.json()["project"]["shots"]
    assert len(shots) == 10

    wf = httpx.post(f"{HOST}/api/v1/workflows", json={"schema": {}}).json()["id"]
    run = httpx.post(f"{HOST}/api/v1/workflows/{wf}/runs", json={"project_id": pid, "inputs": {"render_preset": "h264_standard"}}, timeout=30).json()
    _wait(lambda: _run(run["id"])["state"] == "WAITING_APPROVAL", 30, "等用户审批")
    still = _upload(line, "sheet.png", "image/png", "-f", "lavfi", "-i", "color=orange:s=640x360", "-frames:v", "1")
    sheets = httpx.get(f"{HOST}/api/v1/projects/{pid}").json()["script_data"]["sheets"]
    assert len(sheets) == 9
    for name in sheets:
        httpx.post(f"{HOST}/api/v1/projects/{pid}/sheets/{name}/media", json={"asset_id": still}).raise_for_status()
    for shot in shots[1:]:
        httpx.post(f"{HOST}/api/v1/projects/{pid}/shots/{shot['id']}/media", json={"asset_id": still}).raise_for_status()
    r = httpx.post(f"{HOST}/api/v1/runs/{run['id']}/approve", json={"step_id": "references", "decision": "approve"}, timeout=30)
    assert r.status_code == 200, r.text

    # 只有第一镜要真出片：参考图顺序与提示词里的 Picture 一致，没有显卡就老实等
    def only_job():
        jobs = [j for j in httpx.get(f"{HOST}/api/v1/jobs", params={"project_id": pid}).json()["items"] if j["kind"] == "video.generate"]
        return jobs and jobs[0]

    job = _wait(only_job, 30, "第一镜的出片任务")
    assert job["state"] == "WAITING_DEVICE" and len(job["input_assets"]) == 5 and job["params"]["duration_s"] == 15
    scene = lambda: httpx.get(f"{HOST}/api/v1/projects/{pid}/activity").json()  # noqa: E731
    assert [a["kind"] for a in scene()["attention"]] == ["machine"]

    # 停下这一个：流程不倒，只等用户处理它；顺手在合成前加一道“先给我看”
    _act(job["id"], "cancel")
    ask = _wait(lambda: [a for a in scene()["attention"] if a["kind"] == "item"], 30, "提醒用户处理这个镜头")
    assert ask[0]["shot_id"] == shots[0]["id"] and _run(run["id"])["state"] == "RUNNING"
    _act(job["id"], "retry")
    _wait(lambda: not [a for a in scene()["attention"] if a["kind"] == "item"], 30, "重新做这一个")
    httpx.post(f"{HOST}/api/v1/runs/{run['id']}/checkpoint", json={"step_id": "export", "on": True}).raise_for_status()

    # 第一镜改用自己的素材，流程自己往下走
    httpx.post(f"{HOST}/api/v1/projects/{pid}/shots/{shots[0]['id']}/media", json={"asset_id": still}).raise_for_status()
    _wait(lambda: _run(run["id"])["state"] == "WAITING_APPROVAL", 30, "合成前停下来给用户看")
    mine = next(i for i in httpx.get(f"{HOST}/api/v1/runs/attention").json()["items"] if i["project_id"] == pid)
    assert mine["attention"] == [{"kind": "approve", "step_id": "export", "title": mine["step"]}]
    with httpx.stream("GET", f"{HOST}/api/v1/events", params={"project_id": pid}, timeout=30) as events:
        r = httpx.post(f"{HOST}/api/v1/runs/{run['id']}/approve", json={"step_id": "export", "decision": "approve"}, timeout=30)
        assert r.status_code == 200, r.text
        assert any("workflow.run.step" in line for line in events.iter_lines())
    done = _wait(lambda: (x := _run(run["id"]))["state"] == "SUCCEEDED" and x, 150, f"成片，现在是 {_run(run['id'])}")
    film = line.tmp / "film.mp4"
    film.write_bytes(httpx.get(f"{HOST}/api/v1/assets/{done['outputs'][0]}/content", timeout=60).content)
    probe = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(film)], capture_output=True, text=True, check=True)
    assert abs(float(probe.stdout) - 119) < 0.5


def test_bad_take_is_reshot_by_itself(line):
    """自动成片：第一版是黑屏，检查出来后自己重拍，换上好的那版再合成；查成片，记录都留着。"""
    line.worker()
    svc = ROOT / "services/worker"
    line.start("gpu", str(svc / ".venv" / BIN / "python"), str(ROOT / "tests/line/stand_in_gpu.py"), HOST, cwd=svc)
    pid = httpx.post(f"{HOST}/api/v1/projects", json={"title": "重拍", "prompt": "x", "settings": {"confirm_storyboard_before_generate": False, "auto_redo": 2}}).json()["id"]
    httpx.post(f"{HOST}/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "一", "prompt": "雾里的船", "duration_frames": 72}}).raise_for_status()
    wf = httpx.post(f"{HOST}/api/v1/workflows", json={"schema": {}}).json()["id"]
    run = httpx.post(f"{HOST}/api/v1/workflows/{wf}/runs", json={"project_id": pid, "inputs": {"render_preset": "h264_standard"}}, timeout=30).json()
    _wait(lambda: _run(run["id"])["state"] == "SUCCEEDED", 90, f"重拍后成片，现在是 {_run(run['id'])}")
    line.stop("gpu")
    shot = httpx.get(f"{HOST}/api/v1/projects/{pid}/shots").json()["items"][0]
    takes = httpx.get(f"{HOST}/api/v1/projects/{pid}/shots/{shot['id']}/takes").json()["items"]
    assert [(t["selected"], t["passed"]) for t in takes] == [(True, True), (False, False)], "黑的由 AI 看过说不行，照它写的重拍，新的一版它又看过才算过"
    assert next(s for s in takes[0]["checks"] if s["id"] == "director")["detail"].startswith("裁切避让")
    assert "靠岸" in shot["prompt"]
    settings = httpx.get(f"{HOST}/api/v1/projects/{pid}").json()["settings"]
    assert [c["id"] for c in settings["film"]["check"] if not c["ok"]] == ["mute"], "这一步做完，整条成片也查过了"
    assert [(c["pass"], c["say"]) for s in _run(run["id"])["steps"] for c in s.get("chief_said", [])] == [(False, "船靠岸了，可是整条没有声音。")], "成片剪好后总导演看过整条，量到没声音由它判断"
    ready = httpx.get(f"{HOST}/api/v1/projects/{pid}/activity").json()["delivery"]
    assert ready["state"] == "wrong" and ready["reasons"] == ["总导演不放行：船靠岸了，可是整条没有声音。"] and "船不动" in ready["said"], ready


def test_silent_film_gets_voice_sound_and_lips(line):
    """自动成片：出来的镜头没声音，就自己给人物定声音、念对白、配音效、对口型，摆上时间线再合成。"""
    line.worker()
    svc = ROOT / "services/worker"
    python = str(svc / ".venv" / BIN / "python")
    line.start("gpu", python, str(ROOT / "tests/line/stand_in_gpu.py"), HOST, cwd=svc)
    line.start("aux", python, str(ROOT / "tests/line/stand_in_gpu.py"), HOST, "aux_cuda", cwd=svc)
    pid = httpx.post(f"{HOST}/api/v1/projects", json={"title": "开口", "prompt": "x", "settings": {"confirm_storyboard_before_generate": False}}).json()["id"]
    url = f"{HOST}/api/v1/projects/{pid}"
    httpx.post(f"{url}/commands", json={"command": "add_shot", "payload": {"title": "一", "prompt": "雾里的船", "duration_frames": 72}}).raise_for_status()
    shot = httpx.get(f"{url}/shots").json()["items"][0]["id"]
    httpx.put(f"{url}/sound/lines", json={"shot_id": shot, "index": 0, "text": "上船喽", "who": "老周", "at": 1, "seconds": 1.5}).raise_for_status()
    httpx.post(f"{url}/sound/voices", json={"who": "老周", "say": "沙哑"}).raise_for_status()
    wf = httpx.post(f"{HOST}/api/v1/workflows", json={"schema": {}}).json()["id"]
    run = httpx.post(f"{HOST}/api/v1/workflows/{wf}/runs", json={"project_id": pid, "inputs": {"render_preset": "h264_standard"}}, timeout=30).json()
    _wait(lambda: _run(run["id"])["state"] == "SUCCEEDED", 120, f"配好声音再成片，现在是 {_run(run['id'])}")
    line.stop("gpu")
    line.stop("aux")
    desk = httpx.get(f"{url}/sound").json()
    row = desk["shots"][0]
    assert desk["people"][0]["asset_id"] and row["lines"][0]["say"] and row["foley"] and row["lips"] and row["own_sound"] == "off", desk
    tracks = {t["id"]: t["clips"] for t in httpx.get(f"{url}/timeline").json()["tracks"]}
    assert len(tracks["A1"]) == len(tracks["A3"]) == 1 and tracks["A1"][0]["timeline_start_frame"] == 24


def test_variants_share_the_same_shots(line):
    """爆款变体：两个版本用真 Hypit 查稿、算活、合成；一样的人物图、声音和开头只做一次。"""
    if not (ROOT / "apps/hypit/node_modules").is_dir():
        pytest.skip("先在 apps/hypit 里装好依赖")
    from narralume_controller.models import AdaptationModel, RecipeModel
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    line.worker()
    svc = ROOT / "services/worker"
    python = str(svc / ".venv" / BIN / "python")
    line.start("gpu", python, str(ROOT / "tests/line/stand_in_gpu.py"), HOST, cwd=svc)
    line.start("aux", python, str(ROOT / "tests/line/stand_in_gpu.py"), HOST, "aux_cuda", cwd=svc)
    made = [{"variant_id": v, "title": v, "change": "结尾", "idea": "咖啡"} for v in ("v001", "v002")]
    with Session(create_engine(f"postgresql+psycopg://narralume:{(line.tmp / 'postgres/key').read_text()}@127.0.0.1:17497/narralume")) as db:
        db.add(recipe := RecipeModel(project_id="library", analysis_revision_ids=[]))
        db.flush()
        db.add(AdaptationModel(recipe_id=recipe.id, project_id="library", brief={"aspect": "9:16", "seconds": 11, "target_language": "zh-CN"}, script={}, alternatives=made, status="approved", workflow_draft_id="wfd-line"))
        db.commit()
    files = [{"name": f.name, "body": f.read_text(encoding="utf-8")} for f in (ROOT / "tests/fixtures/hypit").iterdir()]
    plan = httpx.post(f"{HOST}/api/v3/production/preview", json={"workflow_draft_id": "wfd-line", "together": True, "answer": json.dumps({"files": files}, ensure_ascii=False)}, timeout=120)
    assert plan.status_code == 200, plan.text
    cost = plan.json()["cost_estimate"]
    assert (cost["requests"], cost["shared"], cost["video_seconds"]) == (5, 3, 17), cost
    run = httpx.post(f"{HOST}/api/v3/production/runs", json={"plan_id": plan.json()["plan_id"], "approval_id": "x"}, timeout=60).json()["run_id"]
    batch = lambda: next(b for b in httpx.get(f"{HOST}/api/v3/production/runs").json()["items"] if b["run_id"] == run)  # noqa: E731
    _wait(lambda: batch()["state"] == "SUCCEEDED", 900, f"两个版本都做好，现在是 {batch()}")
    line.stop("gpu")
    line.stop("aux")
    jobs = [j for i in batch()["items"] for j in httpx.get(f"{HOST}/api/v1/jobs", params={"project_id": i["project_id"]}).json()["items"]]
    assert sorted(j["kind"] for j in jobs) == ["audio.tts", "image.generate", "variant.build", "variant.build", "video.generate", "video.generate", "video.generate"]
    for item in batch()["items"]:
        film = line.tmp / f"{item['variant_id']}.mp4"
        film.write_bytes(httpx.get(f"{HOST}/api/v1/assets/{item['outputs'][0]}/content").content)
        seen = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "csv=p=0", str(film)], capture_output=True, text=True, check=True).stdout
        assert "video" in seen and "audio" in seen and abs(float(seen.split()[-1]) - 11) < 0.2, seen


def test_many_films_share_the_machines(line):
    """几部片子一起做：轮流出镜头，同一个模型连着做完再换，加急的插到前面，两台一起时各守各的模型。"""
    python = str(ROOT / "services/worker/.venv" / BIN / "python")

    def queue(title: str, model: str, count: int, takes: float = 0) -> tuple[str, list[str]]:
        pid = httpx.post(f"{HOST}/api/v1/projects", json={"title": title}).json()["id"]
        jobs = [httpx.post(f"{HOST}/api/v1/jobs", json={"project_id": pid, "capability": "video.generate", "params": {"prompt": title, "duration_s": 1, "seed": i, "takes_s": takes}, "model_selection": [model]}, timeout=30).json()["id"] for i in range(count)]
        return pid, jobs

    def gpu(name: str) -> None:
        line.start(name, python, str(ROOT / "tests/line/stand_in_gpu.py"), HOST, "video", name, cwd=ROOT / "services/worker")

    def order(ids: list[str], seconds: float = 120) -> list[str]:
        for i in ids:
            _until(i, "succeeded", seconds)
        began = {i: next(e["ts"] for e in _job(i)["events"] if e["state"] == "running") for i in ids}
        return sorted(ids, key=began.get)

    (_, a), (_, b), (_, c), (rush, d) = queue("甲", "minimax-h3", 5), queue("乙", "minimax-h3", 2), queue("丙", "wan-2.2", 3), queue("急", "minimax-h3", 2)
    assert httpx.put(f"{HOST}/api/v1/projects/{rush}/urgency", json={"urgency": 1}, timeout=30).status_code == 200
    gpu("one")
    done = order([*a, *b, *c, *d])
    names = "".join("甲" if i in a else "乙" if i in b else "丙" if i in c else "急" for i in done)
    assert names[:2] == "急急", names  # 加急的先做
    assert "丙丙丙" in names, names  # 同一个模型连着做完
    assert set(names.replace("丙", "")[2:6]) == {"甲", "乙"} and "乙" in names.replace("丙", "")[2:5], names  # 轮流，不是先来的一口气占满
    gpu("two")
    _wait(lambda: sum(w["id"] in {"stand-in-one", "stand-in-two"} for w in httpx.get(f"{HOST}/api/v1/cluster").json()["workers"]) == 2, 30, "两台都上线")
    (_, e), (_, f) = queue("丁", "minimax-h3", 4, 2), queue("戊", "wan-2.2", 4, 2)
    order([*e, *f])
    who = [{next(x["metrics"]["worker_id"] for x in reversed(_job(i)["events"]) if x.get("metrics")) for i in ids} for ids in (e, f)]
    assert who[0] != who[1], who
    line.stop("one")
    line.stop("two")


def test_job_survives_controller_and_temporal_restart(line, video):
    line.stop("worker")
    job = _create(video)
    line.stop("controller")
    line.stop("temporal")
    line.temporal()
    line.controller()
    line.connected()
    line.worker()
    _until(job["id"], "succeeded", 90)


def test_no_scheduler_means_failure(line, video):
    """拔线：Temporal 停了就必须失败，不许有后备。"""
    line.stop("temporal")
    r = httpx.post(f"{HOST}/api/v1/jobs", json={"project_id": "line", "capability": "media.proxy", "asset_ids": [video]}, timeout=60)
    assert r.status_code == 503, r.text


def test_scheduler_refuses_strangers(line):
    """没有主控签发的令牌，连上调度服务也什么都做不了。"""
    import asyncio

    from temporalio.client import Client
    from temporalio.service import RPCError, RPCStatusCode

    line.temporal()
    line.connected()

    async def peek() -> None:
        client = await Client.connect("127.0.0.1:17233", namespace="narralume")
        async for _ in client.list_workflows():
            pass

    with pytest.raises(RPCError) as denied:
        asyncio.run(peek())
    assert denied.value.status == RPCStatusCode.PERMISSION_DENIED


def test_mlt_burns_wrapped_chinese_subtitle_inside_safe_area(line, video):
    """A28-13: 36-char unspaced Chinese subtitle wraps via BudouX and stays inside 9:16 safe margins."""
    line.worker()
    bg = _upload(line, "bg_dark.mp4", "video/mp4", "-f", "lavfi", "-i", "color=black:d=3:s=1080x1920:r=24", "-f", "lavfi", "-i", "sine=frequency=440:d=3", "-pix_fmt", "yuv420p", "-shortest")
    long_zh = "清晨渡口的白雾缓缓散开船夫解开系在木桩上的缆绳准备启航前往对岸茶馆"
    proj = httpx.post(f"{HOST}/api/v1/projects", json={"title": "中文字幕换行", "prompt": "x", "settings": {"aspect": "9:16"}}).json()
    tracks = [
        {"id": "V1", "kind": "video", "order": 1, "clips": [{"id": "v1", "label": "底", "asset_id": bg, "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0, "source_time_base": {"num": 1, "den": 24}, "effects": []}]},
        {"id": "T1", "kind": "subtitle", "order": 2, "clips": [{"id": "t1", "label": "长词", "text": long_zh, "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0, "source_time_base": {"num": 1, "den": 24}, "effects": []}]},
    ]
    httpx.post(f"{HOST}/api/v1/projects/{proj['id']}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tracks}}).raise_for_status()
    job = _until(httpx.post(f"{HOST}/api/v1/projects/{proj['id']}/renders", json={"preset": "h264_standard", "aspect": "9:16"}, timeout=30).json()["id"], "succeeded", 120)
    out = line.tmp / "wrapped_zh_9x16.mp4"
    out.write_bytes(httpx.get(f"{HOST}/api/v1/assets/{job['outputs'][0]}/content", timeout=60).content)
    # Center safe area in subtitle band has bright white subtitle pixels; outer 5% left/right edges remain black
    center_max = max(_pixel(out, 1.5, x, y)[0] for x in range(360, 720, 40) for y in range(1520, 1820, 12))
    edge_max = max(_pixel(out, 1.5, x, y)[0] for x in (20, 40, 1040, 1060) for y in range(1520, 1820, 20))
    assert center_max > 180 and edge_max < 30, (center_max, edge_max)


def test_rendered_film_ffprobe_duration_matches_otio_timeline_length(line, video):
    """A28-09: Final MP4 duration converted via OTIO RationalTime matches timeline_length within <= 1 frame."""
    import opentimelineio as otio

    line.worker()
    a = _upload(line, "dur_a.mp4", "video/mp4", "-f", "lavfi", "-i", "color=red:d=3:s=640x360:r=24", "-pix_fmt", "yuv420p")
    b = _upload(line, "dur_b.mp4", "video/mp4", "-f", "lavfi", "-i", "color=blue:d=3:s=640x360:r=24", "-pix_fmt", "yuv420p")
    tail = _upload(line, "dur_tail.wav", "audio/wav", "-f", "lavfi", "-i", "sine=frequency=440:d=6")
    proj = httpx.post(f"{HOST}/api/v1/projects", json={"title": "总长核对", "prompt": "x"}).json()
    # Two 72f clips with 12f dissolve overlap -> video ends at 132f; audio ends at 142f (+10f tail)
    tracks = [
        {"id": "V1", "kind": "video", "order": 1, "clips": [
            {"id": "c1", "label": "一", "asset_id": a, "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0, "source_time_base": {"num": 1, "den": 24}, "effects": []},
            {"id": "c2", "label": "二", "asset_id": b, "timeline_start_frame": 60, "timeline_duration_frames": 72, "source_pts": 0, "source_time_base": {"num": 1, "den": 24}, "effects": []},
        ]},
        {"id": "A2", "kind": "audio", "order": 2, "clips": [
            {"id": "m1", "label": "音尾", "asset_id": tail, "timeline_start_frame": 0, "timeline_duration_frames": 142, "source_pts": 0, "source_time_base": {"num": 1, "den": 24}, "effects": []},
        ]},
    ]
    httpx.post(f"{HOST}/api/v1/projects/{proj['id']}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tracks}}).raise_for_status()
    cont = httpx.get(f"{HOST}/api/v1/projects/{proj['id']}/continuity").json()
    expected_frames = cont["length"]["timeline"]
    assert expected_frames == 142

    job = _until(httpx.post(f"{HOST}/api/v1/projects/{proj['id']}/renders", json={"preset": "h264_standard"}, timeout=30).json()["id"], "succeeded", 120)
    out = line.tmp / "otio_dur.mp4"
    out.write_bytes(httpx.get(f"{HOST}/api/v1/assets/{job['outputs'][0]}/content", timeout=60).content)
    dur_s = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(out)], capture_output=True, text=True, check=True).stdout)
    actual_frames = otio.opentime.RationalTime.from_seconds(dur_s, 24.0).to_frames()
    assert abs(actual_frames - expected_frames) <= 1, (actual_frames, expected_frames)


def test_five_minute_multichapter_render_and_partial_retry(line, video):
    """A28-14 / A24-15 / A25-15: 5-min 3-chapter 60-shot render, partial chapter retry isolation, and chapter range export."""
    import opentimelineio as otio

    line.worker()
    ch1_asset = _upload(line, "ch1.mp4", "video/mp4", "-f", "lavfi", "-i", "color=red:d=5:s=320x180:r=24", "-f", "lavfi", "-i", "sine=frequency=440:d=5", "-pix_fmt", "yuv420p", "-shortest")
    ch2_bad = _upload(line, "ch2_bad.mp4", "video/mp4", "-f", "lavfi", "-i", "color=black:d=5:s=320x180:r=24", "-f", "lavfi", "-i", "sine=frequency=440:d=5", "-pix_fmt", "yuv420p", "-shortest")
    ch2_ok = _upload(line, "ch2_ok.mp4", "video/mp4", "-f", "lavfi", "-i", "color=green:d=5:s=320x180:r=24", "-f", "lavfi", "-i", "sine=frequency=520:d=5", "-pix_fmt", "yuv420p", "-shortest")
    ch3_asset = _upload(line, "ch3.mp4", "video/mp4", "-f", "lavfi", "-i", "color=blue:d=5:s=320x180:r=24", "-f", "lavfi", "-i", "sine=frequency=660:d=5", "-pix_fmt", "yuv420p", "-shortest")

    proj = httpx.post(f"{HOST}/api/v1/projects", json={"title": "五分钟三章", "prompt": "x", "settings": {"duration_seconds": 300}}).json()
    pid = proj["id"]
    for i in range(60):
        httpx.post(f"{HOST}/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": f"镜{i + 1}", "prompt": f"p{i}", "duration_frames": 120}}).raise_for_status()
    shots = httpx.get(f"{HOST}/api/v1/projects/{pid}/shots").json()["items"]
    assert len(shots) == 60

    chapters = [{"name": "序章", "shot_id": shots[0]["id"]}, {"name": "中章", "shot_id": shots[20]["id"]}, {"name": "终章", "shot_id": shots[40]["id"]}]
    httpx.put(f"{HOST}/api/v1/projects/{pid}/chapters", json={"chapters": chapters}).raise_for_status()
    for idx, s in enumerate(shots):
        aid = ch1_asset if idx < 20 else (ch2_bad if idx == 24 else (ch2_ok if idx < 40 else ch3_asset))
        httpx.post(f"{HOST}/api/v1/projects/{pid}/shots/{s['id']}/media", json={"asset_id": aid}).raise_for_status()

    # Record chapter 1 & chapter 3 asset SHA-256 before retrying shot 25 (chapter 2 shot 5)
    before_tl = httpx.get(f"{HOST}/api/v1/projects/{pid}/timeline").json()
    untouched_before = {c["shot_id"]: c["asset_id"] for t in before_tl["tracks"] if t["kind"] == "video" for c in t["clips"] if c["shot_id"] not in {s["id"] for s in shots[20:40]}}
    httpx.post(f"{HOST}/api/v1/projects/{pid}/shots/{shots[24]['id']}/media", json={"asset_id": ch2_ok}).raise_for_status()
    after_tl = httpx.get(f"{HOST}/api/v1/projects/{pid}/timeline").json()
    untouched_after = {c["shot_id"]: c["asset_id"] for t in after_tl["tracks"] if t["kind"] == "video" for c in t["clips"] if c["shot_id"] not in {s["id"] for s in shots[20:40]}}
    assert untouched_before == untouched_after, "Retrying chapter 2 shot must not alter chapter 1 or chapter 3"

    # Full 5-minute (300s / 7200 frames) render + chapter 2 range export (100s / 2400 frames)
    full_job = _until(httpx.post(f"{HOST}/api/v1/projects/{pid}/exports", json={"format": "mp4", "preset": "h264_standard"}, timeout=30).json()["id"], "succeeded", 360)
    full_mp4 = line.tmp / "five_min.mp4"
    full_mp4.write_bytes(httpx.get(f"{HOST}/api/v1/assets/{full_job['outputs'][0]}/content", timeout=120).content)
    info = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(full_mp4)], capture_output=True, text=True, check=True).stdout)
    v_dur = float(next(s["duration"] for s in info["streams"] if s["codec_type"] == "video"))
    a_dur = float(next(s["duration"] for s in info["streams"] if s["codec_type"] == "audio"))
    assert abs(otio.opentime.RationalTime.from_seconds(v_dur, 24.0).to_frames() - 7200) <= 1
    assert abs(otio.opentime.RationalTime.from_seconds(a_dur - v_dur, 24.0).to_frames()) <= 1

    ch2_job = _until(httpx.post(f"{HOST}/api/v1/projects/{pid}/exports", json={"format": "mp4", "preset": "h264_standard", "chapter_shot_id": shots[20]["id"]}, timeout=30).json()["id"], "succeeded", 240)
    ch2_mp4 = line.tmp / "ch2_only.mp4"
    ch2_mp4.write_bytes(httpx.get(f"{HOST}/api/v1/assets/{ch2_job['outputs'][0]}/content", timeout=120).content)
    ch2_dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(ch2_mp4)], capture_output=True, text=True, check=True).stdout)
    assert abs(otio.opentime.RationalTime.from_seconds(ch2_dur, 24.0).to_frames() - 2400) <= 1
