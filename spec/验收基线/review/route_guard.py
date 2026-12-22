"""Reference scheduling admission policy. Physical enforcement requires trusted workers.
The qualification map is independent-admin state, never supplied by requesting agent."""
from datetime import datetime, timezone
from fnmatch import fnmatchcase
from pathlib import Path
import json
POLICY=json.loads((Path(__file__).resolve().parents[1]/'spec/route_policy.json').read_text(encoding='utf-8'))
VIDEO={'video.generate','video.extend','video.retake'}
HEAVY_VISUAL={'image.generate','image.keyframe','enhance.video'}
EXCEPTIONS={'video.condition','video.required_keyframe','video.required_enhance'}
def check(ok,msg):
 if not ok: raise ValueError(msg)
def admit(job,worker,qualified,active_leases,approval=None,now=None):
 now=now or datetime.now(timezone.utc)
 kind=job['kind'];gpu=worker['uuid'];pool=worker['pool']
 check(pool in {p['id'] for p in POLICY['device_pools']},'unknown pool')
 p=next(p for p in POLICY['device_pools'] if p['id']==pool)
 check(worker['healthy'] is True and worker['uuid'] in qualified,'offline/unregistered')
 check(isinstance(kind,str) and '*' not in kind and '/' not in kind,'concrete task kind required')
 check(pool in POLICY['concrete_task_routes'].get(kind,[]),'task not registered for pool')
 # qualification explicitly pins device, role, concrete work type, workflow and model identity
 capability=(pool,kind,job['workflow_sha'],job['model_sha'])
 check(capability in qualified[gpu],'unqualified capability/model/workflow')
 check(gpu not in active_leases,'resource already leased')
 check(not any(fnmatchcase(kind,pattern) for pattern in p.get('deny',[])),'pool deny')
 check(any(fnmatchcase(kind,pattern) for pattern in p['allow']),'default deny')
 if pool=='video':
  check(kind in VIDEO|HEAVY_VISUAL|EXCEPTIONS,'nonvideo main GPU forbidden')
  if kind in EXCEPTIONS:
   check(isinstance(approval,dict) and approval.get('approved') is True,'exception not approved')
   check(all(approval.get(k)==v for k,v in {'job_id':job['id'],'kind':kind,'uuid':gpu,'model_sha':job['model_sha'],'workflow_sha':job['workflow_sha']}.items()),'exception scope mismatch')
   until=datetime.fromisoformat(approval['expires_at'].replace('Z','+00:00'))
   check(until.tzinfo is not None and now<until and approval.get('paired_benchmark_pass') is True,'exception expired or unqualified')
 elif kind in VIDEO:raise ValueError('video generation must use main pool')
 return {'job_id':job['id'],'device_uuid':gpu,'pool':pool,'kind':kind,'workflow_sha':job['workflow_sha'],'model_sha':job['model_sha'],'scope':'admission reference only'}
