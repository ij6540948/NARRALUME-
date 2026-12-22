import unittest,tempfile,secrets,copy,json,sys
from pathlib import Path
from datetime import datetime,timezone
from build_plan import build,digest,ROOT
from build_trace import build_trace
from release_guard import *
from route_guard import admit,POLICY
from fnmatch import fnmatchcase
sys.path.insert(0,str(ROOT/'proof'))
from stage_guard import validate_receipts
class TestReview(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.tmp=tempfile.TemporaryDirectory();cls.root=Path(cls.tmp.name);cls.plan=build();cls.pin=digest(cls.plan);cls.key=secrets.token_bytes(32);cls.commit='c'*40
  def file(name,content):
   p=cls.root/name;p.write_text(content,encoding='utf-8');return {'path':name,'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}
  cls.file=staticmethod(file)
  # All evidence below labelled protocol fixture; never actual software pass.
  pos=file('positive.txt','PROTOCOL FIXTURE positive');neg=file('negative.txt','PROTOCOL FIXTURE negative')
  cls.receipts=[];seen={}
  for p in cls.plan['packets']:
   fs=[dict(id=f['id'],test_id=f['test_id'],status='PASS',reason='PROTOCOL FIXTURE only',positive=file(f['id']+'-p.txt','PROTOCOL FIXTURE positive '+f['id']),negative=file(f['id']+'-n.txt','PROTOCOL FIXTURE negative '+f['id']),source_lock=pos,implementation_trace=pos,artifact=pos) for f in p['features']]
   cs=[dict(id=c['id'],status='PASS',positive=file(hashlib.sha256(c['id'].encode()).hexdigest()+'-p.txt','PROTOCOL FIXTURE positive '+c['id']),negative=file(hashlib.sha256(c['id'].encode()).hexdigest()+'-n.txt','PROTOCOL FIXTURE negative '+c['id']),authorization=neg,schema_trace=pos) for c in p['contracts']]
   bundle=dict(packet=p['id'],commit=cls.commit,features=fs,contracts=cs,gate_log=pos,review_log=pos)
   r=sign(dict(packet=p['id'],commit=cls.commit,plan_digest=cls.pin,status='PASS',origin='independent_verifier',reviewer='PROTOCOL FIXTURE',reviewed_at='2026-12-19T00:00:00Z',prerequisites={d:seen[d] for d in p['depends_on']},bundle=file(p['id']+'.json',json.dumps(bundle))),cls.key)
   cls.receipts.append(r);seen[p['id']]=digest(r)
 @classmethod
 def tearDownClass(cls):cls.tmp.cleanup()
 def val(self,receipts=None,plan=None,pin=None,commit=None,final=True):
  return validate(self.plan if plan is None else plan,self.pin if pin is None else pin,self.receipts if receipts is None else receipts,self.key,self.commit if commit is None else commit,self.root,final)
 def test_full_fixture(self):
  self.assertEqual(self.val()['verified_packets'],47)
 def test_empty_legacy_plan(self):
  with self.assertRaises(ValueError):validate_receipts([],[],self.key,'b','c',final=True)
 def test_empty_reduced_plan(self):
  p=copy.deepcopy(self.plan);p['packets']=[]
  with self.assertRaises(ValueError):self.val([],p,digest(p))
 def test_incomplete(self):
  with self.assertRaises(ValueError):self.val(self.receipts[:-1])
 def test_cross_track_jump(self):
  i=next(i for i,r in enumerate(self.receipts) if r['payload']['packet']=='X01')
  rs=self.receipts[:i];rs=[r for r in rs if r['payload']['packet']!='P09']
  with self.assertRaises(ValueError):self.val(rs+[self.receipts[i]],final=False)
 def test_stale_commit(self):
  with self.assertRaises(ValueError):self.val(commit='d'*40)
 def test_forged_signature(self):
  rs=copy.deepcopy(self.receipts);rs[0]['payload']['reviewer']='different'
  with self.assertRaises(ValueError):self.val(rs)
 def test_evidence_modified(self):
  p=self.root/'P00.json';old=p.read_bytes();p.write_text('{}')
  try:
   with self.assertRaises(ValueError):self.val()
  finally:p.write_bytes(old)
 def test_feature_missing(self):
  p=next(x for x in self.plan['packets'] if x['features']);b=load_json(self.root/(p['id']+'.json'));b['features'].pop()
  with self.assertRaises(ValueError):validate_bundle(b,p,self.root,self.commit)
 def test_contract_missing(self):
  p=next(x for x in self.plan['packets'] if x['contracts']);b=load_json(self.root/(p['id']+'.json'));b['contracts'].pop()
  with self.assertRaises(ValueError):validate_bundle(b,p,self.root,self.commit)
 def test_required_na(self):
  p=next(x for x in self.plan['packets'] if any(f['scope']=='required' for f in x['features']));b=load_json(self.root/(p['id']+'.json'))
  f=next(f for f in b['features'] if any(x['id']==f['id'] and x['scope']=='required' for x in p['features']));f['status']='NOT_APPLICABLE';f['conditional_approval']=f['positive']
  with self.assertRaises(ValueError):validate_bundle(b,p,self.root,self.commit)
 def test_conditional_na(self):
  p=next(x for x in self.plan['packets'] if x['id']=='O01');b=load_json(self.root/'O01.json');f=b['features'][0];f['status']='NOT_APPLICABLE';f['conditional_approval']=f['positive'];validate_bundle(b,p,self.root,self.commit)
 def test_equal_evidence(self):
  p=next(x for x in self.plan['packets'] if x['features']);b=load_json(self.root/(p['id']+'.json'));f=b['features'][0];f['negative']=f['positive']
  with self.assertRaises(ValueError):validate_bundle(b,p,self.root,self.commit)
 def test_duplicate_across_features(self):
  p=next(x for x in self.plan['packets'] if len(x['features'])>1);b=load_json(self.root/(p['id']+'.json'));b['features'][1]['positive']=b['features'][0]['positive']
  with self.assertRaises(ValueError):validate_bundle(b,p,self.root,self.commit)
 def test_traces(self):
  traces=build_trace();self.assertEqual(traces,load_json(ROOT/'review/overlay_trace.json'))
  self.assertEqual(len(traces),68);contracts={c['id'] for p in self.plan['packets'] for c in p['contracts']}
  self.assertTrue(all(set(r['contract_ids'])<=contracts and (r['contract_ids'] or r['non_api_evidence']) for r in traces))
 def test_duplicate_json(self):
  p=self.root/'duplicate.json';p.write_text('{"a":1,"a":2}')
  with self.assertRaises(ValueError):load_json(p)
 def test_path_escape(self):
  with self.assertRaises(ValueError):file_ref(self.root,{'path':'../x','sha256':'a'*64})
class TestRoute(unittest.TestCase):
 def setUp(self):
  self.job={'id':'j','kind':'video.generate','workflow_sha':'a'*64,'model_sha':'b'*64}
  self.worker={'uuid':'gpu-1','pool':'video','healthy':True}
  self.now=datetime(2026,12,19,tzinfo=timezone.utc)
 def run_admit(self,approval=None,leases=(),qual=True):
  j,w=self.job,self.worker;q={w['uuid']:{(w['pool'],j['kind'],j['workflow_sha'],j['model_sha'])}} if qual else {}
  return admit(j,w,q,leases,approval,self.now)
 def test_video(self):self.assertEqual(self.run_admit()['pool'],'video')
 def test_agent_denied(self):
  self.job['kind']='agent.script'
  with self.assertRaises(ValueError):self.run_admit()
 def test_unknown_denied(self):
  self.job['kind']='unknown.some'
  with self.assertRaises(ValueError):self.run_admit()
 def test_unqualified(self):
  with self.assertRaises(ValueError):self.run_admit(qual=False)
 def test_busy(self):
  with self.assertRaises(ValueError):self.run_admit(leases={'gpu-1'})
 def test_exception(self):
  j=self.job;j['kind']='video.required_keyframe'
  with self.assertRaises(ValueError):self.run_admit()
  a={'approved':True,'job_id':'j','kind':j['kind'],'uuid':'gpu-1','model_sha':j['model_sha'],'workflow_sha':j['workflow_sha'],'expires_at':'2026-12-20T00:00:00Z','paired_benchmark_pass':True}
  self.run_admit(a);a['expires_at']='2026-12-18T00:00:00Z'
  with self.assertRaises(ValueError):self.run_admit(a)
 def test_catalog_consistency(self):
  pools={x['id']:x for x in POLICY['device_pools']}
  for kind,roles in POLICY['concrete_task_routes'].items():
   for role in roles:
    with self.subTest(kind=kind,role=role):
     p=pools[role];self.assertTrue(any(fnmatchcase(kind,x) for x in p['allow']));self.assertFalse(any(fnmatchcase(kind,x) for x in p.get('deny',[])))
 def test_scene_cpu(self):
  self.worker['pool']='cpu';self.job['kind']='scene.detect';self.run_admit()
 def test_fabricated_audio_task(self):
  self.worker['pool']='aux_cuda';self.job['kind']='audio.fake'
  with self.assertRaises(ValueError):self.run_admit()
 def test_aux_no_video(self):
  self.worker['pool']='aux_cuda'
  with self.assertRaises(ValueError):self.run_admit()
if __name__=='__main__':unittest.main(verbosity=2)
