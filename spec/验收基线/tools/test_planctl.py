#!/usr/bin/env python3
"""Synthetic control-plane tests only. No AI platform, Windows, model or GPU validation."""
import json,pathlib,subprocess,sys,tempfile,unittest,hashlib
R=pathlib.Path(__file__).resolve().parents[1]
def run(path, *args):
    p=subprocess.run([sys.executable,str(R/'tools/planctl.py'),'--state',str(path),*args],capture_output=True,text=True)
    return p.returncode, p.stdout, p.stderr
class ControlTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='filmforge-plan-selftest-');self.root=pathlib.Path(self.tmp.name)
        self.state=self.root/'state.json'
    def tearDown(self): self.tmp.cleanup()
    def test_static_and_initial(self):
        code,out,_=run(self.state,'validate');self.assertEqual(code,0);self.assertEqual(json.loads(out)['features'],516)
        code,out,_=run(self.state,'next');self.assertEqual(json.loads(out)['next']['id'],'P00')
        code,out,_=run(self.state,'verify-release');self.assertEqual(code,3);self.assertEqual(json.loads(out)['release'],'BLOCKED')
    def test_block_and_reopen(self):
        self.assertEqual(run(self.state,'record','P00','--result','blocked','--reason','synthetic network failure')[0],0)
        self.assertEqual(run(self.state,'next')[0],2)
        self.assertEqual(run(self.state,'record','P01','--result','pass')[0],1)
        code,out,_=run(self.state,'reopen','P00','--reason','synthetic recovered')
        self.assertEqual(code,0);self.assertIn('P36',json.loads(out)['reopened'])
        self.assertEqual(json.loads(run(self.state,'next')[1])['next']['id'],'P00')
    def test_required_cannot_na(self):
        self.assertEqual(run(self.state,'record','P00','--result','not_applicable','--reason','x')[0],1)
        self.assertEqual(run(self.state,'record','P00','--result','pass')[0],1)
    def make_p00(self):
        project=self.root/'synthetic_project';project.mkdir()
        for name,content in [('gate.log','SYNTHETIC TEST LOG ONLY'),('test.log','Synthetic control fixture, NOT a platform test'),('foundation.py','# Synthetic test fixture only'),('lock.json',json.dumps({'sources':[{'source_id':'CORE','version':'fixture-1','sha256':hashlib.sha256(b'fixture').hexdigest()}]}))]:
            (project/name).write_text(content,encoding='utf-8')
        d={'packet_id':'P00','gate_result':'pass','project_root':str(project),'code_paths':['foundation.py'],'gate_log':'gate.log','source_lock':'lock.json','commands':[{'command':'synthetic test invocation','exit_code':0,'log':'test.log'}],'features':[]}
        e=project/'evidence.json';e.write_text(json.dumps(d),encoding='utf-8')
        return project,e
    def test_pass_structure_stale_and_independent_ready(self):
        project,e=self.make_p00()
        code,out,err=run(self.state,'record','P00','--result','pass','--evidence',str(e));self.assertEqual(code,0,err)
        self.assertEqual(run(self.state,'record','P00','--result','pass','--evidence',str(e))[0],1)
        self.assertEqual(json.loads(run(self.state,'next')[1])['next']['id'],'P01')
        self.assertEqual(run(self.state,'record','P01','--result','blocked','--reason','synthetic device absent')[0],0)
        self.assertEqual(json.loads(run(self.state,'next')[1])['next']['id'],'P02')
        (project/'test.log').write_text('modified synthetic log',encoding='utf-8')
        code,out,_=run(self.state,'verify-release')
        self.assertEqual(code,3);self.assertIn('P00: evidence changed/missing',out)
    def test_reject_bad_path_and_floating_source(self):
        project,e=self.make_p00()
        d=json.loads(e.read_text());d['gate_log']='../outside.log';(self.root/'outside.log').write_text('not allowed')
        e.write_text(json.dumps(d));self.assertEqual(run(self.state,'record','P00','--result','pass','--evidence',str(e))[0],1)
        d['gate_log']='gate.log'; e.write_text(json.dumps(d));(project/'lock.json').write_text(json.dumps({'sources':[{'source_id':'CORE','version':'HEAD','sha256':'0'*64}]}))
        self.assertEqual(run(self.state,'record','P00','--result','pass','--evidence',str(e))[0],1)
    def test_source_plan_no_network(self):
        p=subprocess.run([sys.executable,str(R/'tools/source_lock.py'),'plan','P16'],capture_output=True,text=True)
        self.assertEqual(p.returncode,0); self.assertIn('CF',{x['id'] for x in json.loads(p.stdout)})
if __name__=='__main__':unittest.main(verbosity=2)
