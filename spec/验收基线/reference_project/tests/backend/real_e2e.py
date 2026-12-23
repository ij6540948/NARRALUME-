"""Actual controller + worker + FFmpeg. No GPU/model claims."""
import os,sys,pathlib,tempfile,subprocess,time,uuid,json,socket,threading
import httpx
def freeport():
 with socket.socket() as s:s.bind(("127.0.0.1",0));return s.getsockname()[1]
def main():
 with tempfile.TemporaryDirectory() as tmp:
  root=pathlib.Path(tmp);env={**os.environ,"FILMFORGE_DATA":str(root/"data")};port=freeport();base=f"http://127.0.0.1:{port}";log=open(root/"controller.log","w+")
  server=subprocess.Popen([sys.executable,"launch.py","--no-browser","--port",str(port)],env=env,stdout=log,stderr=log)
  try:
   c=httpx.Client(base_url=base+"/api/v1/",timeout=120,trust_env=False)
   for _ in range(100):
    try:
     if c.get("health").status_code==200:break
    except:pass
    time.sleep(.25)
   else:raise AssertionError("controller failed")
   print("PASS real HTTP controller; seeded sample assets",len(c.get("assets").json()))
   p={"id":"p1","title":"Test","ratio":"16:9","shots":[{"id":"s1","assetId":"clip","duration":1,"sourceStart":0,"caption":"Test","motion":"none"},{"id":"s2","assetId":"demo-1","duration":1,"motion":"slow-in","caption":"Final"}],"musicId":None,"revision":0}
   clip=root/"clip.mp4"
   subprocess.run(["ffmpeg","-v","error","-y","-f","lavfi","-i","testsrc2=size=320x180:rate=24","-f","lavfi","-i","sine=frequency=440:sample_rate=48000","-t","1.5","-c:v","libx264","-c:a","aac",str(clip)],check=True)
   q={"kind":"video","mime":"video/mp4","name":"test.mp4"}
   assert c.put("local-assets/bad",params=q,content=b"not media").status_code==422
   r=c.put("local-assets/clip",params=q,content=clip.read_bytes());r.raise_for_status();asset=r.json()
   ws={"projects":[p],"assets":[asset],"settings":{}}
   r=c.put("workspace",json={"expected_revision":0,"state":ws});r.raise_for_status();rev=r.json()["revision"]
   assert c.put("workspace",json={"expected_revision":0,"state":{"projects":[],"assets":[]}}).status_code==409
   assert c.get("workspace").json()["state"]["projects"][0]["id"]=="p1"
   print("PASS invalid media rejected; CAS rejects stale tab without overwriting saved project")
   r=c.post("projects/p1/exports",json={"expected_revision":rev,"width":640,"height":360,"fps":24,"idempotency_key":"render-test"});r.raise_for_status();j=r.json();jid=j["id"]
   assert c.post("projects/p1/exports",json={"expected_revision":rev,"width":640,"height":360,"fps":24,"idempotency_key":"render-test"}).json()["id"]==jid
   for _ in range(100):
    job=c.get("jobs/"+jid).json()
    if job["state"] in ("succeeded","permanent_failed","cancelled"):break
    time.sleep(.5)
   assert job["state"]=="succeeded",job
   out=root/"result.mp4";out.write_bytes(c.get("assets/"+job["outputs"][0]+"/content").content)
   m=json.loads(subprocess.check_output(["ffprobe","-v","error","-show_streams","-show_format","-of","json",str(out)]))
   assert abs(float(m["format"]["duration"])-2)<.15
   assert any(x["codec_name"]=="h264" and x["width"]==640 and x["height"]==360 for x in m["streams"])
   assert any(x["codec_name"]=="aac" for x in m["streams"])
   raw=subprocess.check_output(["ffmpeg","-v","error","-i",str(out),"-t","0.5","-map","0:a:0","-f","s16le","-"])
   assert any(raw), "source audio lost"
   print("PASS real FFmpeg worker H264/AAC 640x360 2 seconds original audio retained; idempotency")
   s=c.post("agent/sessions",json={"project_id":"p1","mode":"assisted"}).json()
   assert c.post("agent/sessions/"+s["id"]+"/messages",json={"text":"test"}).status_code==503
   assert not any(x["id"]=="image.generate" for x in c.get("capabilities").json())
   print("PASS missing GPU and LLM stay unavailable")
   server.terminate();server.wait(timeout=10)
   server=subprocess.Popen([sys.executable,"launch.py","--no-browser","--port",str(port)],env=env,stdout=log,stderr=log)
   for _ in range(100):
    try:
     if c.get("health").status_code==200:break
    except:pass
    time.sleep(.25)
   assert c.get("workspace").json()["revision"]==rev
   assert c.get("jobs/"+jid).json()["state"]=="succeeded"
   print("PASS restart restores workspace and job result")
  finally:
   server.terminate();server.wait(timeout=15)
   log.seek(0);print(log.read()[-4000:]);log.close()
if __name__=="__main__":main()
