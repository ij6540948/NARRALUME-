"""Protocol-level fault injection. Only queue operations, never fabricated successful media."""
import tempfile,os,sys,pathlib,sqlite3
with tempfile.TemporaryDirectory() as td:
 os.environ["FILMFORGE_DATA"]=td
 from services.controller import app,TOKEN,DB
 from fastapi.testclient import TestClient
 # ASGI test client uses loopback identity; unlike real transport test, this tests protocol only.
 c=TestClient(app,client=("127.0.0.1",60000),base_url="http://127.0.0.1",headers={"Authorization":"Bearer "+TOKEN})
 def job(k):return c.post("/api/v1/jobs",json={"idempotency_key":k,"capability":"render.mp4","params":{}}).json()
 j1,j2=job("one"),job("two")
 def lease(w):return c.post("/api/v1/workers/"+w+"/lease",json={"capabilities":["render.mp4"]}).json()
 a,b=lease("node-a"),lease("node-b");assert a["id"]!=b["id"];assert lease("node-a") is None
 print("PASS two independent lease holders and one task per node")
 with sqlite3.connect(DB) as sql:sql.execute("UPDATE jobs SET expires=0 WHERE id=?",(a["id"],))
 retry=lease("node-c");assert retry["id"]==a["id"] and retry["fence"]==a["fence"]+1
 r=c.post(f"/api/v1/workers/node-a/jobs/{a['id']}/commit",json={"fence":a["fence"],"state":"permanent_failed","outputs":[]})
 assert r.status_code==409
 print("PASS expired lease redispatched; stale worker fenced")
 r=c.post(f"/api/v1/workers/node-c/jobs/{a['id']}/commit",json={"fence":retry["fence"],"state":"succeeded","outputs":[]})
 assert r.status_code==422
 print("PASS no false success without media")
 c.post(f"/api/v1/jobs/{a['id']}/cancel")
 r=c.post(f"/api/v1/workers/node-c/jobs/{a['id']}/commit",json={"fence":retry["fence"],"state":"cancelled","outputs":[]})
 assert r.json()["state"]=="cancelled"
 print("PASS cancellation only acknowledged on commit")
 # remote token is worker scoped.
 remote=TestClient(app,client=("10.0.0.2",60000),base_url="https://controller.lan",headers={"Authorization":"Bearer "+TOKEN})
 assert remote.get("/api/v1/workspace").status_code==403
 assert remote.post("/api/v1/workers/node-d/heartbeat",json={"capabilities":[]}).status_code==200
 assert TestClient(app,client=("10.0.0.2",60000),base_url="https://controller.lan").post("/api/v1/workers/node-d/heartbeat",json={}).status_code==401
 print("PASS remote token worker scope and unauthorized denial")
