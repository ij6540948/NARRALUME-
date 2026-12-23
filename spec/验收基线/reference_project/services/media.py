"""Deterministic frame-based media rendering via FFmpeg; never shell-expand inputs."""
import json, subprocess, pathlib, shutil, tempfile, math, os

def probe(path):
    p=subprocess.run(["ffprobe","-v","error","-show_streams","-show_format","-of","json",str(path)],capture_output=True,timeout=45)
    if p.returncode: raise ValueError("无效或无法解码的媒体文件")
    data=json.loads(p.stdout)
    if not any(s.get("codec_type") in ("video","audio") for s in data.get("streams",[])): raise ValueError("没有可用音视频轨")
    return data

def run(args, cwd=None, cancelled=lambda:False):
    p=subprocess.Popen(["ffmpeg","-nostdin","-hide_banner","-loglevel","error","-y",*map(str,args)],cwd=cwd,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    while True:
        try:
            _,stderr=p.communicate(timeout=.5)
            if p.returncode: raise RuntimeError(stderr.decode(errors="replace")[-2500:])
            return
        except subprocess.TimeoutExpired:
            if cancelled():
                p.kill();p.communicate();raise InterruptedError("取消渲染")

def render(project, assets, output, width, height, fps, cancelled=lambda:False, progress=lambda _:None):
    """Shots are source clips, multiple audio streams are mixed on the final output.
    Source audio retained, short video freezes final frame, silent audio padded.
    """
    if fps not in (24,25,30,50,60) or not 2<=width<=4096 or not 2<=height<=4096 or width%2 or height%2: raise ValueError("非法输出设置")
    if not 1<=len(project["shots"])<=200: raise ValueError("镜头数不符合限制")
    with tempfile.TemporaryDirectory(prefix="ff-render-") as tmp:
        root=pathlib.Path(tmp); parts=[]; total=0
        for i,shot in enumerate(project["shots"]):
            if cancelled(): raise InterruptedError()
            asset=assets[shot["assetId"]]; path=pathlib.Path(asset["path"]).resolve()
            meta=probe(path); duration=float(shot["duration"])
            if not math.isfinite(duration) or not 1<=duration<=60: raise ValueError("非法镜头时长")
            frames=round(duration*fps); duration=frames/fps; total+=duration
            is_image=asset["kind"]=="image"; audio=any(s["codec_type"]=="audio" for s in meta["streams"]) and not is_image
            src=float(shot.get("sourceStart",0));src=max(0,src)
            if not is_image:
                d=float(meta.get("format",{}).get("duration",duration));src=min(src,max(0,d-1/fps))
            inp=["-loop","1","-framerate",fps,"-i",path] if is_image else ["-ss",src,"-i",path]
            if not audio: inp+=["-f","lavfi","-i","anullsrc=r=48000:cl=stereo"]
            filters=[f"scale={width}:{height}:force_original_aspect_ratio=increase",f"crop={width}:{height}","setsar=1",f"fps={fps}"]
            if is_image and shot.get("motion") in ("slow-in","slow-out","pan-left","pan-right"):
                m=shot["motion"];z=("1+0.12*on/"+str(max(1,frames-1))) if m=="slow-in" else ("1.12-0.12*on/"+str(max(1,frames-1))) if m=="slow-out" else "1.12"
                x="iw/2-iw/zoom/2" if m.startswith("slow") else f"(iw-iw/zoom)*{'on' if m=='pan-right' else f'({frames-1}-on)'}/{max(1,frames-1)}"
                filters.append(f"zoompan=z='{z}':x='{x}':y='ih/2-ih/zoom/2':d=1:s={width}x{height}:fps={fps}")
            if not is_image: filters.append(f"tpad=stop_mode=clone:stop_duration={duration}")
            caption=shot.get("caption","")
            if caption:
                # textfile avoids FFmpeg filter injection. All names are generated.
                if not isinstance(caption,str) or len(caption)>1000: raise ValueError("字幕长度非法")
                (root/f"caption{i}.txt").write_text(caption,encoding="utf-8")
                # libass available in tested FFmpeg; drawtext handles literal expansion=none.
                filters.append(f"drawtext=textfile=caption{i}.txt:expansion=none:fontcolor=white:fontsize={max(16,height//22)}:borderw=2:x=(w-tw)/2:y=h-th-h/12")
            part=root/f"part{i:04d}.mp4"
            run([*inp,"-map","0:v:0","-map","0:a:0" if audio else "1:a:0","-vf",",".join(filters),"-af","aresample=48000,apad","-t",f"{duration:.9f}","-c:v","libx264","-preset","veryfast","-crf","20","-pix_fmt","yuv420p","-c:a","aac","-ar","48000","-ac","2","-threads","2",part],root,cancelled)
            parts.append(part.name);progress((i+1)/(len(project["shots"])+1))
        (root/"concat.txt").write_text("".join("file '"+x+"'\n" for x in parts))
        args=["-f","concat","-safe","1","-i","concat.txt"]
        if project.get("musicId"):
            music=assets[project["musicId"]]["path"];gain=max(0,min(1,float(project.get("musicVolume",.65))))
            args+=["-stream_loop","-1","-i",str(pathlib.Path(music).resolve()),"-filter_complex",f"[1:a]volume={gain}[m];[0:a][m]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[a]","-map","0:v","-map","[a]","-c:v","copy","-c:a","aac"]
        else: args+=["-c","copy"]
        run([*args,"-t",f"{total:.9f}","-movflags","+faststart",str(pathlib.Path(output).resolve())],root,cancelled)
        meta=probe(output)
        if not any(s["codec_type"]=="video" and s.get("width")==width and s.get("height")==height for s in meta["streams"]): raise RuntimeError("输出尺寸验证失败")
        progress(1);return meta
