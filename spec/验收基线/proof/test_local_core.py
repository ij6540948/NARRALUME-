import copy,json,unittest,tempfile
from pathlib import Path
from local_core import *
OUT=Path(__file__).resolve().parent/'results'
OUT.mkdir(exist_ok=True)
class Tests(unittest.TestCase):
    def media(self,p,colors=('black','white','gray')):
        # Explicit labelled synthetic test pattern; no AI-generated deliverable is claimed.
        cmd=['ffmpeg','-y','-hide_banner','-loglevel','error','-f','lavfi','-i',f'color=c={colors[0]}:s=320x180:r=10:d=1','-f','lavfi','-i',f'color=c={colors[1]}:s=320x180:r=10:d=1','-f','lavfi','-i',f'color=c={colors[2]}:s=320x180:r=10:d=1','-f','lavfi','-i','anullsrc=r=48000:cl=mono:d=3','-filter_complex','[0:v][1:v][2:v]concat=n=3:v=1:a=0[v]','-map','[v]','-map','3:a','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-t','3',str(p)]
        run(cmd)
    def test_real_media(self):
        p=OUT/'fixture_three_shots.mp4'; self.media(p)
        a=scan(p); (OUT/'media_analysis.json').write_text(json.dumps(a,indent=2))
        self.assertEqual(a['frame_count'],30);self.assertEqual(len(a['shots']),3)
        for shot,expected in zip(a['shots'],[0,1,2]):
            self.assertEqual(Fraction(shot['start_tick'])*Fraction(a['timebase']),expected)
        self.assertEqual(Fraction(a['end_tick'])*Fraction(a['timebase']),3)
        self.assertTrue(a['audio_present']);self.assertTrue(a['silence_events']);self.assertEqual(a['semantic_status'],'NOT_RUN')
        a['source_sha256']=a['sha256'];a['evidence']=[];self.assertTrue(validate_analysis(a))
        b=copy.deepcopy(a);b['shots'][1]['start_tick']+=1
        with self.assertRaises(ValueError):validate_analysis(b)
    def test_chromatic_regression(self):
        p=OUT/'fixture_chromatic.mp4';self.media(p,('red','green','blue'))
        a=scan(p);(OUT/'chromatic_fixed.json').write_text(json.dumps(a,indent=2))
        self.assertEqual([Fraction(x['start_tick'])*Fraction(a['timebase']) for x in a['shots']],[0,1,2])
    def test_vfr_timestamps(self):
        source=OUT/'fixture_vfr_source.mp4';self.media(source)
        p=OUT/'fixture_vfr.mp4'
        run(['ffmpeg','-y','-hide_banner','-loglevel','error','-i',str(source),'-vf',"select='not(eq(mod(n,3),1))'",'-fps_mode','vfr','-an','-c:v','libx264','-output_ts_offset','2',str(p)])
        a=scan(p);(OUT/'vfr_analysis.json').write_text(json.dumps(a,indent=2))
        self.assertEqual(a['frame_count'],20)
        self.assertEqual(Fraction(a['origin_tick'])*Fraction(a['timebase']),2)
        self.assertEqual([Fraction(x['start_tick'])*Fraction(a['timebase']) for x in a['shots']],[2,Fraction(31,10),4])
    def test_evidence_inference(self):
        a={'source_sha256':'a'*64,'timebase':'1/1000','origin_tick':0,'end_tick':1000,'shots':[{'start_tick':0,'end_tick':1000}],'evidence':[{'start_tick':0,'end_tick':100,'kind':'unknown','text':'','source_sha256':'a'*64,'field':'original_seed','confidence':None}]}
        self.assertTrue(validate_analysis(a)); a['evidence'][0].update(kind='observed',text='seed 123',confidence=1)
        with self.assertRaises(ValueError):validate_analysis(a)
    def fixture(self):
        def r(id,views,observed,platform='youtube',h=None):
            return {'platform':platform,'source_id':id,'observed_at':observed,'published_at':'2026-12-17T00:00:00Z','source_receipt':'fixture only','collection_scope':'organic_sample','metric_definition':'shorts_start_v1','market':'US','language':'en','category':'comedy','audience_region':None,'audience_evidence':None,'media_hash':h,'metrics':{'views':views,'likes':None}}
        return [r(i,100,'2026-12-18T00:00:00Z',h=h) for i,h in [('a','h1'),('b','h2'),('c','h3'),('d','h3'),('e','h4')]]+[r(i,v,'2026-12-19T00:00:00Z',h=h) for i,v,h in [('a',200,'h1'),('b',400,'h2'),('c',700,'h3'),('d',700,'h3'),('e',None,'h4')]]+[r('z',1000,'2026-12-19T00:00:00Z','tiktok')]
    def test_trend(self):
        f=self.fixture(); out=rank(f+f,'2026-12-19T00:00:00Z')
        (OUT/'trend_fixture_results.json').write_text(json.dumps({'fixture_only':True,'cohorts':out},indent=2))
        y=next(x for x in out if x['cohort'][0]=='youtube')
        self.assertEqual(y['n_unique'],4);self.assertEqual(y['n_metric'],3);self.assertEqual(y['coverage'],.75)
        self.assertEqual(y['rows'][0]['percentile'],1/6);self.assertIsNone(y['rows'][-1]['percentile'])
        t=next(x for x in out if x['cohort'][0]=='tiktok');self.assertEqual(t['status'],'insufficient_sample')
    def test_trend_conflict(self):
        f=self.fixture();b=copy.deepcopy(f[0]);b['metrics']['views']=999
        with self.assertRaises(ValueError): observe(f+[b])
        b=copy.deepcopy(f[0]);b['audience_region']='KR'
        with self.assertRaises(ValueError): observe([b])
    def test_dag(self):
        g={'a':[],'b':['a'],'c':['a'],'d':['b']}
        self.assertEqual(downstream(g,'b'),{'b','d'})
        with self.assertRaises(ValueError):downstream({'a':['b'],'b':['a']},'a')
    def test_variants(self):
        self.assertEqual(len(preview_variants({'hook':'a','lang':'en'},{'hook':['a','b']},2,30,60)),2)
        with self.assertRaises(ValueError):preview_variants({'hook':'a'},{'hook':['a','b']},2,30,59)
    def test_empty_factor_budget(self):
        with self.assertRaises(ValueError):preview_variants({'hook':'a'},{},2,30,29)
        self.assertEqual(preview_variants({'hook':'a'},{},2,30,30),[{'hook':'a'}])
    def test_invalid_analysis_clock_and_sha(self):
        a={'source_sha256':'a'*64,'timebase':'0/1','origin_tick':0,'end_tick':10,'shots':[{'start_tick':0,'end_tick':10}],'evidence':[]}
        with self.assertRaises(ValueError):validate_analysis(a)
        a.update(timebase='1/1000',source_sha256='fake')
        with self.assertRaises(ValueError):validate_analysis(a)
    def test_variant_nonfinite(self):
        with self.assertRaises(ValueError):preview_variants({'x':float('nan')},{},10,1,10)
        with self.assertRaises(ValueError):preview_variants({'x':1},{'x':[float('inf')]},10,1,10)
    def test_low_coverage(self):
        fixture=self.fixture()
        for r in fixture:
            if r['source_id']=='a' and r['observed_at']=='2026-12-19T00:00:00Z':r['metrics']['views']=None
        result=next(x for x in rank(fixture,'2026-12-19T00:00:00Z') if x['cohort'][0]=='youtube')
        self.assertEqual(result['status'],'insufficient_sample')
        self.assertTrue(all(r['percentile'] is None for r in result['rows']))
if __name__=='__main__':unittest.main(verbosity=2)
