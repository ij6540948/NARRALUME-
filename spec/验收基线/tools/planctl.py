#!/usr/bin/env python3
"""Validate construction contract and persist actual gate attestations, not run product tests."""
import argparse, hashlib, json, os, re, sys, time, shutil
from pathlib import Path
from collections import Counter,deque
from xml.etree import ElementTree as ET
from zipfile import ZipFile
ROOT=Path(__file__).resolve().parents[1]
def load(name): return json.loads((ROOT/'baseline_snapshot'/name).read_text(encoding='utf-8'))
F=load('features.json'); P=load('work_packages.json'); S=load('sources.json')
FP={x['id']:x for x in F}; PP={x['id']:x for x in P}; SP={x['id']:x for x in S}
def fail(msg): raise ValueError(msg)
def check(ok,msg): 
    if not ok: fail(msg)
def sha(path):
    h=hashlib.sha256()
    with open(path,'rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''): h.update(b)
    return h.hexdigest()
def emit(x): print(json.dumps(x,ensure_ascii=False,indent=2))
def static():
    check(len(F)==len(FP)==516,'feature IDs/count')
    check(len(P)==len(PP)==38,'package IDs/count')
    check(len(S)==len(SP)==85,'source IDs/count')
    check(sum(x['baseline_v1'] for x in F)==422,'baseline count')
    check(sum(x['scope']=='conditional' for x in F)==12,'condition count')
    check(Counter(x['priority'] for x in F)=={'P0':369,'P1':132,'P2':15},'priority total')
    # Compare against original workbook, not only generator's own numbers.
    ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
    with ZipFile(next((ROOT/'baseline_snapshot').glob('*.xlsx'))) as z:
        check(z.testzip() is None,'input workbook ZIP corruption')
        rt=ET.fromstring(z.read('xl/worksheets/sheet2.xml'))
    original={}
    for row in rt.findall('.//s:row',ns):
        d={re.sub(r'\d+$','',c.get('r')):c.findtext('s:v','',ns) for c in row.findall('s:c',ns)}
        if re.fullmatch(r'A\d{2}-\d{2}',d.get('B','')): original[d['B']]=(d['F'],d['E'],d['I'],d['G'].split(','))
    check(set(original)=={f['id'] for f in F if f['baseline_v1']},'original feature coverage mismatch')
    for id,(name,prio,accept,refs) in original.items():
        f=FP[id];check((f['name'],f['priority'],f['acceptance'],f['reference_candidates'])==(name,prio,accept,refs),f'baseline mutated: {id}')
    seen=[]
    for p in P:
        check(p['scope'] in ('required','conditional'),'invalid package scope')
        check(p['id'] not in p['depends_on'] and all(x in PP for x in p['depends_on']),f'invalid dependency {p["id"]}')
        check(all(s in SP for s in p['primary_sources']+p.get('reuse_first',[])),f'source missing {p["id"]}')
        check(all(FP[x]['packet']==p['id'] for x in p['features']),f'ownership mismatch {p["id"]}')
        check(p['paths'] and p['test_command'] and p['gate'] and p['objective'],f'incomplete {p["id"]}')
        if p['scope']=='required':check(all(PP[d]['scope']=='required' for d in p['depends_on']),f'required depends on optional {p["id"]}')
        seen.extend(p['features'])
    check(len(seen)==len(set(seen))==len(F) and set(seen)==set(FP),'orphan or duplicate feature')
    for x in F:
        check(x['packet'] in PP and all(s in SP for s in x['primary_sources']+x['reference_candidates']+x.get('reuse_first',[])),f'feature/source {x["id"]}')
        check(x['implementation'] and x['acceptance'] and x['paths'] and x['test_id'] and x['test_command'],f'incomplete feature {x["id"]}')
        if x['scope']=='required':check(PP[x['packet']]['scope']=='required',f'required feature in optional {x["id"]}')
    check(len({f['test_id'] for f in F})==len(F),'duplicate test ids')
    # Check registry cloneable roots, not source-document URLs
    for x in S:
        if x['acquisition']=='git':check(re.fullmatch(r'https://github\.com/[^/]+/[^/]+/?',x['url']) is not None,f'not a git root {x["id"]}: {x["url"]}')
    # deterministic topological order and terminal coverage
    pending=set(PP); visited=[]
    while pending:
        ready=[p['id'] for p in P if p['id'] in pending and set(p['depends_on'])<=set(visited)]
        check(ready,'dependency cycle')
        visited.extend(ready);pending.difference_update(ready)
    def closure(id):
        all_=set(PP[id]['depends_on']);todo=list(all_)
        while todo:
            for d in PP[todo.pop()]['depends_on']:
                if d not in all_:all_.add(d);todo.append(d)
        return all_
    check({p['id'] for p in P if p['scope']=='required'}-{'P36'}<=closure('P36'),'terminal does not cover required')
    contracts=load('contracts.json'); models=load('model_matrix.json')
    check(len({(e['method'],e['path']) for e in contracts['endpoints']})==len(contracts['endpoints']),'duplicate API')
    check(all(e['owner'] in PP for e in contracts['endpoints']),'API owner missing')
    check(all(m['packet'] in PP and all(s in SP for s in m['sources']) for m in models),'model references')
    return {'static':'PASS','features':len(F),'baseline_verified':len(original),'supplement':len(F)-len(original),'sources':len(S),'packages':len(P),'required_packages':sum(p['scope']=='required' for p in P),'conditional_features':sum(f['scope']=='conditional' for f in F),'endpoints':len(contracts['endpoints']),'model_groups':len(models),'topological_order':visited,'runtime':'NOT TESTED; static contract only'}
def state_read(path):
    if path.exists():
        s=json.loads(path.read_text(encoding='utf8'));check(s.get('schema')==1,'state schema mismatch');return s
    return {'schema':1,'records':{},'history':[]}
def atomic(path,data):
    path.parent.mkdir(parents=True,exist_ok=True); t=path.with_name(path.name+'.tmp')
    with t.open('w',encoding='utf-8') as f:json.dump(data,f,ensure_ascii=False,indent=2);f.write('\n');f.flush();os.fsync(f.fileno())
    os.replace(t,path)
def current(state,id):return state['records'].get(id,{}).get('result','pending')
def evidence_file(base,x,allow_dir=False):
    check(isinstance(x,str) and x.strip(),'missing evidence path')
    p=Path(x)
    if not p.is_absolute():p=base/p
    p=p.resolve()
    # actual project source/evidence only; no system files or arbitrary access
    try:p.relative_to(base)
    except ValueError: fail(f'evidence outside project root: {p}')
    check((p.is_file() and p.stat().st_size>0) or (allow_dir and p.is_dir() and any(p.iterdir())),f'evidence missing/empty {p}')
    return p
def validate_evidence(packet,path):
    ev=json.loads(path.read_text(encoding='utf-8'));check(ev.get('packet_id')==packet['id'],'wrong packet id')
    check(ev.get('gate_result')=='pass','gate not pass')
    root=Path(ev.get('project_root','')).resolve()
    check(root.is_dir() and ev.get('project_root'),'project root missing')
    check(root!=ROOT,'evidence must come from implemented project, not specification')
    refs={}
    def capture(x,allow_dir=False):
        p=evidence_file(root,x,allow_dir)
        if p.is_file():refs[str(p)]=sha(p)
        return p
    check(ev.get('code_paths'),'code paths absent')
    for x in ev['code_paths']:capture(x,True)
    capture(ev['gate_log']); lock_path=capture(ev['source_lock'])
    lock=json.loads(lock_path.read_text(encoding='utf8'))
    check(isinstance(lock,dict) and isinstance(lock.get('sources'),list) and lock['sources'],'source lock must contain nonempty sources array')
    valid={}
    for row in lock['sources']:
        check(isinstance(row,dict) and row.get('source_id') and str(row.get('version','')).strip(),'source lock missing source id/version')
        version=str(row['version'])
        check(version.lower() not in ('latest','main','head','master','unknown','pending') and '<' not in version,'floating/placeholder source lock')
        check(row.get('sha256') and re.fullmatch('[0-9a-fA-F]{64}',row['sha256']),'source lock needs immutable artifact SHA256')
        if row.get('git_commit'):check(re.fullmatch('[0-9a-fA-F]{40}|[0-9a-fA-F]{64}',row['git_commit']) is not None,'invalid commit')
        valid[row['source_id']]=row
    # core implementation still requires source provenance for all actually used runtime components; external lock must match the required primary or explicitly verified alternative.
    check(ev.get('commands'),'no test commands')
    for cmd in ev['commands']:
        check(cmd.get('command') and cmd.get('exit_code')==0,'failed or missing test command')
        capture(cmd['log'])
    rows=ev.get('features',[])
    check(len(rows)==len(packet['features']) and {r['feature_id'] for r in rows}==set(packet['features']),'incomplete/duplicate feature evidence')
    for row in rows:
        f=FP[row['feature_id']]
        check(row.get('test_id')==f['test_id'],'test id mismatch')
        check(row.get('result') and row.get('evidence_files'),'no result/evidence')
        for x in row['evidence_files']:capture(x)
        if row.get('status')=='not_applicable':
            check(f['scope']=='conditional' and row.get('reason'),'required task cannot be N/A')
            if f['packet']!='O01':
                check(row.get('source_paths'),'conditional feature must still implement local disabled-state/fallback entry')
                for x in row['source_paths']:capture(x,False)
        else:
            check(row.get('status')=='pass','feature not passed')
            check(row.get('source_paths') and row.get('source_refs'),'feature source trace missing')
            for x in row['source_paths']:capture(x,False)
            for x in row['source_refs']:
                sid,sep,ver=str(x).partition('@')
                check(sep and sid in valid and ver in {str(valid[sid].get('version')),str(valid[sid].get('git_commit'))},f'unlocked reference {x}')
    if packet['id']=='P36':
        release_file=capture(ev.get('release_manifest',''))
        rel=json.loads(release_file.read_text(encoding='utf8'))
        roles={'controller_install','worker_install','offline_bundle','source_snapshot','performance_report','qa_report','user_manual','sample_60s_project','sample_60s_video','sample_5min_project','sample_5min_video','lock_manifest','feature_traceability','fault_recovery_report'}
        check(rel.get('version') and re.fullmatch('[0-9a-fA-F]{40}|[0-9a-fA-F]{64}',str(rel.get('git_commit',''))),'release version/commit missing')
        artifacts=rel.get('artifacts',[])
        check(roles<={r.get('role') for r in artifacts},'missing release deliverable roles')
        for item in artifacts:
            p=capture(item.get('path',''))
            check(sha(p)==item.get('sha256'),'release artifact hash mismatch')
    return {'root':str(root),'evidence_sha256':sha(path),'files':refs,'feature_count':len(rows)}
def validate_record(rec):
    p=Path(rec['evidence'])
    if not p.is_file() or sha(p)!=rec['attestation']['evidence_sha256']:return False
    return all(Path(x).is_file() and sha(Path(x))==y for x,y in rec['attestation']['files'].items())
def main():
    a=argparse.ArgumentParser(description=__doc__);a.add_argument('--state',type=Path,default=ROOT/'progress'/'state.json')
    sub=a.add_subparsers(dest='cmd',required=True)
    sub.add_parser('validate');sub.add_parser('next');sub.add_parser('status');q=sub.add_parser('verify-release');q.add_argument('--preflight',action='store_true')
    q=sub.add_parser('show');q.add_argument('id')
    q=sub.add_parser('record');q.add_argument('id');q.add_argument('--result',choices=['pass','blocked','failed','not_applicable'],required=True);q.add_argument('--evidence',type=Path);q.add_argument('--reason')
    q=sub.add_parser('reopen');q.add_argument('id');q.add_argument('--reason',required=True)
    args=a.parse_args();st=state_read(args.state)
    if args.cmd=='validate':emit(static());return 0
    if args.cmd=='show':
        check(args.id in PP or args.id in FP or args.id in SP,'unknown ID')
        if args.id in PP:
            p=PP[args.id];emit({'package':p,'features':[FP[x] for x in p['features']],'sources':[SP[x] for x in sorted(set(p['primary_sources']+p['reuse_first']+[z for fid in p['features'] for z in FP[fid]['primary_sources']]))]})
        else:emit((FP if args.id in FP else SP)[args.id])
        return 0
    if args.cmd=='status':
        emit({'package_status':{p['id']:current(st,p['id']) for p in P},'counts':dict(Counter(current(st,p['id']) for p in P)),'passed_required_features':sum(st['records'].get(p['id'],{}).get('attestation',{}).get('feature_count',0) for p in P if p['scope']=='required' and current(st,p['id'])=='pass'),'note':'Attestations checked for structural completeness, not proof of quality.'});return 0
    if args.cmd=='next':
        ready=[p for p in P if current(st,p['id']) in ('pending','failed') and all(current(st,d)=='pass' for d in p['depends_on'])]
        required=[p for p in ready if p['scope']=='required'];ready=required or ready
        # O01 is an optional implementation, but explicitly close its disposition before final gate.
        if any(p['id']=='P36' for p in ready) and current(st,'O01') not in ('pass','not_applicable'):
            ready=[PP['O01']] if current(st,'O01') in ('pending','failed') and all(current(st,d)=='pass' for d in PP['O01']['depends_on']) else []
        emit({'next':ready[0] if ready else None,'other_ready':[p['id'] for p in ready[1:]],'blocked':[p['id'] for p in P if current(st,p['id'])=='blocked'],'note':'Use reopen to retry blocker after addressing it; do not treat blocked as pass.'})
        return 0 if ready else 2
    if args.cmd=='record':
        check(args.id in PP,'unknown package');p=PP[args.id]
        check(current(st,args.id)!='pass','reopen a previously passed gate before replacing')
        result=args.result;rec={'result':result,'at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'reason':args.reason}
        if result=='pass':
            check(all(current(st,d)=='pass' for d in p['depends_on']),'dependencies not passed')
            check(args.evidence and args.evidence.is_file(),'evidence file required')
            path=args.evidence.resolve();att=validate_evidence(p,path)
            rec.update(evidence=str(path),attestation=att)
        else:
            check(args.reason,'reason required')
            if result=='not_applicable':
                check(p['scope']=='conditional','required packet cannot N/A')
                check(args.evidence and args.evidence.is_file(),'conditional evidence file required')
                rec.update(evidence=str(args.evidence.resolve()),evidence_sha256=sha(args.evidence))
        st['records'][args.id]=rec;st['history'].append({'id':args.id,**rec});atomic(args.state,st);emit({'recorded':args.id,'result':result});return 0
    if args.cmd=='reopen':
        check(args.id in PP,'unknown package');affected={args.id}
        changed=True
        while changed:
            before=len(affected);affected.update(p['id'] for p in P if any(x in affected for x in p['depends_on']));changed=len(affected)>before
        for id in affected:
            st['history'].append({'id':id,'event':'reopen','reason':args.reason,'prior':st['records'].pop(id,None)})
        atomic(args.state,st);emit({'reopened':sorted(affected)});return 0
    if args.cmd=='verify-release':
        out=static()
        errors=[]
        for p in P:
            s=current(st,p['id'])
            if p['scope']=='required' and s!='pass' and not (args.preflight and p['id']=='P36'): errors.append(f'{p["id"]}: {s}')
            if p['scope']=='conditional' and s not in ('pass','not_applicable'):errors.append(f'{p["id"]}: optional disposition unresolved ({s}); explicitly close with evidence')
            if s=='pass' and not validate_record(st['records'][p['id']]):errors.append(f'{p["id"]}: evidence changed/missing; reopen and retest')
            if s=='not_applicable':
                rr=st['records'][p['id']]; z=Path(rr.get('evidence',''))
                if not z.is_file() or sha(z)!=rr.get('evidence_sha256'):errors.append(f'{p["id"]}: conditional evidence changed')
        emit({'static':out['static'],'release':('PREFLIGHT_PASS' if args.preflight else 'PASS') if not errors else 'BLOCKED','unresolved':errors,'note':'Structural verification only; actual quality/hardware tests and final artifacts must be produced by the gate runner.'})
        return 0 if not errors else 3
    return 1
if __name__=='__main__':
    # one controller/AI process writes state; do not concurrently invoke record/reopen.
    try:sys.exit(main())
    except (ValueError,KeyError,OSError,TypeError,json.JSONDecodeError) as e:print('ERROR:',e,file=sys.stderr);sys.exit(1)
