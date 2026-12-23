import os,sys,pathlib,tempfile,subprocess,time,socket
from playwright.sync_api import sync_playwright
import httpx
with tempfile.TemporaryDirectory() as tmp:
 with socket.socket() as s:s.bind(("127.0.0.1",0));port=s.getsockname()[1]
 url=f"http://127.0.0.1:{port}";log=open(pathlib.Path(tmp)/"server.log","w+")
 proc=subprocess.Popen([sys.executable,"launch.py","--no-browser","--port",str(port)],env={**os.environ,"FILMFORGE_DATA":str(pathlib.Path(tmp)/"data")},stdout=log,stderr=log)
 try:
  for _ in range(100):
   try:
    if httpx.get(url+"/api/v1/health",timeout=1,trust_env=False).status_code==200:break
   except:pass
   time.sleep(.3)
  with sync_playwright() as p:
   browser=p.chromium.launch(executable_path=os.environ.get("FILMFORGE_CHROMIUM_PATH") or None,args=["--no-sandbox","--disable-gpu"])
   ctx=browser.new_context(viewport={"width":1440,"height":1000},accept_downloads=True);page=ctx.new_page();errors=[];page.on("pageerror",lambda e:errors.append(str(e)))
   page.goto(url);page.get_by_role("button",name="体验示例工程").first.click()
   for i in range(4):
    page.locator(".shot-select").nth(i).click();page.locator(".inspector input[aria-label='镜头时长']").fill("1");page.locator(".inspector input[aria-label='镜头时长']").press("Tab")
   page.wait_for_timeout(600)
   page.get_by_role("button",name="预览和导出",exact=True).click();page.locator(".export-inspector select").first.select_option("480");page.get_by_role("button",name="导出视频",exact=True).click();page.get_by_text("视频文件已生成").wait_for(timeout=60000)
   with page.expect_download() as d:page.get_by_role("link",name="下载视频").click()
   d.value.save_as(str(pathlib.Path(tmp)/"test.mp4"));print("PASS real front-end -> persistent queue -> worker -> MP4 download", (pathlib.Path(tmp)/"test.mp4").stat().st_size)
   page.get_by_role("button",name="任务中心").click();page.get_by_text("视频导出",exact=True).wait_for();assert page.get_by_text("下载结果").count()
   print("PASS persistent job center")
   page.reload();page.get_by_role("button",name="我的作品").click();page.get_by_text("海岸尽头的光",exact=True).first.wait_for();print("PASS project survives reload")
   other=ctx.new_page();other.goto(url);other.get_by_role("button",name="开始创作").wait_for()
   # Both load same authoritative revision. One edits, then the second attempts stale save.
   page.get_by_role("button",name="创作首页").click();page.locator("textarea").first.fill("并发窗口甲");page.get_by_role("button",name="开始创作").click();page.wait_for_timeout(800)
   other.locator("textarea").first.fill("并发窗口乙");other.get_by_role("button",name="开始创作").click();other.get_by_text("保存失败，请备份").wait_for(timeout=10000)
   assert other.get_by_role("button",name="下载冲突草稿").count()
   stored=httpx.get(url+"/api/v1/workspace",trust_env=False).json()["state"];titles=[p["title"] for p in stored["projects"]]
   assert "并发窗口甲" in titles and "并发窗口乙" not in titles
   print("PASS two real tabs: durable first edit, stale edit explicitly rejected and draft offered")
   assert not errors,errors;print("PASS no uncaught JS exceptions")
   browser.close()
 finally:
  proc.terminate();proc.wait(timeout=15);log.seek(0);print(log.read()[-3000:]);log.close()
