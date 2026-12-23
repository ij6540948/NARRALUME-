"""One process per machine. Only configured local engines; no arbitrary shell execution."""
import argparse,json,os,pathlib,tempfile,time,threading,socket,uuid,copy,subprocess,shutil
import httpx, ssl
from .media import render,probe
from urllib.parse import urlsplit
def local_engine(url):
    u=urlsplit(url)
    if u.scheme!="http" or u.hostname not in ("localhost","127.0.0.1","::1") or u.username or u.password:raise ValueError("引擎必须仅绑定本机")
    return url.rstrip("/")
def comfy(config,cap,params,root,cancelled):
    base=local_engine(config["comfy_url"]);spec=config["templates"][cap]
    graph=json.loads(pathlib.Path(spec["graph"]).read_text(encoding="utf-8"))
    if not isinstance(graph,dict) or any(not isinstance(v,dict) or "class_type" not in v for v in graph.values()):raise ValueError("必须提供经过审核的 API prompt graph")
    graph=copy.deepcopy(graph)
    if "prompt" not in spec.get("bindings",{}):raise ValueError("工作流未绑定提示词")
    for field,binding in spec["bindings"].items():
        if field in params:graph[str(binding["node"])]["inputs"][binding["input"]]=params[field]
    with httpx.Client(timeout=60,trust_env=False) as c:
        info=c.get(base+"/object_info");info.raise_for_status();nodes=info.json()
        if any(v["class_type"] not in nodes for v in graph.values()):raise ValueError("模板包含未安装节点")
        r=c.post(base+"/prompt",json={"prompt":graph,"client_id":str(uuid.uuid4())});r.raise_for_status();pid=r.json()["prompt_id"]
        deadline=time.monotonic()+7200
        try:
            while time.monotonic()<deadline:
                if cancelled():raise InterruptedError("取消")
                r=c.get(base+"/history/"+pid);r.raise_for_status();entry=r.json().get(pid)
                if entry:
                    status=entry.get("status",{})
                    if status.get("status_str")=="error":raise RuntimeError("ComfyUI 推理失败："+str(status)[:800])
                    outputs=[]
                    for node in entry.get("outputs",{}).values():
                        for key in ("images","gifs","videos"):
                            for a in node.get(key,[]):
                                if a.get("type")!="output":continue
                                ext=pathlib.Path(a["filename"]).suffix.lower()
                                if ext not in (".png",".jpg",".jpeg",".webp",".mp4",".webm"):continue
                                out=root/(str(uuid.uuid4())+ext)
                                with c.stream("GET",base+"/view",params={k:a[k] for k in ("filename","subfolder","type") if k in a}) as res:
                                    res.raise_for_status()
                                    with out.open("wb") as f:
                                        for chunk in res.iter_bytes():f.write(chunk)
                                probe(out);outputs.append(out)
                    if outputs:return outputs
                    raise RuntimeError("引擎结束但没有真实媒体输出")
                time.sleep(1)
            raise TimeoutError("推理超时")
        except InterruptedError:
            # This worker owns its isolated engine; queued prompt removed and running interrupted.
            c.post(base+"/queue",json={"delete":[pid]});c.post(base+"/interrupt");raise

def run_worker(base,token,wid,config,stop=None):
    stop=stop or threading.Event()
    verify=ssl.create_default_context(cafile=config["ca_file"]) if config.get("ca_file") else True
    client=httpx.Client(verify=verify,base_url=base.rstrip("/")+"/api/v1/",headers={"Authorization":"Bearer "+token},timeout=120,trust_env=False)
    def call(method,path,**kw):
        res=client.request(method,path,**kw);res.raise_for_status();return res.json()
    caps=[]
    if shutil.which("ffmpeg") and shutil.which("ffprobe"):caps.append("render.mp4")
    if config.get("comfy_url"):
        try:
            r=httpx.get(local_engine(config["comfy_url"])+"/object_info",timeout=5,trust_env=False);r.raise_for_status()
            for cap,spec in config.get("templates",{}).items():
                graph=json.loads(pathlib.Path(spec["graph"]).read_text(encoding="utf-8"))
                if cap in ("image.generate","video.generate") and "prompt" in spec.get("bindings",{}) and all(n.get("class_type") in r.json() for n in graph.values()):caps.append(cap)
        except Exception as e:print("ComfyUI 未就绪:",e,flush=True)
    try:
        gpu=subprocess.run(["nvidia-smi","--query-gpu=name,memory.total,memory.free","--format=csv,noheader"],capture_output=True,text=True,timeout=10).stdout.strip()
    except Exception:gpu=""
    info={"name":socket.gethostname(),"gpu":gpu,"capabilities":caps}
    print("Worker",wid,caps,flush=True)
    while not stop.is_set():
        try:
            call("POST",f"workers/{wid}/heartbeat",json=info)
            j=call("POST",f"workers/{wid}/lease",json={"capabilities":caps})
            if not j:stop.wait(2);continue
            jid=j["id"];fence=j["fence"];finished=threading.Event();cancel=threading.Event()
            def beat():
                while not finished.wait(5):
                    try:
                        r=call("POST",f"workers/{wid}/heartbeat",json={**info,"job_id":jid,"fence":fence})
                        job=r["job"]
                        if job["state"]!="running" or job["fence"]!=fence or job["worker"]!=wid:cancel.set()
                    except Exception:cancel.set()
            t=threading.Thread(target=beat,daemon=True);t.start()
            def cancelled():return cancel.is_set() or stop.is_set()
            outputs=[];status="succeeded";error=None
            try:
                with tempfile.TemporaryDirectory(prefix="filmforge-worker-") as tmp:
                    root=pathlib.Path(tmp);p=j["request"]["params"];cap=j["request"]["capability"]
                    if cap=="render.mp4":
                        assets={}
                        for aid,meta in p["assets"].items():
                            out=root/(str(uuid.uuid4())+{ "image/png":".png","image/jpeg":".jpg","image/webp":".webp","image/gif":".gif","video/mp4":".mp4","video/webm":".webm","video/quicktime":".mov","video/x-matroska":".mkv","audio/wav":".wav","audio/x-wav":".wav","audio/mpeg":".mp3","audio/mp4":".m4a","audio/ogg":".ogg","audio/flac":".flac","audio/webm":".webm"}[meta["mime"]])
                            h=__import__("hashlib").sha256()
                            with client.stream("GET",f"assets/{aid}/content") as res:
                                res.raise_for_status()
                                with out.open("wb") as f:
                                    for chunk in res.iter_bytes():h.update(chunk);f.write(chunk)
                            if h.hexdigest()!=meta["sha256"]:raise ValueError("素材哈希不一致")
                            assets[aid]={**meta,"path":str(out)}
                        out=root/"film.mp4";render(p["project"],assets,out,int(p["width"]),int(p["height"]),int(p["fps"]),cancelled);files=[out]
                    else:files=comfy(config,cap,p,root,cancelled)
                    for out in files:
                        if cancelled():raise InterruptedError()
                        suffix=out.suffix.lower();mime={".mp4":"video/mp4",".webm":"video/webm",".png":"image/png",".jpg":"image/jpeg",".jpeg":"image/jpeg",".webp":"image/webp"}[suffix];aid=str(uuid.uuid4())
                        with out.open("rb") as f:
                            res=client.put("local-assets/"+aid,params={"kind":mime.split("/")[0],"mime":mime,"name":out.name},content=iter(lambda:f.read(1024*1024),b""))
                            res.raise_for_status();outputs.append(aid)
            except InterruptedError as e:status="cancelled";error=str(e)
            except Exception as e:status="permanent_failed";error=str(e)[:2500]
            finally:
                finished.set();t.join(timeout=6)
            call("POST",f"workers/{wid}/jobs/{jid}/commit",json={"fence":fence,"state":status,"outputs":outputs,"error":error})
        except Exception as e:print("Worker connection or lease error:",str(e)[:300],flush=True);stop.wait(3)
    client.close()
if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--controller",required=True);p.add_argument("--token-file",required=True);p.add_argument("--id",default=socket.gethostname());p.add_argument("--config");a=p.parse_args()
    run_worker(a.controller,pathlib.Path(a.token_file).read_text().strip(),a.id,json.loads(pathlib.Path(a.config).read_text()) if a.config else {})
