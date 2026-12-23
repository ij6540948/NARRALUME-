import unittest,tempfile,pathlib,os,json
import reuse_gate as g
class GateTests(unittest.TestCase):
 def test_baseline(self):
  f,s,p,c=g.policy();self.assertEqual((len(f),len(s),len(p),len(c['endpoints'])),(516,61,38,49))
 def test_missing_and_fabricated_claim(self):
  with tempfile.TemporaryDirectory() as t:
   root=pathlib.Path(t);(root/'app.py').write_text('print("hello")')
   g.init(root);r=g.check(root);self.assertGreater(r['error_count'],0)
   f=root/'reuse_audit/features.json';o=g.readj(f)
   for x in o.values():x['status']='implemented'
   g.writej(f,o);r=g.check(root);self.assertGreater(r['error_count'],0)
   self.assertTrue(any('missing primary source' in e['error'] for e in r['errors']))
 def test_path_traversal(self):
  with tempfile.TemporaryDirectory() as t:
   root=pathlib.Path(t);self.assertRaises(ValueError,g.relpath,root,'../escape')
 def test_approval_snapshot_tamper(self):
  with tempfile.TemporaryDirectory() as t:
   base=pathlib.Path(t);root=base/'project';root.mkdir();(root/'x.py').write_text('x=1')
   report={'error_count':0,'tree_sha256':g.tree(root)}
   approval=base/'approval.json';old=os.environ.get('REUSE_GATE_APPROVAL_KEY')
   try:
    os.environ['REUSE_GATE_APPROVAL_KEY']='ab'*32
    g.seal(root,report,approval,'independent synthetic test')
    g.release(root,report,approval)
    (root/'x.py').write_text('x=2')
    self.assertRaises(ValueError,g.release,root,{'error_count':0,'tree_sha256':g.tree(root)},approval)
    doc=g.readj(approval);doc['reviewer']='tampered';g.writej(approval,doc)
    self.assertRaises(ValueError,g.release,root,report,approval)
    self.assertRaises(ValueError,g.seal,root,{'error_count':1},approval,'reviewer')
   finally:
    if old is None:os.environ.pop('REUSE_GATE_APPROVAL_KEY',None)
    else:os.environ['REUSE_GATE_APPROVAL_KEY']=old
if __name__=='__main__':unittest.main()
