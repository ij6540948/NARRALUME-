import sys,json,csv
from pathlib import Path
from jsonschema import Draft202012Validator
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools'))
from verify_overlay import static,load,table,ensure,unique,validate_benchmark_pair
def run():
 out=static()
 fs=load(ROOT/'spec/overlay_features.json')
 rows=table(ROOT/'specialist/68项源码及验收追踪.csv')
 sources={x['id'] for p in ('baseline_snapshot/sources.json','spec/source_register.json') for x in load(ROOT/p)}
 ensure(unique([r['id'] for r in rows],'trace id')=={x['id'] for x in fs},'trace incomplete')
 by={x['id']:x for x in fs}
 for r in rows:
  ensure(r['original_acceptance']==by[r['id']]['acceptance'],'acceptance differs')
  ensure(r['source_entry'] and r['related_contracts'] and r['required_reality_test'] and r['implementation_status'].startswith('PENDING'),'trace missing')
  ensure(set(r['source_ids'].split())<=sources,'unknown source '+r['id']+': '+r['source_ids'])
 old=load(ROOT/'spec/overlay_contracts.json')['endpoints']+load(ROOT/'baseline_snapshot/contracts.json')['endpoints']
 ext=load(ROOT/'specialist/lifecycle_contracts.json')['contracts']
 ensure(len(ext)==12,'wrong lifecycle count')
 ensure(not unique([(x['method'],x['path']) for x in ext],'new lifecycle contract') & {(x['method'],x['path']) for x in old},'overlap')
 ensure(all(x['owner'] in {f['packet'] for f in fs} and x['contract'] and x['errors'] for x in ext),'invalid lifecycle')
 schema=load(ROOT/'specialist/domain.schema.json');Draft202012Validator.check_schema(schema)
 platforms=table(ROOT/'specialist/platform_matrix.csv')
 ensure(len(platforms)==7,'platform matrix missing')
 out.update(trace_rows=len(rows),lifecycle_contracts=len(ext),schema_types=len(schema['$defs']),platforms=len(platforms))
 return out
if __name__=='__main__': print(json.dumps(run(),ensure_ascii=False,indent=2))
