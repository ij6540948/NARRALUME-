"""Start same-origin controller and local CPU render worker. Explicit LAN enrollment optional."""
import os,threading,webbrowser,sys,pathlib,argparse,subprocess,time
import uvicorn
from services.controller import app,ROOT,TOKEN,advance_runs
from services.worker import run_worker
parser=argparse.ArgumentParser();parser.add_argument("--host",default="127.0.0.1");parser.add_argument("--port",type=int,default=8766);parser.add_argument("--no-browser",action="store_true");parser.add_argument("--worker-config");parser.add_argument("--ssl-certfile");parser.add_argument("--ssl-keyfile");parser.add_argument("--ca-file");a=parser.parse_args()
if a.host!="127.0.0.1" and not(a.ssl_certfile and a.ssl_keyfile and a.ca_file):sys.exit("LAN mode requires TLS certificate, key and CA; use loopback otherwise.")
if a.host!="127.0.0.1": print("LAN mode: worker connections require token from",ROOT/"worker-token.txt",flush=True)
url=f"{'https' if a.ssl_certfile else 'http'}://127.0.0.1:{a.port}"
stop=threading.Event()
config={}
if a.worker_config:
 import json
 config=json.loads(pathlib.Path(a.worker_config).read_text(encoding="utf-8"))
if a.ca_file:config["ca_file"]=a.ca_file
threading.Thread(target=run_worker,args=(url,TOKEN,"controller-render",config,stop),daemon=True).start()
def coordinator():
 while not stop.wait(2):
  try:advance_runs()
  except Exception as e:print("Run reconcile:",str(e)[:500],flush=True)
threading.Thread(target=coordinator,daemon=True).start()
if not a.no_browser: threading.Timer(1,lambda:webbrowser.open(url)).start()
try:uvicorn.run(app,host=a.host,port=a.port,proxy_headers=False,ssl_certfile=a.ssl_certfile,ssl_keyfile=a.ssl_keyfile)
finally:stop.set()
