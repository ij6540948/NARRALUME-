import unittest,json
from pathlib import Path
import jsonschema
S=json.loads((Path(__file__).resolve().parents[1]/'specialist/domain.schema.json').read_text())
class Test(unittest.TestCase):
    def v(self,name,x):
        schema={**S,'$ref':'#/$defs/'+name}
        return jsonschema.Draft202012Validator(schema,format_checker=jsonschema.FormatChecker()).validate(x)
    def test_schema(self): jsonschema.Draft202012Validator.check_schema(S)
    def test_observation(self):
        x={'platform':'youtube','source_id':'fixture','published_at':'2026-12-18T00:00:00Z','observed_at':'2026-12-19T00:00:00Z','collection_scope':'organic_sample','metric_definition':'views-v1','market':'US','language':'en','category':'comedy','audience_region':None,'audience_evidence':None,'source_receipt':'fixture','media_hash':None,'metrics':{'views':100,'likes':None}}
        self.v('MetricObservation',x);x['metrics']['views']=-1
        with self.assertRaises(jsonschema.ValidationError):self.v('MetricObservation',x)
    def test_confidence(self):
        x={'field':'lens','source_sha256':'a'*64,'start_tick':0,'end_tick':10,'kind':'unknown','text':'','confidence':None,'method':'fixture','engine_lock':'not-run','asset_ids':[],'documented_source':None}
        self.v('Evidence',x);x['confidence']=2
        with self.assertRaises(jsonschema.ValidationError):self.v('Evidence',x)
    def test_wrong_mode(self):
        x={'recipe_id':'a','recipe_revision':1,'target_market':'US','target_language':'en','platform':'youtube','audience_description':'fixture','market_evidence_ids':[],'mode':'localize','seconds':60,'aspect':'9:16','goal':'fixture','constraints':[],'excluded_assets':[],'consent_id':None}
        self.v('AdaptationBrief',x);x['mode']='copy'
        with self.assertRaises(jsonschema.ValidationError):self.v('AdaptationBrief',x)
if __name__=='__main__':unittest.main(verbosity=2)
