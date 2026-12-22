"""Static planner and structural evidence validator. Does not prove runtime or human quality."""
from pathlib import Path
import argparse,json,csv,hashlib,sys,math
ROOT=Path(__file__).resolve().parents[1]
def load(p): return json.loads(p.read_text(encoding='utf-8'))
def table(p):
 with p.open(encoding='utf-8-sig') as f: return list(csv.DictReader(f))
def ensure(cond,msg):
 if not cond: raise ValueError(msg)
def unique(xs,label):
 ensure(len(xs)==len(set(xs)),f'duplicate {label}')
 return set(xs)
def SHA(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def static():
 b=ROOT/'baseline_snapshot'; s=ROOT/'spec'
 orig, op, oc=load(b/'features.json'),load(b/'work_packages.json'),load(b/'contracts.json')['endpoints']
 fs,ps,cs=load(s/'overlay_features.json'),load(s/'overlay_work_packages.json'),load(s/'overlay_contracts.json')['endpoints']
 ids=unique([x['id'] for x in fs],'features'); pids=unique([x['id'] for x in ps],'packets')
 old=unique([x['id'] for x in orig],'original features')
 ensure(len(old)==516 and len(op)==38 and len(oc)==49,'original count changed')
 ensure(sum(x['scope']=='required' for x in orig)==504,'original scope changed')
 ensure(len(ids)==68 and len(pids)==9 and len(cs)==25,'overlay count changed')
 ensure(not old&ids,'overlay overwrites baseline')
 orig_sources=unique([x['id'] for x in load(b/'sources.json')],'original sources')
 ensure(all(set(x['primary_sources'])<=orig_sources for x in orig),'original source mapping invalid')
 ensure(unique([x for p in ps for x in p['features']],'packet membership')==ids,'missing feature assignment')
 seen=set()
 for p in ps:
  ensure(set(p['depends_on'])<=seen,'dependency cycle/forward dependency '+p['id'])
  ensure(set(p['original_packets'])<={x['id'] for x in op},'invalid baseline link')
  ensure(all(x.startswith(p['id']+'-') for x in p['features']),'owner mismatch')
  seen.add(p['id'])
 for f in fs:
  ensure(f['packet'] in pids and f['test_id'] and f['acceptance'] and f['status']=='pending','invalid feature')
 unique([x['test_id'] for x in fs],'test')
 unique([(x['method'],x['path']) for x in cs],'contracts')
 ensure(all(x['owner'] in pids and x['errors'] and x['output'] and x['path'].startswith('/v3/') for x in cs),'invalid new contract')
 mapping=table(s/'original_516_adjustment.csv')
 ensure(unique([x['id'] for x in mapping],'mapping')==old,'incomplete original mapping')
 by={x['id']:x for x in orig}
 for r in mapping:
  f=by[r['id']]
  ensure(r['original_acceptance']==f['acceptance'] and r['original_packet']==f['packet'] and r['scope']==f['scope'] and r['original_test']==f['test_id'],'weakened original '+r['id'])
  ensure(set(r['overlay_packets'].split(';'))<=pids,'bad mapping '+r['id'])
  ensure(not r['explicit_overlay_feature'] or r['explicit_overlay_feature'] in ids,'bad override')
 ensure(unique([x['id'] for x in table(s/'original_38_packet_adjustment.csv')],'packet map')=={x['id'] for x in op},'packet map incomplete')
 ensure(unique([(x['method'],x['path']) for x in table(s/'original_49_contract_adjustment.csv')],'contract map')=={(x['method'],x['path']) for x in oc},'contract map incomplete')
 route=load(s/'route_policy.json')
 pools={x['id']:x for x in route['device_pools']}
 ensure('agent.*' in pools['video']['deny'] and 'asr.*' in pools['video']['deny'] and 'render.final' in pools['video']['deny'],'resource isolation missing')
 ensure(all(x[1]!='video' or x[0] in ('video.generate/extend/retake','image/keyframe') for x in route['task_routes']),'non-visual default main route')
 ensure(all(set(x['packets'])<=pids for x in load(s/'source_register.json')),'unmapped source')
 return {'static':'PASS','original_features':len(old),'original_packets':len(op),'original_contracts':len(oc),'overlay_features':len(ids),'overlay_packets':len(pids),'overlay_contracts':len(cs),'note':'Planning consistency only; no implementation/hardware attested.'}
def valid_number(x,low=0,high=math.inf):
 return type(x) in (int,float) and math.isfinite(x) and low<=x<=high
def validate_benchmark_pair(p):
 for key in ('baseline_accepted_seconds_per_hour','concurrent_accepted_seconds_per_hour','baseline_p95_generation_s','concurrent_p95_generation_s'):
  ensure(valid_number(p[key]) and p[key]>0,'invalid positive metric '+key)
 for key in ('baseline_first_pass_rate','concurrent_first_pass_rate'):
  ensure(valid_number(p[key],0,1),'invalid rate '+key)
 for key in ('aux_evictions','aux_leases_on_main_gpu'):
  ensure(type(p[key]) is int and p[key]==0,'resource isolation failed '+key)
def validate_evidence(path,project,expected_commit=None):
 e=load(path); features=load(ROOT/'spec/overlay_features.json'); ids={x['id'] for x in features}
 root=project.resolve()
 def actual(entry):
  ensure(isinstance(entry,dict) and set(('path','sha256'))<=entry.keys(),'file receipt missing')
  p=(root/entry['path']).resolve()
  ensure(p.is_relative_to(root) and p.is_file() and p.stat().st_size>0,'missing/unsafe evidence '+str(p))
  ensure(SHA(p)==entry['sha256'],'hash mismatch '+str(p))
  return p
 ensure(e.get('schema_version')=='3.0','schema missing')
 ensure(e.get('status')=='PASS','record not PASS')
 ensure(e.get('commit') and e.get('environment') and e.get('reviewer') and e.get('reviewed_at'),'metadata missing')
 if expected_commit is not None:ensure(e['commit']==expected_commit,'evidence candidate mismatch')
 by={x['id']:x for x in e.get('features',[])}
 ensure(len(by)==len(e.get('features',[])) and set(by)==ids,'every overlay feature must have one record')
 for f in features:
  r=by[f['id']]
  ensure(r.get('status')=='PASS' and r.get('test_id')==f['test_id'],'unpassed feature '+f['id'])
  ensure(r.get('command') and type(r.get('exit_code')) is int and r.get('exit_code')==0 and r.get('negative_command') and type(r.get('negative_exit_code')) is int and r.get('negative_exit_code')==0,'test execution receipts missing '+f['id'])
  ensure(r.get('observed_result') and r.get('implementation_paths'),'missing implementation/observation '+f['id'])
  for code in r['implementation_paths']:
   p=(root/code).resolve();ensure(p.is_relative_to(root) and p.is_file(),'implementation path missing '+f['id'])
  evidence_fields=['source_lock','test_log','artifact_or_observed_trace','negative_test_log']
  files=[actual(r.get(k)) for k in evidence_fields]
  ensure(files[1]!=files[3] or r.get('combined_log_sections'),'negative test log needs separate evidence or named sections')
 ensure(e.get('hardware_unverified')==[] and e.get('required_provider_unverified')==[],'real environment still blocked')
 bench=e.get('benchmark',{})
 actual(bench['raw_report']); actual(bench['quality_report']); actual(bench['long_run_log'])
 pairs=bench.get('paired_runs',[])
 ensure(len(pairs)>=3,'need >=3 paired runs')
 pair_traces=set(); pair_hashes=set()
 for p in pairs:
  validate_benchmark_pair(p)
  a,c=p['baseline_accepted_seconds_per_hour'],p['concurrent_accepted_seconds_per_hour']
  ensure(a>0 and c>=.95*a,'accepted seconds/hour below guardrail')
  ensure(p['baseline_p95_generation_s']>0 and p['concurrent_p95_generation_s']<=1.1*p['baseline_p95_generation_s'],'P95 exceeds guardrail')
  ensure(p['baseline_first_pass_rate']<=1 and p['concurrent_first_pass_rate']<=1 and p['concurrent_first_pass_rate']>=max(0,p['baseline_first_pass_rate']-.03),'first-pass guardrail')
  ensure(p['aux_evictions']==0 and p['aux_leases_on_main_gpu']==0,'resource isolation failed')
  bt,ct=actual(p['baseline_trace']),actual(p['concurrent_trace'])
  ensure(bt!=ct and bt not in pair_traces and ct not in pair_traces,'duplicate run traces')
  pair_traces.update((bt,ct))
  bh,ch=SHA(bt),SHA(ct)
  ensure(bh!=ch and bh not in pair_hashes and ch not in pair_hashes,'duplicate run trace content')
  pair_hashes.update((bh,ch))
 ensure(bench.get('no_repeatable_regression') is True and bench.get('quality_noninferior') is True and bench.get('end_to_end_noninferior') is True,'review conclusion blocked')
 ensure(valid_number(bench.get('steady_state_hours',0),8),'long run not complete')
 ensure(e.get('human_or_operator_review') is True,'actual operator review not attested')
 # Original and reuse gate outputs are cross-linked; verify_combined invokes actual gate commands separately.
 actual(e['original_gate_log']);actual(e['reuse_gate_log'])
 return {'evidence_structure':'PASS','feature_records':len(by),'note':'Hashes and declared metrics checked; still requires actual combined gates and reviewer verification of underlying evidence.'}
def main():
 ap=argparse.ArgumentParser();ap.add_argument('--evidence',type=Path);ap.add_argument('--project',type=Path);ap.add_argument('--expected-commit')
 a=ap.parse_args();out=static()
 if a.evidence:
  ensure(a.project and a.project.is_dir(),'--project needed')
  out.update(validate_evidence(a.evidence,a.project,a.expected_commit))
 print(json.dumps(out,ensure_ascii=False,indent=2))
if __name__=='__main__':
 try: main()
 except (ValueError,KeyError,TypeError,OSError,ZeroDivisionError) as ex:
  print(json.dumps({'status':'BLOCKED','reason':str(ex)},ensure_ascii=False),file=sys.stderr);sys.exit(3)
