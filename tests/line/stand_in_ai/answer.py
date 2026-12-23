"""替身 AI 客户端：按官方客户端的输入输出格式收发，只会审片，别的一律说没登录。标题是“重拍”的片子，没照它意见改过的镜头都说不行。"""
import json
import sys

sys.stdin.reconfigure(encoding="utf-8")
sys.stdout.reconfigure(encoding="utf-8")
asked = sys.stdin.read()
if "stream-json" not in sys.argv or not asked.startswith('{"type": "user"'):
    sys.exit("没有登录")
content = json.loads(asked)["message"]["content"]
pictures, words = [c for c in content if c["type"] == "image"], content[-1]["text"]
start = words.index('{"title"')
context = json.JSONDecoder().raw_decode(words[start:])[0]
assert len(pictures) == len(context["shots"]), "每个镜头都要有一张图"
bad = lambda s: context["title"] == "重拍" and "靠岸" not in s["prompt"]  # noqa: E731
shots = [{"number": s["number"], "handling": "必须重新生成" if bad(s) else "裁切避让", "why": "船没有动" if bad(s) else "片尾有点抖", "prompt": "雾里的船慢慢靠岸，船头朝着镜头" if bad(s) else "", "references": []} for s in context["shots"]]
print(json.dumps({"type": "result", "result": json.dumps({"overall": "雾气好，船不动。", "shots": shots}, ensure_ascii=False)}, ensure_ascii=False))
