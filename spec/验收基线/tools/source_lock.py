#!/usr/bin/env python3
"""Resolve explicit upstream Git HEADs, save exact commits; optional fetch, never execute upstream code."""
import argparse,json,pathlib,subprocess,os,sys,re,time
R=pathlib.Path(__file__).resolve().parents[1]
sources={s['id']:s for s in json.loads((R/'baseline_snapshot/sources.json').read_text(encoding='utf8'))}
pkgs={p['id']:p for p in json.loads((R/'baseline_snapshot/work_packages.json').read_text(encoding='utf8'))}
feats={f['id']:f for f in json.loads((R/'baseline_snapshot/features.json').read_text(encoding='utf8'))}
def select(name):
    if name in sources:return [sources[name]]
    p=pkgs[name];ids=set(p['primary_sources']+p.get('reuse_first',[]))
    for f in p['features']:ids.update(feats[f]['primary_sources'])
    return [sources[x] for x in sorted(ids)]
def run(cmd,cwd=None):
    env=dict(os.environ);env['GIT_TERMINAL_PROMPT']='0'
    return subprocess.run(cmd,cwd=cwd,env=env,capture_output=True,text=True,timeout=180,check=True).stdout.strip()
def save(path,data):
    path.parent.mkdir(parents=True,exist_ok=True);tmp=path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2)+'\n',encoding='utf8');os.replace(tmp,path)
def main():
    a=argparse.ArgumentParser(description=__doc__);a.add_argument('action',choices=['plan','resolve','fetch']);a.add_argument('target');a.add_argument('--directory',type=pathlib.Path,default=R/'progress'/'source-resolution');args=a.parse_args()
    selected=select(args.target);lock=args.directory/'resolved.json'
    if args.action=='plan':
        print(json.dumps(selected,ensure_ascii=False,indent=2));return 0
    data=json.loads(lock.read_text(encoding='utf8')) if lock.exists() else {}
    failures=[]
    for s in selected:
        if s['acquisition']!='git':
            print(s['id'],'manual model/document/source provenance required');continue
        url=s['url'].rstrip('/')+'.git'
        if not re.fullmatch(r'https://github\.com/[^/]+/[^/]+\.git',url): failures.append(s['id']);continue
        try:
            existing=data.get(s['id'],{})
            if existing.get('url')==url and re.fullmatch('[0-9a-f]{40}|[0-9a-f]{64}',existing.get('commit','')):
                commit=existing['commit']
            else:
                out=run(['git','ls-remote',url,'HEAD'])
                matches=[row.split()[0] for row in out.splitlines() if row.strip().endswith('HEAD')]
                if len(matches)!=1 or not re.fullmatch('[0-9a-f]{40}|[0-9a-f]{64}',matches[0]):raise ValueError('No exact HEAD SHA')
                commit=matches[0];data[s['id']]={'url':url,'commit':commit,'resolved_at':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'status':'resolved_not_tested'}
                save(lock,data)
            if args.action=='fetch':
                dest=args.directory/'vendor'/s['id']
                if not dest.exists():
                    dest.mkdir(parents=True)
                    run(['git','init','--quiet'],dest);run(['git','remote','add','origin',url],dest)
                if run(['git','remote','get-url','origin'],dest)!=url:raise ValueError('remote mismatch')
                # Fetch exact commit. If host refuses SHA fetch, record and use official verified release manually; never switch silently.
                run(['git','fetch','--depth','1','origin',commit],dest)
                run(['git','-c','core.hooksPath=/dev/null' if os.name!='nt' else 'core.hooksPath=NUL','checkout','--detach',commit],dest)
                if run(['git','rev-parse','HEAD'],dest)!=commit:raise ValueError('checkout mismatch')
                data[s['id']]['status']='fetched_not_tested';save(lock,data)
            print(s['id'],commit,data[s['id']]['status'])
        except (ValueError,OSError,subprocess.SubprocessError) as e:
            failures.append(s['id'])
            print('BLOCKED',s['id'],str(e),getattr(e,'stderr','')[:800] if getattr(e,'stderr',None) else '',file=sys.stderr)
    print('resolved file (not production lock):',lock)
    return 1 if failures else 0
if __name__=='__main__':
    try:sys.exit(main())
    except (KeyError,ValueError,OSError) as e: print('ERROR',e,file=sys.stderr);sys.exit(1)
