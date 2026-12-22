"""Operator-controlled approval receipts. Not a sandbox; ACL/network/CI protection is mandatory.
Keys never go to the agent. This tool must run under the independent verifier identity.
HMAC guards against unauthenticated fabricated receipts; it does not prove the verifier's evidence is true.
"""
import hashlib,hmac,json
from pathlib import Path
from datetime import datetime,timezone
def ck(c,m):
    if not c: raise ValueError(m)
def canonical(x):return json.dumps(x,sort_keys=True,separators=(',',':'),ensure_ascii=False,allow_nan=False).encode()
def digest(x):return hashlib.sha256(canonical(x)).hexdigest()
def sign(payload,key):
    ck(isinstance(key,bytes) and len(key)>=32,'key must be >=32 bytes')
    return {'payload':payload,'hmac':hmac.new(key,canonical(payload),hashlib.sha256).hexdigest()}
def check_signed(r,key):
    ck(len(key)>=32,'invalid verifier key')
    payload=r['payload']; ck(hmac.compare_digest(r['hmac'],sign(payload,key)['hmac']),'bad receipt signature');return payload
def validate_receipts(packets,receipts,key,baseline_digest,candidate_commit,*,final=False):
    """All receipts bound to exact final candidate in final mode. Partial mode requires same commit too;
    user-controlled verifier may re-run all prerequisite regression checks on each new candidate."""
    by={p['id']:p for p in packets};ck(bool(by) and len(by)==len(packets),'empty or duplicate packet plan')
    seen={};expected_ids=set(by)
    for receipt in receipts:
        p=check_signed(receipt,key)
        id=p['packet'];ck(id in expected_ids and id not in seen,'bad packet identity')
        ck(p['baseline_digest']==baseline_digest and p['candidate_commit']==candidate_commit,'stale or foreign receipt')
        ck(p['status']=='PASS' and p['origin']=='independent_verifier','no verified pass')
        ck(set(p['features'])==set(by[id]['features']) and len(p['features'])==len(set(p['features'])),'feature set mismatch')
        ck(set(p['prerequisite_receipts'])==set(by[id]['depends_on']),'prerequisite set mismatch')
        for d in by[id]['depends_on']:
            ck(d in seen and p['prerequisite_receipts'][d]==seen[d],'prerequisite was not approved or changed')
        ck(isinstance(p['evidence_digest'],str) and len(p['evidence_digest'])==64 and all(x in '0123456789abcdef' for x in p['evidence_digest']),'invalid evidence digest')
        ck(p['reviewer'] and p['reviewed_at'],'review missing')
        ck(datetime.fromisoformat(p['reviewed_at'].replace('Z','+00:00')).tzinfo is not None,'review timezone missing')
        seen[id]=digest(receipt)
    if final:ck(set(seen)==expected_ids,'final packets incomplete')
    return [p['id'] for p in packets if p['id'] not in seen and set(p['depends_on'])<=set(seen)]
