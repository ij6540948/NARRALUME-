import csv,json
from pathlib import Path
from build_plan import ROOT,load,contract_id
# Explicit overlay linkage by original contract arrays (0-based indices), not whole-packet blanket mapping.
# For platform policy/operations features with no API, purpose is independent audit only.
mapping={
'X00-01':[], 'X00-02':[], 'X00-03':[], 'X00-04':['o48','v0'],'X00-05':['o14','v4'],
'X01-01':['v0','v2','v3','o20','o28'],'X01-02':['v0','v1','o18','o20'],'X01-03':['v1','v2','v3','o21'],'X01-04':['v1','o15','o20'],'X01-05':['v0','o20','o27','o28'],'X01-06':['o10','o11','o12','o20'],'X01-07':['v1','o14','o18'],'X01-08':['v0','o48','o29'],
'X02-01':['v4','v5','v6','v7'],'X02-02':['v4','v5','o14'],'X02-03':['v5','v6','v7'],'X02-04':['v8','v9','v10'],'X02-05':['v8','v9','o37'],'X02-06':['v4','v8','v9'],'X02-07':['v8','v9'],'X02-08':['v5','v8','v10'],'X02-09':['v4','v8','v9','v10'],
'X03-01':['v11','l0','l1','v13'],'X03-02':['v11','v12','l0','l1'],'X03-03':['v13','v14'],'X03-04':['v13','v14'],'X03-05':['v12','v14'],'X03-06':['v12','l2'],'X03-07':['v12','v14','v8'],'X03-08':['v11','l1','v15','o8','o11'],
'X04-01':['v15','o11','o13'],'X04-02':['v16','v17','l3'],'X04-03':['v16','v17','l3'],'X04-04':['v16','v17','l3'],'X04-05':['v16','v17','l3'],'X04-06':['v16','v17','v18','l4'],'X04-07':['v18','l4','l5','o33'],'X04-08':['v18','l4','l5'],'X04-09':['v16','v17','l3'],
'X05-01':['v19','l6','l7'],'X05-02':['v19','l6','l7','v14'],'X05-03':['v19','l6','l7'],'X05-04':['v19','l6','l7','o30'],'X05-05':['l6','l7','v20'],'X05-06':['l5','l7','o46'],'X05-07':['v20','l6','l7'],
'X06-01':['v21','v22','l8','o41','o42','o43'],'X06-02':['v21','v22','l8'],'X06-03':['v22','l8','l9','o31','o32'],'X06-04':['v22','l8','l9','o21','o28'],'X06-05':['l9','o33','o34','o35'],'X06-06':['l9','o36'],'X06-07':['v24','l10','l8'],'X06-08':['v23','l11','v13'],'X06-09':['l8','l9','o29','o43','o44','o46'],
'X07-01':['o2','o4','o8'],'X07-02':['o3','v11','v15','v21'],'X07-03':['v12','v14','v17','l3'],'X07-04':['o5','o39','o40','v21','v22','l8'],'X07-05':['v0','v4','v9'],'X07-06':['v24','l8','l9','l10','o33','o34'],'X07-07':['o14','v0','v4','v9'],
'X08-01':['v0','o48','o28'],'X08-02':['v24','l10'],'X08-03':['v0','v1','o48'],'X08-04':['v22','l9','v24','l10'],'X08-05':['o1','o5','o20','o28','v5','v7','v10','l8'],'X08-06':[]
}
def build_trace():
 tables={'o':load('baseline_snapshot/contracts.json')['endpoints'],'v':load('spec/overlay_contracts.json')['endpoints'],'l':load('specialist/lifecycle_contracts.json')['contracts']}
 fs=load('spec/overlay_features.json');assert set(mapping)=={x['id'] for x in fs}
 with (ROOT/'specialist/68项源码及验收追踪.csv').open(encoding='utf-8-sig') as f: trace={r['id']:r for r in csv.DictReader(f)}
 rows=[]
 for f in fs:
  refs=[contract_id(tables[r[0]][int(r[1:])]) for r in mapping[f['id']]]
  assert len(refs)==len(set(refs))
  rows.append({'id':f['id'],'owner':f['packet'],'acceptance':f['acceptance'],'test_id':f['test_id'],'source_ids':trace[f['id']]['source_ids'].split(),'source_entry':trace[f['id']]['source_entry'],'contract_ids':refs,'non_api_evidence':not refs,'real_test':trace[f['id']]['required_reality_test'],'runtime':'PENDING'})
 return rows
if __name__=='__main__':
 (ROOT/'review/overlay_trace.json').write_text(json.dumps(build_trace(),ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
