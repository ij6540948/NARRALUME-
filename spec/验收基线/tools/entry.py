"""Lightweight delivery verifier and packet reader; NOT a development or acceptance gate."""
import argparse, csv, hashlib, json, re, sys
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'review'))
from build_plan import build,digest
def get(path):return json.loads((ROOT/path).read_text(encoding='utf-8'))
def need(ok,msg):
    if not ok: raise ValueError(msg)
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def verify():
    rows=(ROOT/'MANIFEST.sha256').read_text(encoding='utf-8').splitlines()
    seen=set()
    for row in rows:
        h,name=row.split('  ',1); p=(ROOT/name).resolve()
        need(p.is_relative_to(ROOT) and p.is_file() and name not in seen,'missing/unsafe/duplicate '+name)
        need(sha(p)==h,'hash mismatch '+name)
        seen.add(name)
    actual={p.relative_to(ROOT).as_posix() for p in ROOT.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p.name!='MANIFEST.sha256'}
    # nested historical manifests are legitimate members, root manifest excluded only.
    actual|={p.relative_to(ROOT).as_posix() for p in ROOT.rglob('MANIFEST.sha256') if p.parent!=ROOT}
    need(seen==actual,'manifest coverage mismatch '+str(sorted(seen^actual)[:10]))
    for r in get('history/source_inventory.json'):
        p=ROOT/r['file'];need(p.stat().st_size==r['bytes'] and sha(p)==r['sha256'],'historical byte mismatch')
    idx=get('reading_index.json');body=(ROOT/'施工总指令.md').read_text(encoding='utf-8')
    need(re.findall(r'^## (R\d\d)｜',body,re.M)==[x['id'] for x in idx['sections']]==[f'R{i:02d}' for i in range(1,26)],'section omission/order')
    need(body.rstrip().endswith(idx['end_marker']),'missing end marker')
    for key in ('read_once_in_full','machine_parse_once_then_per_packet','visual_inspect_once'):
        for path in idx[key]:need(path in seen,'index missing '+path)
    need(len(idx['visual_inspect_once'])==6,'six design images required')
    plan=build();need(plan==get('review/combined_plan.json'),'stale combined plan')
    need(digest(plan)==(ROOT/'review/trusted_plan_digest.txt').read_text().strip(),'stale plan digest')
    f=get('baseline_snapshot/features.json')+get('spec/overlay_features.json')
    need(len(f)==584 and sum(x['scope']=='conditional' for x in f)==12,'feature scope')
    print(json.dumps({'scope':'delivery integrity and coverage only; NOT platform acceptance','files':len(seen),'sections':25,'visual_refs':6,**plan['counts'],'plan_sha256':digest(plan)},ensure_ascii=False,indent=2))
def packet(pid,feature_id=None):
    plan=get('review/combined_plan.json')
    p=next((p for p in plan['packets'] if p['id']==pid),None);need(p is not None,'unknown packet')
    allf=get('baseline_snapshot/features.json')+get('spec/overlay_features.json')
    allp=get('baseline_snapshot/work_packages.json')+get('spec/overlay_work_packages.json')
    packet=next(x for x in allp if x['id']==pid)
    features=[x for x in allf if x['packet']==pid]
    need({x['id'] for x in features}=={x['id'] for x in p['features']},'packet feature mismatch')
    trace=[x for x in get('review/overlay_trace.json') if x['owner']==pid]
    ids=set(packet.get('primary_sources',[]))|set(packet.get('reuse_first',[]))
    for x in features:ids.update(x.get('primary_sources',[]));ids.update(x.get('reuse_first',[]));ids.update(x.get('reference_candidates',[]))
    for x in trace:ids.update(x.get('source_ids',[]))
    sources=[x for x in get('baseline_snapshot/sources.json')+get('spec/source_register.json') if x['id'] in ids or pid in x.get('packets',[])]
    with (ROOT/'spec/original_516_adjustment.csv').open(encoding='utf-8-sig') as f: adjustments=[x for x in csv.DictReader(f) if x['original_packet']==pid or pid in x['overlay_packets'].split(';')]
    if feature_id is not None:
        need(feature_id in {x['id'] for x in features},'feature not in packet');features=[x for x in features if x['id']==feature_id];trace=[x for x in trace if x['id']==feature_id]
    # Keep overlay association IDs as an index; full adjustments are in the supplied CSV.
    adjustment_details=[x for x in adjustments if x['original_packet']==pid and (feature_id is None or x['id']==feature_id) or feature_id is not None and x['explicit_overlay_feature']==feature_id]
    print(json.dumps({'scope':'read-only work packet; acceptance dependencies do not control development permission','packet':packet,'formal_acceptance_dependencies':p['depends_on'],'development':'Use actual technical dependencies and authorized operations; no independent signature required for development.','features':features,'contracts':p['contracts'],'sources':sources,'overlay_trace':trace,'original_adjustments':adjustment_details,'related_original_feature_ids':[x['id'] for x in adjustments],'full_adjustment_file':'spec/original_516_adjustment.csv'},ensure_ascii=False,indent=2))
if __name__=='__main__':
    a=argparse.ArgumentParser();a.add_argument('action',choices=['verify','packet']);a.add_argument('id',nargs='?');a.add_argument('--feature');x=a.parse_args()
    try:
        if x.action=='verify':need(x.id is None and x.feature is None,'verify takes no packet or feature');verify()
        else:need(x.id is not None,'packet requires ID');packet(x.id,x.feature)
    except (ValueError,KeyError,OSError,StopIteration) as e:print('ERROR:',e,file=sys.stderr);sys.exit(2)
