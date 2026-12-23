"""Only for reproducing known gaps in the V4.0 reference project. Not a release gate or production test."""
import os, sys, sqlite3, tempfile, time
from pathlib import Path
from unittest.mock import patch, MagicMock
root=Path(sys.argv[1]).resolve()
sys.path.insert(0,str(root))
with tempfile.TemporaryDirectory() as td:
    os.environ['FILMFORGE_DATA']=td
    from services.controller import app,TOKEN,DB
    from fastapi.testclient import TestClient
    c=TestClient(app,client=('127.0.0.1',60000),base_url='http://127.0.0.1',headers={'Authorization':'Bearer '+TOKEN})
    def submit(k, **extra):
        r=c.post('/api/v1/jobs',json={'idempotency_key':k,'capability':'video.generate','params':{},**extra}); r.raise_for_status(); return r.json()
    def lease(w): return c.post('/api/v1/workers/'+w+'/lease',json={'capabilities':['video.generate']}).json()
    def update(q,args):
        with sqlite3.connect(DB) as s:s.execute(q,args)
    a=submit('old'); b=submit('new',priority=100)
    update("UPDATE jobs SET created=? WHERE id=?",(time.time()-30*86400,a['id']))
    first=lease('a')
    assert first['id']==a['id']
    print('REPRODUCED old 30-day job selected before new priority job (reference FIFO; age alone not failure).')
    update("UPDATE jobs SET expires=? WHERE id=?",(time.time()-60,a['id']))
    beat=c.post('/api/v1/workers/a/heartbeat',json={'job_id':a['id'],'fence':first['fence'],'capabilities':['video.generate']}).json()['job']
    assert beat['state']=='running' and beat['expires']>time.time()
    assert lease('a') is None
    print('REPRODUCED late heartbeat revives expired lease before reap; same worker cannot claim next.')
    assert lease('b')['id']==b['id']
    print('PASS other capable worker can still claim new task; not global deadlock.')
    update("UPDATE jobs SET expires=0,attempts=3 WHERE id=?",(a['id'],))
    assert c.get('/api/v1/jobs/'+a['id']).json()['state']=='permanent_failed'
    print('PASS expired lease with three attempts terminates (not unbounded retries).')
    # In-process simulation of time expiry, no actual engine and no GPU.
    from services import worker
    import json
    graph=Path(td)/'graph.json'; graph.write_text(json.dumps({'1':{'class_type':'Fixture','inputs':{'text':''}}}))
    client=MagicMock(); client.__enter__.return_value=client
    client.get.return_value.json.return_value={'Fixture':{}}
    client.post.return_value.json.return_value={'prompt_id':'fixture'}
    cfg={'comfy_url':'http://127.0.0.1:8188','templates':{'video.generate':{'graph':str(graph),'bindings':{'prompt':{'node':1,'input':'text'}}}}}
    with patch.object(worker.httpx,'Client',return_value=client),patch.object(worker.time,'monotonic',side_effect=[0,7201]):
        try:worker.comfy(cfg,'video.generate',{'prompt':'fixture'},Path(td),lambda:False)
        except TimeoutError:pass
        else:raise AssertionError('timeout path not reached')
    assert [x.args[0] for x in client.post.call_args_list]==['http://127.0.0.1:8188/prompt']
    print('REPRODUCED simulated deadline path raises TimeoutError without queue delete or interrupt; real GPU state NOT tested.')
