"""Independent evidence and order verifier, not an executor of untrusted tests.
Only use with external protected plan pin, logs, key, and CI. No PASS created here."""
import argparse,hashlib,hmac,json,re,sys
from pathlib import Path
from datetime import datetime
from build_plan import build,canonical,digest,ROOT
def require(ok,msg):
 if not ok: raise ValueError(msg)
def hexsha(x):return isinstance(x,str) and re.fullmatch('[0-9a-f]{64}',x) is not None
def gitsha(x):return isinstance(x,str) and re.fullmatch('(?:[0-9a-f]{40}|[0-9a-f]{64})',x) is not None
def load_json(path):
 def pairs(items):
  out={}
  for k,v in items:
   require(k not in out,'duplicate JSON key: '+k);out[k]=v
  return out
 def invalid(x):raise ValueError('invalid JSON number: '+x)
 return json.loads(path.read_text(encoding='utf-8'),object_pairs_hook=pairs,parse_constant=invalid)
def file_ref(root,ref):
 require(isinstance(ref,dict) and hexsha(ref.get('sha256')) and isinstance(ref.get('path'),str),'bad file receipt')
 rel=Path(ref['path']);require(not rel.is_absolute() and '..' not in rel.parts,'unsafe evidence path')
 root=root.resolve();p=(root/rel).resolve()
 require(p.is_relative_to(root) and p.is_file() and p.stat().st_size>0,'missing/empty/unsafe evidence '+str(rel))
 with p.open('rb') as f: sha=hashlib.file_digest(f,'sha256').hexdigest()
 require(sha==ref['sha256'],'evidence changed '+str(rel))
 return p
def sign(payload,key):
 require(isinstance(key,bytes) and len(key)>=32,'invalid independent key');return {'payload':payload,'hmac':hmac.new(key,canonical(payload),hashlib.sha256).hexdigest()}
def entries(records,expected,label):
 require(isinstance(records,list),'invalid '+label)
 by={r['id']:r for r in records}
 require(len(by)==len(records) and set(by)==set(expected),'omission/duplicate '+label)
 return by
def unique_tests(r,root,seen,k):
 for field in ('positive','negative'):
  file_ref(root,r[field])
  h=r[field]['sha256']
  require(h not in seen,'reused test transcript content '+k)
  seen.add(h)
def validate_bundle(bundle,packet,root,commit,seen_tests=None):
 if seen_tests is None:seen_tests=set()
 require(bundle['packet']==packet['id'] and bundle['commit']==commit,'foreign evidence')
 fs={f['id']:f for f in packet['features']};cs={c['id']:c for c in packet['contracts']}
 for k,r in entries(bundle['features'],fs,'features').items():
  require(r['test_id']==fs[k]['test_id'],'wrong feature test '+k)
  require(isinstance(r.get('reason'),str) and bool(r['reason'].strip()),'missing observation '+k)
  unique_tests(r,root,seen_tests,k)
  if r['status']=='NOT_APPLICABLE':
   require(fs[k]['scope']=='conditional','required feature N/A '+k)
   file_ref(root,r['conditional_approval'])
  else:
   require(r['status']=='PASS','unpassed feature '+k)
   for field in ('source_lock','implementation_trace','artifact'):file_ref(root,r[field])
 for k,r in entries(bundle['contracts'],cs,'contracts').items():
  require(r['status']=='PASS','unpassed contract '+k)
  unique_tests(r,root,seen_tests,k)
  for field in ('authorization','schema_trace'):file_ref(root,r[field])
 for field in ('gate_log','review_log'):file_ref(root,bundle[field])
def validate(plan,pin,receipts,key,commit,root,final=False):
 require(hexsha(pin) and digest(plan)==pin,'frozen plan digest mismatch')
 # Compare entire independently reconstructed plan, not just counts.
 require(plan==build(),'plan differs from frozen normative sources')
 require(plan['counts']=={'features':584,'packets':47,'contracts':86},'baseline incomplete')
 require(gitsha(commit) and len(key)>=32,'invalid commit or key')
 require(isinstance(receipts,list),'invalid ledger')
 by={p['id']:p for p in plan['packets']};seen={};seen_tests=set()
 for r in receipts:
  p=r['payload'];require(hexsha(r['hmac']) and hmac.compare_digest(sign(p,key)['hmac'],r['hmac']),'signature invalid')
  i=p['packet'];require(i in by and i not in seen,'duplicate or foreign packet')
  require(p['plan_digest']==pin and p['commit']==commit and p['status']=='PASS','stale or blocked receipt')
  require(p.get('origin')=='independent_verifier' and isinstance(p.get('reviewer'),str) and p['reviewer'].strip(),'invalid reviewer')
  require(datetime.fromisoformat(p['reviewed_at'].replace('Z','+00:00')).tzinfo is not None,'missing review timezone')
  deps=by[i]['depends_on'];prior=p['prerequisites'];require(set(prior)==set(deps),'prerequisite mismatch')
  for d in deps:require(d in seen and prior[d]==seen[d],'dependency unapproved or changed '+d)
  bundle=load_json(file_ref(root,p['bundle']));validate_bundle(bundle,by[i],root,commit,seen_tests)
  seen[i]=digest(r)
 if final:require(set(seen)==set(by),'incomplete combined release')
 return {'status':'RECEIPTS_VERIFIED' if final else 'PARTIAL','verified_packets':len(seen),'ready':[i for i,p in by.items() if i not in seen and set(p['depends_on'])<=set(seen)],'scope':'signature/evidence verification only; independent verifier attests underlying real tests; ready means ready for formal receipt review only, not development permission'}
def main():
 a=argparse.ArgumentParser();a.add_argument('--plan-digest',required=True);a.add_argument('--commit',required=True);a.add_argument('--evidence-root',type=Path,required=True);a.add_argument('--receipts',type=Path,required=True);a.add_argument('--key-file',type=Path,required=True);a.add_argument('--final',action='store_true');v=a.parse_args()
 try:print(json.dumps(validate(load_json(ROOT/'review/combined_plan.json'),v.plan_digest,load_json(v.receipts),v.key_file.read_bytes(),v.commit,v.evidence_root,v.final),ensure_ascii=False))
 except (ValueError,KeyError,TypeError,OSError,AssertionError) as e:print('BLOCKED:',e,file=sys.stderr);return 3
 return 0
if __name__=='__main__':sys.exit(main())
