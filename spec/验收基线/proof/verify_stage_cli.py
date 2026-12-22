import argparse,json,sys
from pathlib import Path
from stage_guard import validate_receipts,digest
p=argparse.ArgumentParser();p.add_argument('--trusted-plan',type=Path,required=True);p.add_argument('--receipts',type=Path,required=True);p.add_argument('--key-file',type=Path,required=True);p.add_argument('--commit',required=True);p.add_argument('--final',action='store_true')
a=p.parse_args()
try:
    if a.final:raise ValueError('legacy receipt CLI cannot approve final release; use tools/verify_combined.ps1 and review/release_guard.py')
    plan=json.loads(a.trusted_plan.read_text());rs=json.loads(a.receipts.read_text())
    print(json.dumps({'ready':validate_receipts(plan,rs,a.key_file.read_bytes(),digest(plan),a.commit,final=a.final),'scope':'receipt integrity and order only'},ensure_ascii=False))
except (ValueError,KeyError,TypeError,OSError) as e:print('BLOCKED:',e,file=sys.stderr);sys.exit(3)
