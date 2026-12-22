import unittest,copy,secrets
from stage_guard import *
class Test(unittest.TestCase):
    def setUp(self):
        self.k=secrets.token_bytes(32);self.ps=[{'id':'X00','depends_on':[],'features':['a']},{'id':'X01','depends_on':['X00'],'features':['b']}]
    def rec(self,id,features,deps,commit='c'):
        return sign(dict(packet=id,features=features,prerequisite_receipts=deps,baseline_digest='b',candidate_commit=commit,status='PASS',origin='independent_verifier',evidence_digest='a'*64,reviewer='operator-fixture',reviewed_at='2026-12-19T00:00:00Z'),self.k)
    def test_happy(self):
        a=self.rec('X00',['a'],{});b=self.rec('X01',['b'],{'X00':digest(a)})
        self.assertEqual(validate_receipts(self.ps,[a],self.k,'b','c'),['X01'])
        self.assertEqual(validate_receipts(self.ps,[a,b],self.k,'b','c',final=True),[])
    def test_jump(self):
        b=self.rec('X01',['b'],{'X00':'fake'})
        with self.assertRaises(ValueError):validate_receipts(self.ps,[b],self.k,'b','c')
    def test_tamper(self):
        a=self.rec('X00',['a'],{});a['payload']['candidate_commit']='x'
        with self.assertRaises(ValueError):validate_receipts(self.ps,[a],self.k,'b','x')
    def test_forged(self):
        a=self.rec('X00',['a'],{})
        with self.assertRaises(ValueError):validate_receipts(self.ps,[a],secrets.token_bytes(32),'b','c')
    def test_stale(self):
        a=self.rec('X00',['a'],{})
        with self.assertRaises(ValueError):validate_receipts(self.ps,[a],self.k,'b','new')
    def test_incomplete(self):
        a=self.rec('X00',['a'],{})
        with self.assertRaises(ValueError):validate_receipts(self.ps,[a],self.k,'b','c',final=True)
    def test_feature_omission(self):
        a=self.rec('X00',[],{})
        with self.assertRaises(ValueError):validate_receipts(self.ps,[a],self.k,'b','c')
if __name__=='__main__': unittest.main(verbosity=2)
