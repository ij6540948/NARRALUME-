#!/usr/bin/env python3
"""Independent fail-closed source reuse/release gate (Python 3.10+, stdlib + Git).
The gate verifies structure, identity and evidence integrity, not semantic truth.
Keep this program, policy, and approval secret OUTSIDE contractor-write access.
"""
import argparse, hashlib, hmac, json, os, re, subprocess, sys
from pathlib import Path
from collections import Counter

HERE=Path(__file__).resolve().parent
POLICY=HERE/'policy'
AUDIT='reuse_audit'
SKIP={'.git','node_modules','.venv','venv','__pycache__','.pytest_cache','.mypy_cache','.ruff_cache'}
CODE_EXT={'.py','.js','.jsx','.mjs','.cjs','.ts','.tsx','.vue','.svelte','.rs','.go','.c','.cc','.cpp','.h','.hpp','.cs','.java','.kt','.ps1','.sh','.cmd','.bat','.html','.css','.scss','.sql','.wasm','.dll','.so','.exe','.pyd','.json','.toml','.yaml','.yml'}
CLASSES={'original_ui','business_orchestration','upstream_adapter','upstream_copy','configuration','test_tooling','legacy_disabled','custom_core_exception'}
POLICY_HASHES={'features.json': '237eca34dae03d0d52a3882666180129c4982a0eb9d5c841e1926be2ef792d3f', 'contracts.json': 'ae5cd1c9b4298bf249434ddad4f6cf26da998604e366da8046dbefe6daa8c43e', 'sources.json': '53cea5d279ed28934ab874cf47b1c763df7f65159eaa2fe44be154bad6d5e5c2', 'work_packages.json': '74e5bf79cb9c276064b98b2e50a19c205c292dcdf573fa3bd14e6d79aff22d1e'}
def sha(p):
    h=hashlib.sha256()
    with Path(p).open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
    return h.hexdigest()
def canonical(obj):return json.dumps(obj,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()
def readj(p):return json.loads(Path(p).read_text(encoding='utf-8-sig'))
def writej(p,o):
    p=Path(p);p.parent.mkdir(parents=True,exist_ok=True)
    p.write_text(json.dumps(o,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def policy():
    for n,v in POLICY_HASHES.items():
        if sha(POLICY/n)!=v:raise ValueError('trusted baseline modified: '+n)
    f,s,p,c=[readj(POLICY/(n+'.json')) for n in ['features','sources','work_packages','contracts']]
    if (len(f),len({x['id'] for x in f}),len(s),len(p),len(c['endpoints']))!=(516,516,85,38,49):raise ValueError('baseline counts changed')
    return f,{x['id']:x for x in s},p,c
def files(root):
    for base,dirs,names in os.walk(root,followlinks=False):
        dirs[:]=sorted(d for d in dirs if d not in SKIP)
        for d in dirs:
            p=Path(base)/d
            if p.is_symlink():raise ValueError('unreviewable directory symlink: '+str(p))
        for n in sorted(names):
            p=Path(base)/n
            if p.is_symlink():raise ValueError('unreviewable file symlink: '+str(p))
            if p.is_file():yield p
def inventory(root):
    items=[]
    for p in files(root):
        r=p.relative_to(root).as_posix()
        if r.startswith(('baseline/','vendor/',f'{AUDIT}/','dist/')):continue
        if p.suffix.lower() in CODE_EXT:items.append(r)
    return sorted(items)
def tree(root):
    h=hashlib.sha256()
    for p in sorted(files(root),key=lambda p:p.relative_to(root).as_posix()):
        r=p.relative_to(root).as_posix()
        h.update(canonical([r,sha(p)]));h.update(b'\n')
    return h.hexdigest()
def relpath(root,name):
    if not isinstance(name,str) or not name or Path(name).is_absolute() or '\\' in name:raise ValueError('path must be repository-relative POSIX')
    if '..' in Path(name).parts or any(x in SKIP for x in Path(name).parts):raise ValueError('path outside review scope: '+name)
    p=root/name
    if not p.resolve().is_relative_to(root) or p.is_symlink() or not p.is_file():raise ValueError('missing/unreviewable file: '+name)
    return p
def git(root,*args):
    return subprocess.check_output(['git','-C',str(root),*args],stderr=subprocess.STDOUT,text=True,timeout=30).strip()
def norm(url):return str(url).rstrip('/').removesuffix('.git').lower()
def valid_sha(s):return bool(re.fullmatch(r'[0-9a-f]{64}',str(s)))
def reason(s):return isinstance(s,str) and len(s.strip())>=12
def init(root):
    f,s,_,_=policy()
    ap=root/AUDIT;ap.mkdir(exist_ok=True)
    templates={
      'features.json':{x['id']:{'status':'pending','source_use':{},'reuse_candidates':{},'code':[],'test_evidence':[],'reason':'','exceptions':{}} for x in f},
      'source_locks.json':{},
      'code_inventory.json':{p:{'classification':'pending','sha256':sha(root/p),'features':[],'reason':'','evidence':[]} for p in inventory(root)},
      'remediation.json':[],
    }
    for n,o in templates.items():
        p=ap/n
        if not p.exists():writej(p,o)
    print('Templates created only where missing:',ap)
def check(root,packet=None):
    f,s,packages,_=policy();
    selected=next((p for p in packages if p['id']==packet),None) if packet else None
    if packet and selected is None:raise ValueError('unknown work package')
    errors=[];stats=Counter();refs=set();checked_sources=set()
    def err(where,msg):errors.append({'item':where,'error':str(msg)})
    def ev(where,rows,minimum=1):
        if not isinstance(rows,list) or len(rows)<minimum:err(where,'missing evidence');return False
        good=True
        for e in rows:
            try:
                p=relpath(root,e['path'])
                if p.stat().st_size==0 or not valid_sha(e['sha256']) or sha(p)!=e['sha256']:raise ValueError('empty evidence or digest mismatch: '+e['path'])
            except (KeyError,TypeError,ValueError,OSError) as ex:err(where,ex);good=False
        return good
    def code(where,rows):
        if not isinstance(rows,list) or not rows:err(where,'missing actual integration code');return
        for r in rows:
            try:relpath(root,r)
            except (ValueError,OSError) as ex:err(where,ex)
    def load(n,default):
        try:return readj(root/AUDIT/n)
        except (ValueError,OSError) as ex:err(n,ex);return default
    records=load('features.json',{});locks=load('source_locks.json',{});inv=load('code_inventory.json',{});rem=load('remediation.json',[])
    ids={x['id'] for x in f}
    if not isinstance(records,dict):err('features','expected mapping');records={}
    if not isinstance(locks,dict):err('locks','expected mapping');locks={}
    if not isinstance(inv,dict):err('inventory','expected mapping');inv={}
    if set(records)!=ids:err('features',f'ID coverage missing={len(ids-set(records))}; extra={len(set(records)-ids)}')
    def source(sid):
        if sid in checked_sources:return
        checked_sources.add(sid)
        try:
            info=s[sid];l=locks[sid]
            if info['acquisition']=='git':
                name=l['checkout']
                if not isinstance(name,str) or Path(name).is_absolute() or '..' in Path(name).parts:raise ValueError('invalid checkout path')
                d=(root/name).resolve()
                if not d.is_relative_to(root) or not d.is_dir():raise ValueError('missing local checkout')
                commit=l['commit']
                if not re.fullmatch(r'[0-9a-f]{40}|[0-9a-f]{64}',commit):raise ValueError('not exact commit')
                if Path(git(d,'rev-parse','--show-toplevel')).resolve()!=d:raise ValueError('checkout must be its own exact Git root')
                if git(d,'rev-parse','HEAD')!=commit:raise ValueError('wrong checkout revision')
                if norm(git(d,'remote','get-url','origin'))!=norm(info['url']):raise ValueError('origin differs from baseline')
                if git(d,'status','--porcelain','--untracked-files=all'):raise ValueError('upstream checkout dirty; patch in integration layer')
            else:
                if not reason(l.get('release_ref')):raise ValueError('missing exact model/workflow reference')
            ev('lock:'+sid,l.get('evidence'))
        except (KeyError,TypeError,ValueError,OSError,subprocess.SubprocessError) as ex:err('lock:'+sid,ex)
    if selected:
        for sid in selected['primary_sources']:
            if s[sid]['role']!='own':source(sid)
    for x in f:
        if selected and x['packet']!=packet:continue
        fid=x['id'];r=records.get(fid,{})
        if not isinstance(r,dict):err(fid,'invalid record');continue
        status=r.get('status')
        if status=='not_applicable':
            if x['scope']!='conditional' or not reason(r.get('reason')):err(fid,'not-applicable not permitted')
            ev(fid,r.get('test_evidence'));stats['conditional_claim']+=1;continue
        if status!='implemented':err(fid,'not implemented');continue
        stats['implementation_claims']+=1;code(fid,r.get('code'));ev(fid,r.get('test_evidence'))
        use=r.get('source_use',{});exc=r.get('exceptions',{});cand=r.get('reuse_candidates',{})
        if not all(isinstance(k,dict) for k in (use,exc,cand)):err(fid,'invalid source maps');continue
        req={i for i in x['primary_sources'] if s[i]['role']!='own'}
        for sid,u in use.items():
            if sid not in s or s[sid]['role'] in ('own','reference_only','evidence_only'):err(fid,'unapproved executable source: '+sid);continue
            if not isinstance(u,dict):err(fid,'invalid source use');continue
            source(sid);code(fid+':'+sid,u.get('code'));ev(fid+':'+sid,u.get('runtime_evidence'))
            if not reason(u.get('call_chain')):err(fid+':'+sid,'missing explicit UI/API-to-upstream call chain')
            if s[sid]['acquisition']=='git':
                try:
                    paths=u['upstream_paths'];checkout=(root/locks[sid]['checkout']).resolve()
                    if not isinstance(paths,list) or not paths:raise ValueError('missing exact upstream files')
                    for path in paths:
                        relpath(checkout,path)
                        git(checkout,'ls-files','--error-unmatch','--',path)
                except (KeyError,TypeError,ValueError,OSError,subprocess.SubprocessError) as ex:err(fid+':'+sid,ex)
        for sid in req-set(use):
            e=exc.get(sid,{})
            if not isinstance(e,dict) or not reason(e.get('reason')) or e.get('replacement') not in use:err(fid,'missing primary source: '+sid);continue
            ev(fid+':exception:'+sid,e.get('evidence'));stats['exception_claims']+=1
        for sid in set(x.get('reuse_first',[])):
            c=cand.get(sid,{})
            if sid in use:continue
            if not isinstance(c,dict) or c.get('decision')!='rejected' or not reason(c.get('reason')):err(fid,'reuse-first unresolved: '+sid);continue
            ev(fid+':candidate:'+sid,c.get('evidence'));stats['candidate_rejection_claims']+=1
        refs.update(use)
    try:
        current=set(inventory(root))
        if set(inv)!=current:err('inventory',f'coverage difference missing={len(current-set(inv))}; extra={len(set(inv)-current)}')
        for p in current:
            row=inv.get(p,{})
            if not isinstance(row,dict):err(p,'invalid classification');continue
            if row.get('classification') not in CLASSES:err(p,'unclassified code')
            if row.get('sha256')!=sha(root/p):err(p,'source changed after classification')
            if not reason(row.get('reason')):err(p,'missing classification rationale')
            features=row.get('features',[])
            if not isinstance(features,list) or not set(features)<=ids:err(p,'invalid feature mapping')
            if row.get('classification') in ('upstream_copy','legacy_disabled','custom_core_exception'):ev(p,row.get('evidence'))
            if row.get('classification')=='custom_core_exception':stats['custom_core_claims']+=1
    except (ValueError,OSError) as ex:err('inventory',ex)
    if not isinstance(rem,list) or not rem:err('remediation','missing before/after remediation or independently justified no-findings entry')
    else:
        for i,row in enumerate(rem):
            tag='remediation:'+str(i)
            if not isinstance(row,dict) or not reason(row.get('finding')) or not reason(row.get('resolution')):err(tag,'missing finding/resolution');continue
            ev(tag,row.get('before'));ev(tag,row.get('after'));ev(tag,row.get('runtime_evidence'))
    try: digest=tree(root)
    except (OSError,ValueError) as ex:err('snapshot',ex);digest=None
    return {'status':'BLOCKED' if errors else 'STRUCTURAL_OK_REVIEW_REQUIRED','baseline_features':516,'packet':packet,'selected_features':len(selected['features']) if selected else 516,'source_locks_checked':len(checked_sources),'tree_sha256':digest,'claims':dict(stats),'error_count':len(errors),'errors':errors}
def key():
    v=os.environ.get('REUSE_GATE_APPROVAL_KEY','')
    if not re.fullmatch(r'[0-9a-fA-F]{64,}',v) or len(v)%2:raise ValueError('owner-only secret must be at least 32 bytes hex')
    return bytes.fromhex(v)
def seal(root,report,out,reviewer):
    if report['error_count']:raise ValueError('cannot seal blocked check')
    if not reviewer.strip():raise ValueError('reviewer identity required')
    # Independent semantic review is explicit; never auto-approve from structural check.
    doc={'tree_sha256':report['tree_sha256'],'policy':POLICY_HASHES,'reviewer':reviewer,
     'attestation':'Independently reviewed actual source/runtime paths, substitutions, test outputs, original release gates and exceptions for this exact project snapshot.'}
    doc['hmac_sha256']=hmac.new(key(),canonical(doc),hashlib.sha256).hexdigest()
    if Path(out).resolve().is_relative_to(root):raise ValueError('approval must be outside contractor repository')
    writej(out,doc)
def release(root,report,approval):
    if report['error_count']:raise ValueError('structural check blocked')
    doc=readj(approval);sig=doc.pop('hmac_sha256','')
    if not hmac.compare_digest(sig,hmac.new(key(),canonical(doc),hashlib.sha256).hexdigest()):raise ValueError('invalid approval signature')
    if doc.get('tree_sha256')!=report['tree_sha256'] or doc.get('policy')!=POLICY_HASHES:raise ValueError('approval stale or wrong baseline')
    if not doc.get('reviewer'):raise ValueError('missing independent reviewer')
def main():
    a=argparse.ArgumentParser(description=__doc__);a.add_argument('action',choices=['init','check','seal','release'])
    a.add_argument('--root',required=True,type=Path);a.add_argument('--packet');a.add_argument('--report',type=Path);a.add_argument('--approval',type=Path);a.add_argument('--reviewer',default='');a.add_argument('--confirm-independent-review',action='store_true');args=a.parse_args()
    root=args.root.resolve()
    if not root.is_dir():raise ValueError('missing project root')
    if args.action=='init':init(root);return 0
    if args.report and args.report.resolve().is_relative_to(root):raise ValueError('write report OUTSIDE snapshot')
    if args.packet and args.action!='check':raise ValueError('packet mode only for interim check; release requires full baseline')
    r=check(root,args.packet)
    if args.report:writej(args.report,r)
    print(json.dumps({k:v for k,v in r.items() if k!='errors'},ensure_ascii=False))
    if r['error_count']:
        for e in r['errors'][:20]:print(e,file=sys.stderr)
        return 1
    if args.action=='check':return 0
    if not args.approval:raise ValueError('--approval required')
    if args.action=='seal':
        if not args.confirm_independent_review:raise ValueError('independent review confirmation required')
        seal(root,r,args.approval,args.reviewer);print('SEALED exact snapshot; not a separate product-quality certification');return 0
    release(root,r,args.approval);print('APPROVED_SNAPSHOT; keep original product release gate mandatory');return 0
if __name__=='__main__':
    try:sys.exit(main())
    except (OSError,ValueError,TypeError,KeyError,subprocess.SubprocessError) as e:print('BLOCKED:',e,file=sys.stderr);sys.exit(2)
