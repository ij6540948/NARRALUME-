"""Real local controller: durable SQLite, immutable assets, revision CAS, fenced worker queue."""
import os, json, sqlite3, pathlib, hashlib, time, secrets, uuid, shutil, tempfile, contextlib
from fastapi import FastAPI, Request, HTTPException, Body
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from .media import probe
from urllib.parse import urlsplit
ROOT=pathlib.Path(os.environ.get("FILMFORGE_DATA",str(pathlib.Path.home()/"FilmForgeData"))).resolve()
ROOT.mkdir(parents=True,exist_ok=True); (ROOT/"objects").mkdir(exist_ok=True)
DB=ROOT/"controller.sqlite3"; TOKEN_FILE=ROOT/"worker-token.txt"
if not TOKEN_FILE.exists():
    try:
        with TOKEN_FILE.open("x") as f:f.write(secrets.token_urlsafe(32))
        if os.name!="nt":TOKEN_FILE.chmod(0o600)
    except FileExistsError:pass
TOKEN=TOKEN_FILE.read_text().strip()
def uid():return str(uuid.uuid4())
def dump(x):return json.dumps(x,ensure_ascii=False,separators=(",",":"))
def now():return time.time()
@contextlib.contextmanager
def db(write=False):
    c=sqlite3.connect(DB,timeout=30,isolation_level=None);c.row_factory=sqlite3.Row
    try:
        if write:c.execute("BEGIN IMMEDIATE")
        yield c
        if write:c.commit()
    except: 
        if write:c.rollback()
        raise
    finally:c.close()
with db() as c:
    c.executescript("""PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,state TEXT NOT NULL);
    INSERT OR IGNORE INTO workspace VALUES(1,0,'null');
    CREATE TABLE IF NOT EXISTS revisions(revision INTEGER PRIMARY KEY,state TEXT,created REAL);
    CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY,sha TEXT,meta TEXT);
    CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,key TEXT UNIQUE,request TEXT,state TEXT,worker TEXT,fence INTEGER DEFAULT 0,expires REAL DEFAULT 0,progress REAL DEFAULT 0,outputs TEXT DEFAULT '[]',error TEXT,attempts INTEGER DEFAULT 0,created REAL);
    CREATE TABLE IF NOT EXISTS workers(id TEXT PRIMARY KEY,info TEXT,seen REAL);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,project TEXT,mode TEXT,messages TEXT);
    CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,project TEXT,revision INTEGER,payload TEXT,approval TEXT,used INTEGER DEFAULT 0);
    """)
app=FastAPI(title="FilmForge Controller",version="2.0")
@app.middleware("http")
async def access(req:Request,call_next):
    local=req.client and req.client.host in ("127.0.0.1","::1")
    bearer=req.headers.get("authorization","")
    authorized=secrets.compare_digest(bearer,"Bearer "+TOKEN)
    # Browser API is loopback same origin; remote clients require explicit secret.
    host=req.headers.get("host","").split(":")[0]
    origin=req.headers.get("origin")
    if origin and origin!=str(req.base_url).rstrip("/"):return JSONResponse({"detail":"跨站请求已拒绝"},403)
    if req.url.path.startswith("/api/") and not (local and host in ("127.0.0.1","localhost")):
        path=req.url.path
        allowed=path.startswith("/api/v1/workers/") or path.startswith("/api/v1/local-assets/") or (path.startswith("/api/v1/assets/") and path.endswith("/content"))
        if not authorized:return JSONResponse({"detail":"需要计算节点访问令牌"},401)
        if not allowed:return JSONResponse({"detail":"节点令牌不能修改工程"},403)
    return await call_next(req)
def fail(msg,code=400):raise HTTPException(code,msg)
def state(c):
    r=c.execute("SELECT * FROM workspace WHERE id=1").fetchone();return {"revision":r["revision"],"state":json.loads(r["state"])}
def validate_ws(s,c):
    if not isinstance(s,dict) or not isinstance(s.get("projects"),list) or not isinstance(s.get("assets"),list):fail("无效工程")
    ids=set()
    available={a["id"] for a in s["assets"] if isinstance(a,dict) and isinstance(a.get("id"),str)}|{f"demo-{i}" for i in range(4)}
    for p in s["projects"]:
        if not isinstance(p.get("id"),str) or p["id"] in ids or p.get("ratio") not in ("16:9","9:16","1:1","2.39:1") or not 1<=len(p.get("shots",[]))<=200:fail("无效工程数据")
        ids.add(p["id"]);si=set()
        for shot in p["shots"]:
            if not isinstance(shot.get("id"),str) or shot["id"] in si or not isinstance(shot.get("duration"),(int,float)) or not 1<=shot["duration"]<=60:fail("无效镜头")
            si.add(shot["id"])
            if shot.get("assetId") and shot["assetId"] not in available:fail("素材引用不存在")
        if p.get("musicId") and p["musicId"] not in available:fail("音乐引用不存在")
    return s
def put(c,expected,s):
    old=state(c)
    if expected!=old["revision"]:fail("工程版本冲突：另一窗口已保存。请先备份当前编辑再刷新。",409)
    validate_ws(s,c);r=expected+1
    c.execute("INSERT INTO revisions VALUES(?,?,?)",(r,dump(s),now()))
    c.execute("UPDATE workspace SET revision=?,state=? WHERE id=1",(r,dump(s)))
    return r
@app.get("/api/v1/health")
def health():return {"schema_version":"1.0.0","status":"ok","offline_mode":True,"controller":"filmforge-2"}
@app.get("/api/v1/workspace")
def workspace():
    with db() as c:return state(c)
@app.put("/api/v1/workspace")
def save(body:dict):
    with db(True) as c:return {"revision":put(c,body.get("expected_revision"),body.get("state"))}
@app.get("/api/v1/workspace/revisions")
def revisions():
    with db() as c:return [dict(r) for r in c.execute("SELECT revision,created FROM revisions ORDER BY revision DESC LIMIT 100")]
@app.get("/api/v1/workspace/revisions/{revision}")
def snapshot(revision:int):
    with db() as c:
        r=c.execute("SELECT state FROM revisions WHERE revision=?",(revision,)).fetchone()
        if not r:fail("版本不存在",404)
        return json.loads(r["state"])

async def store(req:Request, asset_id:str, kind:str, mime:str, name:str):
    if kind not in ("image","video","audio") or len(asset_id)>100:fail("非法素材")
    allowed={"image":("image/png","image/jpeg","image/webp","image/gif"),"video":("video/mp4","video/webm","video/quicktime","video/x-matroska"),"audio":("audio/wav","audio/x-wav","audio/mpeg","audio/mp4","audio/ogg","audio/flac","audio/webm")}
    if mime not in allowed[kind]:fail("不支持此媒体格式")
    fd,tmp=tempfile.mkstemp(dir=ROOT);os.close(fd);h=hashlib.sha256();size=0
    try:
        with open(tmp,"wb") as f:
            async for chunk in req.stream():
                size+=len(chunk)
                if size>10*1024**3:fail("文件超过10GB",413)
                h.update(chunk);f.write(chunk)
            f.flush();os.fsync(f.fileno())
        try:media=probe(tmp)
        except Exception:fail("素材无法解码",422)
        streams=media["streams"]
        if kind=="audio" and not any(s["codec_type"]=="audio" for s in streams):fail("无音频轨",422)
        if kind!="audio" and not any(s["codec_type"]=="video" for s in streams):fail("无画面轨",422)
        sha=h.hexdigest();dest=ROOT/"objects"/sha
        if not dest.exists():os.replace(tmp,dest)
        meta={"id":asset_id,"name":name[:300],"kind":kind,"mime":mime,"bytes":size,"sha256":sha,"media_info":media,"createdAt":int(now()*1000)}
        with db(True) as c:
            old=c.execute("SELECT sha FROM assets WHERE id=?",(asset_id,)).fetchone()
            if old and old["sha"]!=sha:fail("素材ID冲突",409)
            c.execute("INSERT OR IGNORE INTO assets VALUES(?,?,?)",(asset_id,sha,dump(meta)))
        return meta
    finally:
        pathlib.Path(tmp).unlink(missing_ok=True)
@app.put("/api/v1/local-assets/{asset_id}")
async def upload(asset_id:str,req:Request,kind:str,mime:str,name:str="素材"):
    return await store(req,asset_id,kind,mime,name)
@app.get("/api/v1/assets/{asset_id}/content")
def content(asset_id:str):
    with db() as c:
        r=c.execute("SELECT * FROM assets WHERE id=?",(asset_id,)).fetchone()
        if not r:fail("素材不存在",404)
        return FileResponse(ROOT/"objects"/r["sha"],media_type=json.loads(r["meta"])["mime"])
@app.get("/api/v1/assets")
def assets():
    with db() as c:return [json.loads(r["meta"]) for r in c.execute("SELECT meta FROM assets")]
def jobrow(r):
    if not r:fail("任务不存在",404)
    j=dict(r);j["request"]=json.loads(j["request"]);j["outputs"]=json.loads(j["outputs"]);return j
def reap(c):
    c.execute("UPDATE jobs SET state=CASE WHEN state='cancelling' THEN 'cancelled' WHEN attempts>=3 THEN 'permanent_failed' ELSE 'queued' END, worker=NULL,expires=0,error='租约超时' WHERE state IN ('running','cancelling') AND expires<?",(now(),))
def enqueue(c,b):
    key=b.get("idempotency_key")
    if not isinstance(key,str) or not key:fail("缺少幂等键")
    old=c.execute("SELECT * FROM jobs WHERE key=?",(key,)).fetchone()
    if old:
        if json.loads(old["request"])!=b:fail("幂等键参数冲突",409)
        return jobrow(old)
    cap=b.get("capability")
    if cap not in ("render.mp4","image.generate","video.generate"):fail("未支持的执行类型",422)
    jid=uid();c.execute("INSERT INTO jobs(id,key,request,state,created) VALUES(?,?,?,'queued',?)",(jid,key,dump(b),now()))
    return jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(jid,)).fetchone())
@app.post("/api/v1/jobs")
def submit(b:dict):
    with db(True) as c:return enqueue(c,b)
@app.get("/api/v1/jobs")
def jobs():
    with db(True) as c:
        reap(c);return [jobrow(r) for r in c.execute("SELECT * FROM jobs ORDER BY created DESC LIMIT 200")]
@app.get("/api/v1/jobs/{jid}")
def job(jid:str):
    with db(True) as c:
        reap(c);return jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(jid,)).fetchone())
@app.post("/api/v1/jobs/{jid}/cancel")
def cancel(jid:str):
    with db(True) as c:
        c.execute("UPDATE jobs SET state=CASE WHEN state='queued' THEN 'cancelled' WHEN state='running' THEN 'cancelling' ELSE state END WHERE id=?",(jid,))
        return jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(jid,)).fetchone())
@app.post("/api/v1/workers/{wid}/heartbeat")
def heartbeat(wid:str,b:dict):
    with db(True) as c:
        c.execute("INSERT INTO workers VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET info=excluded.info,seen=excluded.seen",(wid,dump(b),now()))
        jid=b.get("job_id")
        if jid:c.execute("UPDATE jobs SET expires=? WHERE id=? AND worker=? AND fence=? AND state IN ('running','cancelling')",(now()+45,jid,wid,b.get("fence")))
        reap(c);return {"job":jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(jid,)).fetchone()) if jid else None}
@app.post("/api/v1/workers/{wid}/lease")
def lease(wid:str,b:dict):
    caps=b.get("capabilities",[])
    with db(True) as c:
        reap(c)
        if c.execute("SELECT 1 FROM jobs WHERE worker=? AND state IN ('running','cancelling')",(wid,)).fetchone():return None
        for r in c.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY created"):
            if json.loads(r["request"]).get("capability") in caps:
                c.execute("UPDATE jobs SET state='running',worker=?,fence=fence+1,expires=?,attempts=attempts+1 WHERE id=?",(wid,now()+45,r["id"]))
                return jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(r["id"],)).fetchone())
    return None
@app.post("/api/v1/workers/{wid}/jobs/{jid}/commit")
def commit(wid:str,jid:str,b:dict):
    with db(True) as c:
        reap(c);r=jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(jid,)).fetchone())
        if r["worker"]!=wid or r["fence"]!=b.get("fence") or r["state"] not in ("running","cancelling"):fail("过期租约",409)
        outputs=b.get("outputs",[]);status=b.get("state")
        if r["state"]=="cancelling":status="cancelled";outputs=[]
        if status not in ("succeeded","permanent_failed","cancelled"):fail("非法状态")
        if status=="succeeded":
            expected="image" if r["request"]["capability"]=="image.generate" else "video"
            if not isinstance(outputs,list) or not outputs:fail("真实输出素材缺失",422)
            for a in outputs:
                row=c.execute("SELECT meta FROM assets WHERE id=?",(a,)).fetchone()
                if not row or json.loads(row["meta"])["kind"]!=expected:fail("真实输出素材类型不正确",422)
        c.execute("UPDATE jobs SET state=?,outputs=?,error=?,progress=?,expires=0 WHERE id=?",(status,dump(outputs),b.get("error"),1 if status=="succeeded" else 0,jid))
        return jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(jid,)).fetchone())
@app.get("/api/v1/cluster")
def cluster():
    with db(True) as c:
        reap(c);return {"workers":[{"id":r["id"],**json.loads(r["info"]),"online":now()-r["seen"]<30} for r in c.execute("SELECT * FROM workers")],"active_jobs":c.execute("SELECT count(*) FROM jobs WHERE state IN ('running','queued')").fetchone()[0]}
@app.get("/api/v1/capabilities")
def capabilities():
    active=cluster()["workers"];ids={cap for w in active if w["online"] for cap in w.get("capabilities",[])}
    return [{"id":x,"offline":True,"input_kinds":["text"] if x!="render.mp4" else ["timeline"],"output_kinds":["image" if x=="image.generate" else "video"],"params_schema":{"properties":{"prompt":{"type":"string"}}}} for x in sorted(ids)]
@app.post("/api/v1/projects")
def create_project(b:dict):
    # Client supplies its existing local UUID, so no disconnected placeholder project.
    pid=b.get("local_id") or str(b.get("idempotency_key","")).removeprefix("ff-")
    with db() as c:
        ws=state(c);p=next((p for p in (ws["state"] or {}).get("projects",[]) if p["id"]==pid),None)
        if not p:fail("请先保存工程",409)
        return {"id":pid,"current_revision":ws["revision"]}
@app.get("/api/v1/projects/{pid}")
def project(pid:str):
    with db() as c:
        ws=state(c);p=next((p for p in (ws["state"] or {}).get("projects",[]) if p["id"]==pid),None)
        if not p:fail("工程不存在",404)
        return {"project":p,"revision":ws["revision"]}
@app.post("/api/v1/projects/{pid}/exports")
def export(pid:str,b:dict):
    with db(True) as c:
        ws=state(c);p=next((p for p in (ws["state"] or {}).get("projects",[]) if p["id"]==pid),None)
        if not p:fail("工程不存在",404)
        if b.get("expected_revision")!=ws["revision"]:fail("请先保存当前版本",409)
        refs={s.get("assetId") for s in p["shots"]}|({p["musicId"]} if p.get("musicId") else set())
        if None in refs:fail("缺少画面",422)
        found={}
        for aid in refs:
            r=c.execute("SELECT meta FROM assets WHERE id=?",(aid,)).fetchone()
            if not r:fail("素材尚未上传："+str(aid),422)
            found[aid]=json.loads(r["meta"])
        return enqueue(c,{"project_id":pid,"capability":"render.mp4","params":{"project":p,"assets":found,"width":b.get("width"),"height":b.get("height"),"fps":b.get("fps")},"idempotency_key":b.get("idempotency_key")})
# Director plans are actual local llama-server requests; validation and approval
# precede changes. No fake plan when a model is unavailable.
@app.post("/api/v1/agent/sessions")
def session(b:dict):
    pid=b.get("project_id")
    project(pid)
    if b.get("mode") not in ("auto","assisted"):fail("非法模式")
    sid=uid()
    with db(True) as c:c.execute("INSERT INTO sessions VALUES(?,?,?,'[]')",(sid,pid,b["mode"]))
    return {"id":sid}
@app.post("/api/v1/agent/sessions/{sid}/messages")
def message(sid:str,b:dict):
    import httpx
    base=os.environ.get("FILMFORGE_LLAMA_URL","")
    if not base or urlsplit(base).hostname not in ("127.0.0.1","localhost","::1"):fail("未配置本地 llama-server",503)
    with db() as c:
        sess=c.execute("SELECT * FROM sessions WHERE id=?",(sid,)).fetchone()
        if not sess:fail("会话不存在",404)
        ctx=state(c);p=next((p for p in (ctx["state"] or {}).get("projects",[]) if p["id"]==sess["project"]),None)
        if not p:fail("工程不存在",404)
        mode=sess["mode"]
    text=b.get("text","")
    if not isinstance(text,str) or not 1<=len(text)<=20000:fail("指令长度不合法")
    schema={"type":"object","required":["summary","shots"],"properties":{"summary":{"type":"string"},"shots":{"type":"array","minItems":1,"maxItems":12,"items":{"type":"object","required":["title","description","duration","caption"],"properties":{"title":{"type":"string"},"description":{"type":"string"},"duration":{"type":"integer","minimum":1,"maximum":15},"caption":{"type":"string"}}}}}}
    messages=[{"role":"system","content":"你是影视导演。只输出JSON，summary为变更概述，shots为完整的新分镜（title,description,duration秒,caption）。保持故事连续。不得输出命令、URL或路径。"},{"role":"user","content":dump({"project":p,"request":text,"mode":mode})}]
    try:
        r=httpx.post(base.rstrip("/")+"/v1/chat/completions",json={"messages":messages,"model":os.environ.get("FILMFORGE_LLAMA_MODEL","local"),"response_format":{"type":"json_object","schema":schema},"max_tokens":4000},timeout=180,trust_env=False);r.raise_for_status()
        data=json.loads(r.json()["choices"][0]["message"]["content"])
        shots=data["shots"]
        if not isinstance(data["summary"],str) or not 1<=len(shots)<=12:raise ValueError()
        clean=[]
        for s in shots:
            if type(s["duration"]) is not int or not 1<=s["duration"]<=15 or any(not isinstance(s[k],str) or len(s[k])>2000 for k in ("title","description","caption")):raise ValueError()
            clean.append({"id":uid(),"title":s["title"],"description":s["description"],"duration":s["duration"],"caption":s["caption"],"assetId":None,"motion":"none","sourceStart":0})
    except Exception as e:fail("本地导演未返回有效分镜："+str(e)[:500],502)
    pid=uid()
    with db(True) as c:c.execute("INSERT INTO plans VALUES(?,?,?,?,?,0)",(pid,p["id"],ctx["revision"],dump({"summary":data["summary"],"shots":clean,"mode":mode}),secrets.token_urlsafe(24)))
    return {"message":{"text":data["summary"]},"plan_proposals":[{"id":pid,"expected_revision":ctx["revision"]}]}
@app.post("/api/v1/agent/plans/{pid}/preview")
def preview(pid:str,b:dict):
    with db() as c:
        r=c.execute("SELECT * FROM plans WHERE id=?",(pid,)).fetchone()
        if not r or r["used"]:fail("计划不存在或已执行",404)
        if b.get("expected_revision")!=r["revision"] or state(c)["revision"]!=r["revision"]:fail("工程已修改，请重新生成计划",409)
        payload=json.loads(r["payload"])
        return {"approval_id":r["approval"],"diff":[{"summary":f'替换分镜 {len(payload["shots"])} 个。已有镜头在历史版本中保留。'},*[{"summary":s["title"]+" · "+s["description"]+" · "+str(s["duration"])+"秒"} for s in payload["shots"]]],"plan":payload}
with db() as c:c.execute("CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,project TEXT,revision INTEGER,state TEXT,details TEXT)")
@app.post("/api/v1/agent/plans/{pid}/apply")
def apply(pid:str,b:dict):
    with db(True) as c:
        r=c.execute("SELECT * FROM plans WHERE id=?",(pid,)).fetchone()
        if not r or r["used"] or b.get("approval_id")!=r["approval"]:fail("计划无效或缺少确认",409)
        ws=state(c);p=next((p for p in (ws["state"] or {}).get("projects",[]) if p["id"]==r["project"]),None)
        if not p or b.get("expected_revision")!=r["revision"] or ws["revision"]!=r["revision"]:fail("版本冲突",409)
        payload=json.loads(r["payload"]);p["shots"]=payload["shots"];p["revision"]+=1
        if payload["mode"]=="auto":
            active=[json.loads(w["info"]) for w in c.execute("SELECT info FROM workers WHERE seen>?",(now()-30,))]
            if not any("video.generate" in w.get("capabilities",[]) for w in active):fail("自动制作需要可用的本地视频工作流，尚未就绪",503)
        rev=put(c,ws["revision"],ws["state"]);c.execute("UPDATE plans SET used=1 WHERE id=?",(pid,))
        if payload["mode"]!="auto":return {"id":pid,"revision":rev}
        rid=uid();jobs=[]
        for shot in p["shots"]:
            j=enqueue(c,{"project_id":p["id"],"capability":"video.generate","params":{"prompt":shot["description"],"duration":shot["duration"]},"idempotency_key":rid+"-"+shot["id"]});jobs.append({"shot":shot["id"],"job":j["id"]})
        c.execute("INSERT INTO runs VALUES(?,?,?,'generating',?)",(rid,p["id"],rev,dump({"jobs":jobs})))
        return {"id":rid,"revision":rev,"run_id":rid}
@app.get("/api/v1/runs/{rid}")
def run_status(rid:str):
    with db() as c:
        row=c.execute("SELECT * FROM runs WHERE id=?",(rid,)).fetchone()
        if not row:fail("自动制作任务不存在",404)
        return {**dict(row),"details":json.loads(row["details"])}
def advance_runs():
    """Explicit persistent run reconciliation. Never overwrites concurrently edited project."""
    with db(True) as c:
        reap(c)
        for r in c.execute("SELECT * FROM runs WHERE state IN ('generating','rendering')").fetchall():
            d=json.loads(r["details"]);ws=state(c)
            if r["state"]=="rendering":
                j=jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(d["render"],)).fetchone())
                if j["state"] in ("succeeded","permanent_failed","cancelled"):c.execute("UPDATE runs SET state=? WHERE id=?",(j["state"],r["id"]))
                continue
            jobs=[jobrow(c.execute("SELECT * FROM jobs WHERE id=?",(x["job"],)).fetchone()) for x in d["jobs"]]
            if any(j["state"] in ("permanent_failed","cancelled") for j in jobs):c.execute("UPDATE runs SET state='failed' WHERE id=?",(r["id"],));continue
            if not all(j["state"]=="succeeded" for j in jobs):continue
            if ws["revision"]!=r["revision"]:c.execute("UPDATE runs SET state='conflict' WHERE id=?",(r["id"],));continue
            p=next(p for p in ws["state"]["projects"] if p["id"]==r["project"]);found={}
            for x,j in zip(d["jobs"],jobs):
                aid=j["outputs"][0];a=json.loads(c.execute("SELECT meta FROM assets WHERE id=?",(aid,)).fetchone()["meta"])
                if a["kind"]!="video":break
                found[aid]=a;next(s for s in p["shots"] if s["id"]==x["shot"])["assetId"]=aid;ws["state"]["assets"].append(a)
            else:
                if p.get("musicId"):
                    aid=p["musicId"];found[aid]=json.loads(c.execute("SELECT meta FROM assets WHERE id=?",(aid,)).fetchone()["meta"])
                target={"16:9":(1280,720),"9:16":(720,1280),"1:1":(720,720),"2.39:1":(1720,720)}[p["ratio"]]
                rev=put(c,ws["revision"],ws["state"])
                j=enqueue(c,{"project_id":p["id"],"capability":"render.mp4","params":{"project":p,"assets":found,"width":target[0],"height":target[1],"fps":24},"idempotency_key":r["id"]+"-render"})
                d["render"]=j["id"];c.execute("UPDATE runs SET state='rendering',revision=?,details=? WHERE id=?",(rev,dump(d),r["id"]));continue
            c.execute("UPDATE runs SET state='failed' WHERE id=?",(r["id"],))


def seed_demo():
    sheet=pathlib.Path(__file__).resolve().parents[1]/"src/assets/coast-contact-sheet.png"
    if not sheet.exists() or not shutil.which("ffmpeg"):return
    import subprocess
    with tempfile.TemporaryDirectory() as tmp:
        for i in range(4):
            aid=f"demo-{i}"
            with db() as c:
                if c.execute("SELECT 1 FROM assets WHERE id=?",(aid,)).fetchone():continue
            out=pathlib.Path(tmp)/f"{i}.png"
            subprocess.run(["ffmpeg","-v","error","-y","-i",str(sheet),"-vf",f"crop=iw/2:ih/2:iw/2*{i%2}:ih/2*{i//2}","-frames:v","1",str(out)],check=True,timeout=30)
            data=out.read_bytes();sha=hashlib.sha256(data).hexdigest();dest=ROOT/"objects"/sha
            if not dest.exists():os.replace(out,dest)
            meta={"id":aid,"kind":"image","mime":"image/png","name":aid,"sha256":sha,"bytes":len(data),"createdAt":0,"media_info":probe(dest)}
            with db(True) as c:c.execute("INSERT OR IGNORE INTO assets VALUES(?,?,?)",(aid,sha,dump(meta)))
seed_demo()

# Static browser distribution served same-origin; no CORS required.
app.mount("/",StaticFiles(directory=str(pathlib.Path(__file__).resolve().parents[1]/"dist"),html=True),name="web")
