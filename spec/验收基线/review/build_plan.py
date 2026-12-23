"""Build a combined, deterministic plan; original scopes and IDs never change."""
import json,hashlib,re
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
def load(p):return json.loads((ROOT/p).read_text(encoding='utf-8'))
def canonical(x):return json.dumps(x,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
def digest(x):return hashlib.sha256(canonical(x)).hexdigest()
def contract_id(c):return c['method'].upper()+' '+re.sub(r'\{[^}]+\}','{}',c['path'])
def build():
 f=load('baseline_snapshot/features.json')+load('spec/overlay_features.json')
 p=load('baseline_snapshot/work_packages.json')+load('spec/overlay_work_packages.json')
 c=load('baseline_snapshot/contracts.json')['endpoints']+load('spec/overlay_contracts.json')['endpoints']+load('specialist/lifecycle_contracts.json')['contracts']
 assert len(f)==584 and len(p)==47 and len(c)==86
 assert len({x['id'] for x in f})==584 and len({x['id'] for x in p})==47 and len({contract_id(x) for x in c})==86
 by={x['id']:x for x in f}; packets={x['id']:x for x in p}
 # Associations are not prerequisites. Explicit cross-track gates chosen at safe integration points.
 # Apply architecture constraints from first phase; acceptance gates follow actual prerequisites.
 cross={'X00':['P00','P01','P02','P04'],'P05':['X00'],
        'X01':['P06','P07','P09'],'P12':['X01'],
        'X02':['P26','P29'],'P27':['X02'],
        'X03':['P03','P11','P27'],'X04':['P20','P22','P23','P24'],
        'X05':['P19','P28'],'P30':['X05'],
        'X06':['P25','P30','P31'],'X07':['P33'],
        'P34':['X07'],'X08':['P35','O01'],'P36':['X08']}
 result=[]
 for x in p:
  id=x['id']
  deps=sorted(set(x['depends_on']+cross.get(id,[])))
  fs=[{'id':k,'scope':by[k]['scope'],'acceptance':by[k]['acceptance'],'test_id':by[k]['test_id']} for k in x['features']]
  assert all(by[a['id']]['packet']==id for a in fs)
  result.append({'id':id,'name':x['name'],'depends_on':deps,'features':fs,'contracts':[{'id':contract_id(t),'contract':t} for t in c if t['owner']==id]})
 assert sorted(a['id'] for x in result for a in x['features'])==sorted(by)
 assert sorted(t['id'] for x in result for t in x['contracts'])==sorted(contract_id(t) for t in c)
 pending={x['id']:x for x in result};done=[];seen=set()
 while pending:
  ready=sorted(k for k,v in pending.items() if set(v['depends_on'])<=seen)
  if not ready:raise ValueError('cycle or unknown dependency '+str(pending.keys()))
  for k in ready:done.append(pending.pop(k));seen.add(k)
 assert done[-1]['id']=='P36'
 # Freeze all retained normative inputs, not just IDs and graph.
 paths=['baseline_snapshot/features.json','baseline_snapshot/work_packages.json','baseline_snapshot/contracts.json','baseline_snapshot/sources.json','baseline_snapshot/model_matrix.json','spec/overlay_features.json','spec/overlay_work_packages.json','spec/overlay_contracts.json','spec/source_register.json','spec/route_policy.json','specialist/lifecycle_contracts.json','specialist/domain.schema.json','specialist/68项源码及验收追踪.csv','specialist/platform_matrix.csv','specialist/专项施工和验收.md','specialist/防虚报施工门禁.md','review/施工约束与验收协议.md','review/overlay_trace.json','baseline_snapshot/ARCHITECTURE.md','baseline_snapshot/ENGINE_RUNBOOK.md','baseline_snapshot/QUALITY_RELEASE.md','baseline_snapshot/visual_handoff.md','baseline_snapshot/design-tokens.json','review/上游与订阅复核.md','review/商业前端与三模式验收.md','review/route_guard.py','review/release_guard.py','tools/verify_overlay.py','tools/verify_combined.ps1']
 paths=sorted(set(paths)|{p.relative_to(ROOT).as_posix() for d in ('baseline_snapshot','spec','specialist','reuse_gate/policy') for p in (ROOT/d).rglob('*') if p.is_file() and '__pycache__' not in p.parts}|{'AGENTS.md','START_HERE.md','发给施工AI的话术.txt','整体审计与调整方案.md','review/build_trace.py','review/build_plan.py','proof/verify_stage_cli.py','proof/stage_guard.py','proof/local_core.py','reuse_gate/reuse_gate.py','reuse_gate/verify_release.ps1'})
 paths=sorted(set(paths)|{'施工总指令.md','reading_index.json','tools/entry.py','history/source_inventory.json'}|{p.relative_to(ROOT).as_posix() for p in (ROOT/'visual').rglob('*') if p.is_file()}|{p.relative_to(ROOT).as_posix() for p in (ROOT/'original_baseline/tools').glob('*') if p.is_file()})
 return {'version':'4.0','counts':{'features':584,'packets':47,'contracts':86},'normative_inputs':{k:hashlib.sha256((ROOT/k).read_bytes()).hexdigest() for k in paths},'packets':done}
if __name__=='__main__':
 p=build(); (ROOT/'review/combined_plan.json').write_text(json.dumps(p,ensure_ascii=False,indent=2)+'\n',encoding='utf-8'); print(digest(p))
