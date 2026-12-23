"""Reconcile all original feature IDs; no untested claim becomes release PASS."""
import csv,json,pathlib,re,collections
root=pathlib.Path(__file__).resolve().parents[1]
features=json.loads((root/"baseline/spec/features.json").read_text())
contracts=json.loads((root/"baseline/spec/contracts.json").read_text())["endpoints"]
# Map only concrete implemented paths. A partial verification is NOT a completed requirements gate.
groups=[
("功能子集实测","src/main.jsx;src/storage.js;services/controller.py","workspace;local-assets;projects/{pid}/exports","React;SQLite;FastAPI","audit/real-browser.log","操作流程、工程持久化与 MP4 下载已测；不等于专业编辑器全部验收",["A01-01","A02-01","A02-03","A03-01","A03-02","A10-07","A10-08","A10-09","A10-10","A10-15","A11-01","A11-05","A11-06","A11-18","A21-02","A21-10","A21-11","A21-16","A29-12","A29-14"]),
("功能子集实测","services/controller.py;services/worker.py;services/media.py","jobs;workers/{wid}/lease;workers/{wid}/jobs/{jid}/commit;assets/{id}/content","FFmpeg;SQLite;HTTPX","audit/real-backend.log; audit/media-quality.log","真实CPU MP4/H264/AAC、素材探测、源声与任务重启测试；未覆盖全部格式、质量或GPU",["A11-03","A12-10","A12-21","A16-02","A16-03","A16-08","A16-10","A16-11","A18-01","A18-13","A22-03","A22-11","A22-13","A23-01","A23-04","A24-04","A24-06","A24-07","A28-05","A29-05","A30-01"]),
("功能子集实测","services/controller.py;src/storage.js","workspace CAS;worker lease;commit;cancel","SQLite;FastAPI","audit/lease-guard.log; audit/real-browser.log","冲突保护、租约过期fencing、取消无假成功；同机协议层，非六GPU压测",["A18-03","A22-05","A22-06","A22-07","A22-08","A24-08","A26-02","A26-07","A26-09","A26-10"]),
("功能子集实测","services/backup.py;services/controller.py","workspace/revisions; CLI backup/restore","SQLite backup API; SHA256","audit/backup-guard.log","一致快照、校验恢复与防覆盖已测；完整大型项目迁移未验收",["A02-09","A19-16","A24-09","A26-16"]),
("已有实现未完整专项验证","src/main.jsx;src/model.js;src/styles.css;src/storage.js","workspace; assets","React;Canvas;FastAPI","audit/unit.log","有基础工作台实现，专业体验/边界条件需专项验收",["A01-02","A01-08","A02-02","A02-04","A02-05","A02-07","A02-08","A03-03","A03-04","A03-07","A03-11","A03-16","A08-16","A11-02","A11-10","A11-17","A11-19","A15-12","A21-01","A21-03","A21-07","A21-08","A21-09","A21-12","A21-13","A21-15","A21-17","A21-18","A21-21","A21-22","A29-01","A29-02","A29-06","A29-10","A29-11"]),
("真实适配代码 / GPU未验证","services/worker.py;src/api.js;src/main.jsx","capabilities; jobs; workers/lease; assets/content","ComfyUI API prompt/history/view","audit/real-backend.log (仅缺引擎拒绝)","需要已安装模型和审核过的API图绑定；没有生成真图/真视频证据",["A04-01","A04-09","A04-10","A04-11","A04-12","A06-01","A06-13","A06-14","A06-15","A06-16","A06-17","A10-14","A14-07","A14-10","A18-07","A18-11","A19-04","A27-04","A27-09"]),
("真实适配代码 / 模型未验证","services/controller.py;services/worker.py;src/main.jsx;src/api.js","agent/sessions;messages;plans/preview;apply;runs","llama-server;ComfyUI;FFmpeg","audit/real-backend.log (仅无LLM拒绝)","有结构化计划、审批、持久化生成→渲染调度；尚无实机LLM或GPU闭环，复杂DAG/暂停局部重跑未实现",["A10-01","A10-02","A10-04","A10-05","A10-06","A10-13","A14-01","A14-11","A14-13","A14-14","A14-15","A14-16","A20-02","A20-05","A20-06","A20-07","A20-10","A20-12","A20-21","A20-23","A20-28","A20-29","A21-04","A21-05","A21-06","A29-08","A29-13"]),
("部署脚本 / 实机未验证","launch.py;deployment/windows/setup.ps1;deployment/windows/worker.ps1;services/worker.py","workers/heartbeat;lease;commit;cluster","Windows Python venv;TLS;FFmpeg;ComfyUI","audit/lease-guard.log (同机协议)","Windows及6卡、10Gb LAN、量化模型无实测；未实现全离线依赖或自动模型部署",["A19-01","A19-02","A19-03","A19-05","A19-08","A19-15","A22-09","A22-12","A22-15","A26-08","A30-03","A30-08"]),
("文件交付 / 终审未通过","audit/review_matrix.py;MANIFEST.sha256;docs/真实验收报告.md","无","Python zipfile;SHA256","audit/feature-audit.csv; audit/api-audit.csv","全516项登记与缺口保留；最终发布阻断；未补齐全部实际功能",["A30-09","A30-11","A30-12","A30-13","A30-14"])
]
mapped={}
for status,code,api,engine,evidence,note,ids in groups:
 for id in ids:
  assert id not in mapped,id;mapped[id]=(status,code,api,engine,evidence,note)
assert set(mapped)<=set(f["id"] for f in features)
output=[]
for f in features:
 status,code,api,eng,ev,note=mapped.get(f["id"],("未实现或无验收证据","","","","","原需求完整保留；无可核实的对应运行时实现或证据，不得通过"))
 if f["scope"]!="required" and f["id"] not in mapped:status="条件项未处置"
 output.append({"id":f["id"],"name":f["name"],"priority":f["priority"],"scope":f["scope"],"packet":f["packet"],"baseline_sources":";".join(f["primary_sources"]),"baseline_acceptance":f["acceptance"],"status":status,"actual_code":code,"actual_api":api,"actual_engine":eng,"evidence":ev,"gap":note,"release_gate":"BLOCKED"})
with (root/"audit/feature-audit.csv").open("w",encoding="utf-8-sig",newline="") as f:
 w=csv.DictWriter(f,fieldnames=output[0].keys());w.writeheader();w.writerows(output)
assert len(output)==516 and len(set(x["id"] for x in output))==516
def norm(path):return re.sub(r"\{[^}]+\}","{}",path.removeprefix("/api/v1"))
actual={(m.upper(),norm(p)):(p,fn) for m,p,fn in re.findall(r'@app\.(get|post|put|delete|patch)\("([^"]+)"\)\s*\n(?:async )?def (\w+)',(root/"services/controller.py").read_text())}
rows=[]
for c in contracts:
 a=actual.get((c["method"],norm(c["path"])))
 rows.append({"method":c["method"],"baseline_path":c["path"],"owner":c["owner"],"baseline_output":c["output"],"actual_path":a[0] if a else "","function":a[1] if a else "","status":"存在执行代码；完整合同未认证" if a else "缺失或改用非等价扩展接口","gate":"BLOCKED"})
with (root/"audit/api-audit.csv").open("w",encoding="utf-8-sig",newline="") as f:
 w=csv.DictWriter(f,fieldnames=rows[0].keys());w.writeheader();w.writerows(rows)
summary={"release":"BLOCKED","original_features":len(output),"status_counts":dict(collections.Counter(x["status"] for x in output)),"original_contracts":len(rows),"matching_route_shapes":sum(bool(x["actual_path"]) for x in rows),"added_routes":len(actual),"final_feature_gate_passed":0,"reason":"真实六GPU和模型未在此环境验证；多轨剪辑、完整功能及合同仍缺失"}
(root/"audit/release-review.json").write_text(json.dumps(summary,ensure_ascii=False,indent=2))
print(json.dumps(summary,ensure_ascii=False,indent=2))
