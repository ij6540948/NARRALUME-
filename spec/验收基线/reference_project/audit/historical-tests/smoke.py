import os, threading, pathlib
pathlib.Path(".qa").mkdir(exist_ok=True)
from playwright.sync_api import sync_playwright
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from functools import partial
s=ThreadingHTTPServer(('127.0.0.1',0),partial(SimpleHTTPRequestHandler,directory='dist')); threading.Thread(target=s.serve_forever,daemon=True).start()
with sync_playwright() as p:
 b=p.chromium.launch(executable_path=os.environ.get('FILMFORGE_CHROMIUM_PATH') or None,args=['--no-sandbox','--disable-gpu','--autoplay-policy=no-user-gesture-required'])
 page=b.new_page(viewport={'width':1440,'height':1000},device_scale_factor=1,accept_downloads=True)
 errors=[];page.on('pageerror',lambda e: errors.append(str(e)))
 page.goto('http://127.0.0.1:'+str(s.server_port));page.get_by_role('button',name='体验示例工程').first.click()
 page.locator('.shot-card').first.wait_for()
 assert page.locator('.shot-card').count()==4
 print('PASS: sample 4 shots')
 print('inputs',page.locator('.inspector input').evaluate_all('(es)=>es.map(e=>({type:e.type,label:e.getAttribute("aria-label"),placeholder:e.placeholder,value:e.value}))'))
 print('buttons in inspector',page.locator('.inspector button').all_text_contents())
 for i in range(4):
  page.locator('.shot-select').nth(i).click()
  n=page.locator('.inspector input[type=number]')
  if n.count(): n.fill('1');n.press('Tab')
  else:
   for times in range(3):page.locator('.inspector button').filter(has_text='−').click()
 assert '00:04' in page.locator('body').inner_text()
 page.locator('.inspector input').first.fill('测试镜头')
 page.locator('.inspector input').first.press('Tab')
 page.get_by_role('button',name='下一步：剪辑与声音').click()
 page.wait_for_timeout(500)
 page.screenshot(path='.qa/edit.png',full_page=True)
 print('EDIT BUTTONS',page.get_by_role('button').all_text_contents())
 page.get_by_role('button',name='播放视频预览').click()
 page.wait_for_timeout(650)
 assert float(page.locator('input[aria-label="播放进度"]').input_value())>0
 page.get_by_role('button',name='暂停',exact=True).click()
 print('PASS: playback')
 page.get_by_role('button',name='预览和导出',exact=True).click()
 page.locator('.export-inspector select').first.select_option('480')
 page.get_by_role('button',name='导出视频',exact=True).click()
 page.get_by_text('视频文件已生成').wait_for(timeout=25000)
 with page.expect_download() as d: page.get_by_role('link',name='下载视频').click()
 d.value.save_as('.qa/test.webm')
 print('PASS: real WebM',os.path.getsize('.qa/test.webm'))
 with page.expect_download() as d:page.get_by_role('button',name='备份工程',exact=True).click()
 d.value.save_as('.qa/backup.json')
 print('PASS: backup')
 page.reload();page.get_by_role('button',name='海岸尽头的光',exact=True).first.click();assert page.get_by_text('测试镜头').count()>0
 print('PASS: persistence reload')
 page.get_by_role('button',name='更换').first.click()
 page.get_by_role('button',name='从电脑导入').click()
 page.locator('input[type=file]').first.set_input_files('src/assets/coast-contact-sheet.png')
 page.get_by_text('已导入 1 个素材。').wait_for()
 assert page.get_by_text('coast-contact-sheet.png').count()>0
 print('PASS: blob import')
 page.get_by_role('button',name='我的作品').click()
 page.locator('input[type=file]').nth(1).set_input_files('.qa/backup.json')
 page.get_by_text('工程和素材已恢复。').wait_for()
 print('PASS: backup restore')
 page.get_by_role('button',name='本地设置').click()
 page.get_by_role('button',name='测试并连接').click()
 page.get_by_text('未能连接实际控制服务。').wait_for(timeout=20000)
 print('PASS: disconnected controller is not falsely online')
 print('PAGE ERRORS',errors);assert not errors
 page.goto('http://127.0.0.1:'+str(s.server_port));page.set_viewport_size({'width':390,'height':844});page.wait_for_timeout(500)
 print('mobile overflow',page.evaluate('({scroll:document.documentElement.scrollWidth,width:innerWidth})'))
 b.close()
