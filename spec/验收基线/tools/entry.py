"""Lightweight clean-spec delivery verifier and packet reader; NOT a development or acceptance gate."""
import argparse, csv, hashlib, json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PKG_ROOT = ROOT.parent
sys.path.insert(0, str(ROOT / 'review'))
from build_plan import build, digest

def get(path): return json.loads((ROOT / path).read_text(encoding='utf-8'))
def get_pkg(path): return json.loads((PKG_ROOT / path).read_text(encoding='utf-8'))
def need(ok, msg):
 if not ok: raise ValueError(msg)
def sha(path): return hashlib.sha256(path.read_bytes()).hexdigest()

def verify():
 rows = (PKG_ROOT / 'MANIFEST.sha256').read_text(encoding='utf-8').splitlines()
 seen = set()
 for row in rows:
  h, name = row.split('  ', 1); p = (PKG_ROOT / name).resolve()
  need(p.is_relative_to(PKG_ROOT) and p.is_file() and name not in seen, 'missing/unsafe/duplicate ' + name)
  need(sha(p) == h, 'hash mismatch ' + name)
  seen.add(name)
 actual = {p.relative_to(PKG_ROOT).as_posix() for p in PKG_ROOT.rglob('*') if p.is_file() and '__pycache__' not in p.parts and p.name != 'MANIFEST.sha256'}
 need(seen == actual, 'manifest coverage mismatch ' + str(sorted(seen ^ actual)[:10]))
 body = (PKG_ROOT / '施工总则.md').read_text(encoding='utf-8')
 need(re.findall(r'^## (R\d\d)｜', body, re.M) == [f'R{i:02d}' for i in range(1, 26)], 'section omission/order')
 need(body.rstrip().endswith('END-UNIFIED-R25'), 'missing end marker')
 idx = get_pkg('规范/资料索引.json')
 for key in ('must_read', 'machine_records', 'visual_inspect_once', 'work_packets'):
  for path in idx[key]: need(path in seen, 'index missing ' + path)
 need(len(idx['visual_inspect_once']) == 6, 'six design images required')
 need(len(idx['work_packets']) == 47, '47 work packets required')
 plan = build()
 need(plan == get('review/combined_plan.json'), 'stale combined plan')
 need(digest(plan) == (ROOT / 'review/trusted_plan_digest.txt').read_text(encoding='utf-8').strip(), 'stale plan digest')
 f = get('baseline_snapshot/features.json') + get('spec/overlay_features.json')
 need(len(f) == 584 and sum(x['scope'] == 'conditional' for x in f) == 12, 'feature scope')
 print(json.dumps({'scope': 'clean-spec delivery integrity and coverage only; NOT platform acceptance', 'files': len(seen), 'sections': 25, 'visual_refs': 6, **plan['counts'], 'plan_sha256': digest(plan)}, ensure_ascii=False, indent=2))

def packet(pid, feature_id=None):
 p = PKG_ROOT / '工包' / f'{pid}.json'
 need(p.is_file(), 'unknown packet')
 data = json.loads(p.read_text(encoding='utf-8'))
 if feature_id is not None:
  fs = [x for x in data['features'] if x['id'] == feature_id]
  need(bool(fs), 'feature not in packet')
  data['features'] = fs
 print(json.dumps(data, ensure_ascii=False, indent=2))

if __name__ == '__main__':
 a = argparse.ArgumentParser(); a.add_argument('action', choices=['verify', 'packet']); a.add_argument('id', nargs='?'); a.add_argument('--feature'); x = a.parse_args()
 try:
  if x.action == 'verify': need(x.id is None and x.feature is None, 'verify takes no packet or feature'); verify()
  else: need(x.id is not None, 'packet requires ID'); packet(x.id, x.feature)
 except (ValueError, KeyError, OSError, StopIteration) as e: print('ERROR:', e, file=sys.stderr); sys.exit(2)
