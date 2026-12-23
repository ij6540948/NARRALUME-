import threading, os, pathlib, subprocess
pathlib.Path(".qa").mkdir(exist_ok=True)
subprocess.run(["ffmpeg","-y","-v","error","-f","lavfi","-i","testsrc2=size=320x180:rate=24","-t","2","-c:v","libvpx","-an",".qa/clip.webm"],check=True)
subprocess.run(["ffmpeg","-y","-v","error","-f","lavfi","-i","sine=frequency=440:sample_rate=48000","-t","2",".qa/tone.wav"],check=True)
from playwright.sync_api import sync_playwright
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from functools import partial
s=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory='dist')); threading.Thread(target=s.serve_forever,daemon=True).start()
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.environ.get('FILMFORGE_CHROMIUM_PATH') or None,args=['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required'])
 page=b.new_page(viewport={'width':1920,'height':1080},accept_downloads=True);errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 page.goto('http://127.0.0.1:'+str(s.server_port))
 page.get_by_role('button',name='体验示例工程').first.click()
 page.locator('.shot-select').first.click()
 page.get_by_role('button',name='更换').first.click()
 page.get_by_role('button',name='从电脑导入').click()
 page.locator('input[type=file]').first.set_input_files('.qa/clip.webm')
 page.get_by_text('已导入 1 个素材。').wait_for()
 for i in range(4):
  page.locator('.shot-select').nth(i).click()
  page.locator('.inspector input[aria-label="镜头时长"]').fill('1');page.locator('.inspector input[aria-label="镜头时长"]').press('Tab')
 page.get_by_role('button',name='剪辑与声音',exact=True).click()
 page.get_by_role('button',name='导入音频').click()
 page.get_by_role('button',name='从电脑导入').click()
 page.locator('input[type=file]').first.set_input_files('.qa/tone.wav')
 page.get_by_text('已导入 1 个素材。').wait_for()
 page.get_by_role('button',name='预览和导出',exact=True).click()
 page.locator('.export-inspector select').first.select_option('480')
 page.get_by_role('button',name='导出视频',exact=True).click();page.get_by_text('视频文件已生成').wait_for(timeout=25000)
 with page.expect_download() as d:page.get_by_role('link',name='下载视频').click()
 d.value.save_as('.qa/test-audio.webm')
 assert os.path.getsize('.qa/test-audio.webm')>10000
 print('PASS: imported video + background audio export')
 page.get_by_role('button',name='创作首页').click()
 page.locator('textarea').first.fill('自己的产品故事')
 page.get_by_role('button',name='开始创作').click()
 assert page.locator('.shot-card').count()==4
 assert '4 个镜头还没有画面' in page.locator('body').inner_text()
 page.get_by_role('button',name='预览和导出').click()
 assert page.get_by_role('button',name='导出视频',exact=True).is_disabled()
 print('PASS: new project cannot falsely export blank media')
 page.get_by_role('button',name='AI 辅助').click()
 assert page.get_by_text('连接本地 AI 导演').count()==1
 print('PASS: AI requires actual connection; page errors:',errors);assert not errors
 b.close()
