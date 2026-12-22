"""Executable reference slices only: deterministic market data and FFmpeg media evidence.
No model, provider, GPU, user production or platform connection is simulated as passed.
Use existing engine bindings in the real platform; this script is a verification harness.
"""
from pathlib import Path
from datetime import datetime, timezone
from fractions import Fraction
import hashlib, json, math, re, subprocess
def require(ok,msg):
    if not ok: raise ValueError(msg)
def sha(p):
    with Path(p).open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
def utc(s):
    d=datetime.fromisoformat(s.replace('Z','+00:00')); require(d.tzinfo is not None,'timezone required'); return d.astimezone(timezone.utc)
def observe(records):
    """Immutable unique observations; validate rights, timestamps, null metrics; no inferred audience."""
    seen={}; identity={}
    for r in records:
        key=(r['platform'],r['source_id'],utc(r['observed_at']))
        require(utc(r['published_at'])<=key[2],'publication after observation')
        require(r['source_receipt'] and r['collection_scope'] and r['metric_definition'],'provenance required')
        require(r['audience_region'] is None or bool(r['audience_evidence']),'audience claim without evidence')
        require(r['market'] and r['language'] and r['category'],'cohort incomplete')
        require(all(v is None or (type(v) is int and v>=0) for v in r['metrics'].values()),'invalid metric')
        i=key[:2]; immutable=(r['published_at'],r['collection_scope'],r['metric_definition'],r['market'],r['language'],r['category'],r.get('media_hash'))
        require(i not in identity or identity[i]==immutable,'immutable source attributes conflict')
        identity[i]=immutable
        if key in seen: require(seen[key]==r,'conflicting duplicate snapshot')
        else: seen[key]=r
    return list(seen.values())
def rank(records,as_of,min_sample=3):
    """Cohort view growth per hour; no mixing metric definitions, paid/organic or regions.
    Sample frequency: compare newest observations with lagged observation within 6–48 h.
    Stronger production thresholds are operator-frozen in the specialist plan.
    """
    require(type(min_sample) is int and min_sample>=3,'minimum sample must be at least 3')
    now=utc(as_of); groups={}
    for r in observe(records):
        if utc(r['observed_at'])<=now: groups.setdefault((r['platform'],r['source_id']),[]).append(r)
    cohorts={}
    for id,obs in groups.items():
        obs=sorted(obs,key=lambda e:utc(e['observed_at'])); last=obs[-1]
        age=(now-utc(last['published_at'])).total_seconds()/3600
        require(age>=0,'negative age')
        if (now-utc(last['observed_at'])).total_seconds()>48*3600: continue
        lag=[r for r in obs[:-1] if 6 <= (utc(last['observed_at'])-utc(r['observed_at'])).total_seconds()/3600 <= 48]
        rate=None
        if lag:
            prev=min(lag,key=lambda r: abs((utc(last['observed_at'])-utc(r['observed_at'])).total_seconds()/3600-24))
            v0,v1=prev['metrics'].get('views'),last['metrics'].get('views')
            if v0 is not None and v1 is not None and v1>=v0: rate=(v1-v0)/((utc(last['observed_at'])-utc(prev['observed_at'])).total_seconds()/3600)
        k=(last['platform'],last['collection_scope'],last['metric_definition'],last['market'],last['language'],last['category'],int(age//24))
        cohorts.setdefault(k,[]).append({'id':list(id),'growth_per_hour':rate,'media_hash':last.get('media_hash')})
    out=[]
    for k,items in sorted(cohorts.items()):
        # Duplicated footage is not separate evidence; choose deterministic representative by ID.
        unique=[]; hashes=set()
        for i in sorted(items,key=lambda x:(x['growth_per_hour'] is None,x['id'])):
            h=i['media_hash']
            if h and h in hashes: continue
            if h: hashes.add(h)
            unique.append(i)
        eligible=[i for i in unique if i['growth_per_hour'] is not None]
        values=[i['growth_per_hour'] for i in eligible]
        qualified=len(values)>=min_sample and len(values)/len(unique)>=.70
        for i in unique:
            v=i['growth_per_hour']
            i['percentile']=((sum(w<v for w in values)+.5*sum(w==v for w in values))/len(values)) if qualified and v is not None else None
        out.append({'cohort':list(k),'n_unique':len(unique),'n_metric':len(values),'coverage':len(values)/len(unique),'status':'ranked_sample_only' if qualified else 'insufficient_sample','rows':unique})
    return out
def run(cmd,timeout=120):
    return subprocess.run(cmd,capture_output=True,text=True,check=True,timeout=timeout)
def probe(p):
    return json.loads(run(['ffprobe','-v','error','-show_streams','-show_format','-of','json',str(p)]).stdout)
def scan(p):
    media=probe(p); vs=next(s for s in media['streams'] if s['codec_type']=='video')
    frames=json.loads(run(['ffprobe','-v','error','-select_streams','v:0','-show_frames','-show_entries','frame=best_effort_timestamp,pkt_duration,duration','-of','json',str(p)]).stdout)['frames']
    ticks=[int(f['best_effort_timestamp']) for f in frames]
    require(ticks and ticks==sorted(set(ticks)),'nonmonotonic/missing video timestamp')
    tb=Fraction(vs['time_base'])
    duration=frames[-1].get('duration') or frames[-1].get('pkt_duration')
    require(duration is not None and int(duration)>0,'last frame duration unknown')
    result=run(['ffmpeg','-hide_banner','-nostdin','-copyts','-i',str(p),'-map','0:v:0','-vf',"format=rgb24,select='gt(scene,0.3)',showinfo",'-an','-f','null','-'])
    # showinfo emits exact ticks at its declared input timebase, not a guessed FPS.
    timebases=re.findall(r'config in time_base:\s*(\d+/\d+)',result.stderr)
    require(timebases and len(set(timebases))==1,'ambiguous detector clock')
    dtb=Fraction(timebases[0]); cut_times=[Fraction(int(x))*dtb for x in re.findall(r'\bn:\s*\d+\s+pts:\s*(-?\d+)\s+pts_time:',result.stderr)]
    cuts=[]
    for t in cut_times:
        k=t/tb; require(k.denominator==1 and int(k) in ticks,'detector cut not source frame'); cuts.append(int(k))
    end=ticks[-1]+int(duration); bounds=sorted(set([ticks[0],*cuts,end]))
    shots=[{'start_tick':a,'end_tick':b} for a,b in zip(bounds,bounds[1:])]
    audio=any(s['codec_type']=='audio' for s in media['streams'])
    quiet=[]
    if audio:
        ar=run(['ffmpeg','-hide_banner','-nostdin','-i',str(p),'-map','0:a:0','-af','silencedetect=noise=-35dB:d=0.2','-vn','-f','null','-'])
        quiet=[{'kind':kind,'seconds':float(x)} for kind,x in re.findall(r'silence_(start|end):\s*(-?[\d.]+)',ar.stderr)]
    return {'sha256':sha(p),'timebase':str(tb),'origin_tick':ticks[0],'end_tick':end,'frame_count':len(ticks),'shots':shots,'audio_present':audio,'silence_events':quiet,'semantic_status':'NOT_RUN','engine':'FFmpeg RGB24 select scene + ffprobe PTS + silencedetect'}
def validate_analysis(a):
    """Semantic guard for imported analysis artifacts, not a semantic AI."""
    require(re.fullmatch('[0-9a-f]{64}',a['source_sha256']) is not None and Fraction(a['timebase'])>0 and type(a['origin_tick']) is int and type(a['end_tick']) is int and a['end_tick']>a['origin_tick'],'reference identity/clock missing')
    t=a['origin_tick']
    for s in a['shots']:
        require(type(s['start_tick']) is int and type(s['end_tick']) is int and s['start_tick']==t and s['end_tick']>t,'shot gap/overlap or backward time')
        t=s['end_tick']
    require(t==a['end_tick'],'shot track does not cover source')
    for e in a['evidence']:
        require(type(e['start_tick']) is int and type(e['end_tick']) is int and a['origin_tick']<=e['start_tick']<e['end_tick']<=a['end_tick'],'evidence out of range')
        require(e['kind'] in ('observed','inferred','unknown') and e['source_sha256']==a['source_sha256'],'bad evidence provenance')
        require(e['kind']=='unknown' or e['text'].strip(),'empty evidence')
        require(e['kind']!='unknown' or e['confidence'] is None,'unknown cannot carry confidence')
        require(e['kind']=='unknown' or (type(e['confidence']) in (float,int) and math.isfinite(e['confidence']) and 0<=e['confidence']<=1),'confidence invalid')
        require(e['field'] not in ('original_prompt','original_seed','exact_lens_mm') or e['kind']=='unknown' or e.get('documented_source'),'unrecoverable parameter asserted')
    return True
def downstream(graph,changed):
    require(changed in graph,'unknown changed node')
    for deps in graph.values():require(set(deps)<=set(graph),'unknown dependency')
    todo=set(graph);done=set()
    while todo:
        ready={x for x in todo if set(graph[x])<=done};require(ready,'DAG cycle');todo-=ready;done|=ready
    affected={changed}
    while True:
        more={k for k,v in graph.items() if affected.intersection(v)}-affected
        if not more:return affected
        affected|=more
def preview_variants(base,factors,limit,seconds_per_variant,max_seconds):
    import itertools
    require(type(limit)is int and 0<limit<=10000 and type(seconds_per_variant) in (int,float) and math.isfinite(seconds_per_variant) and seconds_per_variant>0,'bad budget')
    require(type(max_seconds) in (int,float) and math.isfinite(max_seconds) and max_seconds>0,'invalid seconds cap')
    count=1
    require(seconds_per_variant<=max_seconds,'single variant exceeds budget')
    for k,values in factors.items():
        require(k in base and isinstance(values,list) and len(values)>0,'unknown/empty factor')
        require(len({json.dumps(x,sort_keys=True,allow_nan=False) for x in values})==len(values),'duplicate factor value')
        count*=len(values)
        require(count<=limit and count*seconds_per_variant<=max_seconds,'variant budget exceeded')
    json.dumps(base,sort_keys=True,allow_nan=False)
    return [dict(base,**dict(zip(factors,v))) for v in itertools.product(*factors.values())]
