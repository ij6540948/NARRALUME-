import tempfile,pathlib,subprocess,sys,json
from services.media import render,probe
with tempfile.TemporaryDirectory() as tmp:
 root=pathlib.Path(tmp);img=root/"image.png";tone=root/"tone.wav"
 subprocess.run(["ffmpeg","-v","error","-y","-f","lavfi","-i","color=c=blue:size=640x360","-frames:v","1",str(img)],check=True)
 subprocess.run(["ffmpeg","-v","error","-y","-f","lavfi","-i","sine=frequency=880:sample_rate=48000","-t","1",str(tone)],check=True)
 p={"shots":[{"assetId":"i","duration":1,"caption":"FilmForge","motion":"slow-in"}],"musicId":"m","musicVolume":.6}
 assets={"i":{"path":str(img),"kind":"image"},"m":{"path":str(tone),"kind":"audio"}}
 for w,h in [(1920,1080),(3840,2160)]:
  out=root/f"{w}.mp4";m=render(p,assets,out,w,h,24)
  v=next(x for x in m["streams"] if x["codec_type"]=="video")
  assert v["width"]==w and v["height"]==h and v["codec_name"]=="h264"
  assert v["avg_frame_rate"]=="24/1"
  assert any(s["codec_type"]=="audio" for s in m["streams"])
  print(f"PASS {w}x{h} 24fps encoded with BGM, file bytes {out.stat().st_size}; source is 640x360, not native AI 4K")
