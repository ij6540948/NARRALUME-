import unittest,tempfile,json
from pathlib import Path
from verify_overlay import static,validate_evidence,ensure,validate_benchmark_pair
class Tests(unittest.TestCase):
 def test_static(self):
  self.assertEqual(static()['overlay_features'],68)
 def test_empty_false_pass(self):
  with tempfile.TemporaryDirectory() as tmp:
   path=Path(tmp)/'fake.json';path.write_text('{"status":"PASS"}')
   with self.assertRaises(ValueError):validate_evidence(path,Path(tmp))
 def test_no_features_false_pass(self):
  with tempfile.TemporaryDirectory() as tmp:
   path=Path(tmp)/'fake.json';path.write_text(json.dumps({'schema_version':'3.0','status':'PASS','commit':'fake','environment':'fake','reviewer':'fake','reviewed_at':'fake','features':[]}))
   with self.assertRaises(ValueError):validate_evidence(path,Path(tmp))
 def test_benchmark_rejects_bad_metrics(self):
  p=dict(baseline_accepted_seconds_per_hour=5,concurrent_accepted_seconds_per_hour=5,baseline_p95_generation_s=5,concurrent_p95_generation_s=5,baseline_first_pass_rate=.8,concurrent_first_pass_rate=.8,aux_evictions=0,aux_leases_on_main_gpu=0)
  validate_benchmark_pair(p)
  for k,v in [('baseline_accepted_seconds_per_hour',float('inf')),('concurrent_p95_generation_s',-1),('baseline_first_pass_rate',-.1),('concurrent_first_pass_rate',float('nan')),('aux_evictions',False)]:
   with self.subTest(key=k):
    with self.assertRaises(ValueError):validate_benchmark_pair(dict(p,**{k:v}))
if __name__=='__main__': unittest.main(verbosity=2)
