import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, expect, test, type APIRequestContext, type Page } from '@playwright/test';

/** 对着真主控逐页操作：每一项都要有真实结果（数据变了、文件拿到了），不只看页面上有没有字。 */
const ROOT = path.resolve(__dirname, '../..');
const SHOTS_DIR = path.join(ROOT, 'test-results/visual-audit');
const TECH_WORDS = [/\bCFG\b/i, /\bSampler\b/i, /\bDenoise\b/i, /LoRA/i, /ComfyUI/i, /JSON/i, /localhost/i, /sageattn/i, /NVFP4/i, /GGUF/i, /undefined|NaN|\[object/];

let projectId = '';

async function upload(request: APIRequestContext, file: string, mime: string, project?: string): Promise<string> {
  const raw = readFileSync(file);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const up = await (await request.post('/api/v1/assets/uploads', { data: { sha256, size: raw.length, media_type: mime, filename: path.basename(file) } })).json();
  await request.put(`/api/v1/assets/uploads/${up.upload_id}/chunks/0`, { data: raw });
  return (await (await request.post(`/api/v1/assets/uploads/${up.upload_id}/commit`, { data: { sha256, project_id: project, rights_basis: 'owned' } })).json()).id;
}

const still = (name: string, color: string) => {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, name);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=320x180`, '-frames:v', '1', file]);
  return file;
};
const clip = (name: string, hue: string) => {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, name);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=d=15:s=640x360:r=24,hue=h=${hue}`, '-f', 'lavfi', '-i', 'sine=d=15', '-pix_fmt', 'yuv420p', '-g', '12', '-shortest', file]);
  return file;
};

/** 新手引导只在第一次打开时出现，这里当作已经看过；引导本身另有一条检查。 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem('narralume.tour.seen', 'yes'));
});

/** 方法库自带的样例《渡口》：十个镜头，前两个配上真视频。 */
test.beforeAll(async ({ request }) => {
  await expect.poll(async () => (await (await request.get('/api/v1/health')).json()).orchestrator.connected, { timeout: 40_000 }).toBe(true); // 调度连上了再开始
  const skills = path.join(ROOT, 'vendor/shuohao-skills/skills');
  const up = path.join(skills, 'novel-storyboard/references/test-fixtures/upstream');
  const read = (p: string) => readFileSync(p, 'utf-8');
  projectId = (await (await request.post('/api/v1/projects', { data: { title: '渡口', prompt: '雾里的渡口' } })).json()).id;
  const imported = await request.post(`/api/v1/projects/${projectId}/director/import`, {
    data: {
      production_type: 'drama',
      files: {
        story: read(path.join(skills, 'novel-characters/examples/渡口.txt')),
        outline: read(path.join(up, '渡口-outline.json')),
        characters: read(path.join(up, '渡口-cast.json')),
        art: read(path.join(up, '渡口-art.json')),
        script: read(path.join(up, '渡口-script.json')),
        storyboard: read(path.join(skills, 'novel-storyboard/examples/渡口-storyboard.json')),
      },
    },
  });
  expect(imported.ok(), await imported.text()).toBeTruthy();
  const { shots } = (await imported.json()).project;
  for (const [i, hue] of ['0', '120'].entries()) {
    const asset = await upload(request, clip(`镜头${i + 1}.mp4`, hue), 'video/mp4', projectId);
    expect((await request.post(`/api/v1/projects/${projectId}/shots/${shots[i].id}/media`, { data: { asset_id: asset } })).ok()).toBeTruthy();
  }
});

type Track = { id: string; clips: Array<{ id: string; timeline_start_frame: number; timeline_duration_frames: number; transform?: { fill?: boolean } }> };
const tracksOf = async (page: Page): Promise<Track[]> => (await (await page.request.get(`/api/v1/projects/${projectId}`)).json()).timeline_data.tracks;
const videoClips = async (page: Page) => (await tracksOf(page)).find((t) => t.id === 'V1')!.clips;
const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test('每一页：只有一个品牌标志、没有技术词、不横向溢出、没有报错，并留下截图', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const pages: Array<[string, string]> = [
    ['/', '01-首页'],
    [`/projects/${projectId}/guided`, '02-引导制作'],
    [`/projects/${projectId}/assisted`, '03-AI辅助'],
    [`/projects/${projectId}/manual`, '04-专业剪辑'],
    [`/projects/${projectId}/auto`, '05-自动成片'],
    ['/projects', '06-项目'],
    ['/media', '07-灵感雷达'],
    ['/media?at=library', '08-我的素材'],
    ['/media?at=production', '09-生产'],
    ['/settings', '10-设置'],
    ['/studio', '11-工作台'],
    ['/media?at=cast', '12-造型室'],
    ['/settings?at=stages', '13-各环节'],
    [`/projects/${projectId}/sound`, '14-声音'],
  ];
  for (const [route, name] of pages) {
    await page.goto(route);
    await expect(page.locator('header').first()).toContainText('叙光');
    await expect(page.locator('main')).not.toBeEmpty();
    await page.waitForTimeout(1200);
    expect(await page.locator('header a[href="/"] svg').count(), name).toBe(1);
    const text = await page.locator('body').innerText();
    for (const word of TECH_WORDS) expect(text, `${name} 出现了 ${word}`).not.toMatch(word);
    expect(await fits(page), `${name} 横向溢出`).toBeTruthy();
    await page.screenshot({ path: path.join(SHOTS_DIR, `${name}.png`) });
  }
  expect(errors).toEqual([]);
});

test('深浅两套外观可切换，刷新后还在', async ({ page }) => {
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await page.goto('/');
  await expect.poll(background).toBe('rgb(23, 24, 27)');
  await page.getByTestId('account-menu').click();
  await page.getByTestId('theme-light').click();
  await page.reload();
  await expect.poll(background).toBe('rgb(242, 244, 248)');
  await page.screenshot({ path: path.join(SHOTS_DIR, '00-首页浅色.png') });
});

test('写一句话就能开项目，四种做法共用同一个项目', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('home-prompt-input').fill('雨夜港口的旧书店重逢');
  await page.getByTestId('home-start-button').click();
  await page.waitForURL(/\/projects\/[^/]+/);
  const id = page.url().match(/projects\/([^/?#]+)/)![1];
  for (const mode of ['AI 辅助', '专业手动', '自动成片', '引导制作']) {
    await page.getByRole('tab', { name: mode, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${id}`));
  }
  expect((await (await page.request.get(`/api/v1/projects/${id}`)).json()).prompt).toBe('雨夜港口的旧书店重逢');
});

test('引导制作五步都能进，每一步内容不同', async ({ page }) => {
  await page.goto(`/projects/${projectId}/guided`);
  const seen = new Set<string>();
  for (const n of [1, 2, 3, 4, 5]) {
    await page.getByTestId(`guided-step-${n}`).click();
    await expect(page.getByTestId(`guided-step-${n}`)).toHaveAttribute('aria-current', 'step');
    seen.add(await page.locator('main').innerText());
  }
  expect(seen.size).toBe(5);
});

test('剪辑：完整剪辑器带着镜头和字幕打开，切一刀、撤销都存回项目', async ({ page }) => {
  await page.goto(`/projects/${projectId}/manual`);
  const editor = page.frameLocator('iframe');
  const before = (await videoClips(page)).length;
  const clips = editor.locator('[data-timeline-clip]');
  await expect(clips.first()).toBeVisible({ timeout: 40_000 });
  await editor.locator('[data-timeline-clip][data-clip-kind="video"]').first().click();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('s');
  await expect.poll(async () => (await videoClips(page)).length, { timeout: 20_000 }).toBe(before + 1);
  await page.keyboard.press('Control+z');
  await expect.poll(async () => (await videoClips(page)).length, { timeout: 20_000 }).toBe(before);
});

test('导出：字幕和工程包真能拿到文件，缺画面时说清楚', async ({ page }) => {
  await page.goto(`/projects/${projectId}/guided`);
  await page.getByTestId('topbar-export-btn').click();
  await expect(page.getByTestId('commercial-export-modal')).toBeVisible();
  await page.getByTestId('export-opt-h264_standard').click(); // 默认勾着，先去掉
  for (const id of ['srt', 'vtt', 'package']) {
    await page.getByTestId(`export-opt-${id}`).click();
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-confirm-btn').click()]);
    const content = readFileSync(await file.path());
    if (id === 'package') expect(content.subarray(0, 2).toString()).toBe('PK');
    else expect(content.toString('utf-8')).toContain('-->');
    if (id === 'vtt') expect(content.toString('utf-8')).toContain('WEBVTT');
    await page.getByTestId(`export-opt-${id}`).click();
  }
  for (const id of ['h264_standard', 'webm_vp9', 'png']) await page.getByTestId(`export-opt-${id}`).click();
  await page.getByRole('button', { name: '9:16' }).click();
  await page.getByTestId('export-confirm-btn').click();
  await expect(page.getByTestId('export-status').locator('li')).toHaveCount(1); // 六样都卡在同一个原因上，只说一遍
  await expect(page.getByTestId('export-status')).toContainText('都没导出来');
  await page.screenshot({ path: path.join(SHOTS_DIR, '40-导出.png') });
  await expect(page.locator('body')).toContainText('还没有画面');
});

test('成片配别的语言：先听出台词，再选几种语言几个画幅，每种一个文件', async ({ page, request }) => {
  const id = 'film-maker';
  const { pairing_code } = await (await request.get('/api/v1/pairing/code')).json();
  const { worker_token } = await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code, worker_public_id: id, nonce: '1' } })).json();
  const headers = { Authorization: `Bearer ${worker_token}` };
  await request.post('/api/v1/workers/register', { headers, data: { worker_id: id, hardware: { pool: 'cpu', gpu_name: 'cpu', gpu_uuid: id, vram_bytes: 0 } } });
  for (const task_type of ['render.final', 'asr.transcribe', 'variant.subtitle']) await request.post('/api/v3/cluster/qualifications', { headers, data: { device_uuid: id, pool: 'cpu', task_type, model_lock: 'default', evidence_hash: 'd'.repeat(64) } });
  const film = (await (await request.post('/api/v1/projects', { data: { title: '两种字幕' } })).json()).id;
  const handIn = async (kind: string, file: string, mime: string) => {
    const mine = async () => (await (await request.get(`/api/v1/jobs?project_id=${film}`)).json()).items.find((j: { kind: string }) => j.kind === kind);
    await expect.poll(mine).toBeTruthy();
    const job = (await mine()).id;
    const lease = await (await request.post(`/api/v1/workers/${id}/lease`, { headers, data: { job_id: job } })).json();
    const done = await request.post(`/api/v1/workers/${id}/jobs/${job}/commit`, { headers, data: { attempt_id: lease.attempt_id, fence: lease.fence, output_asset_ids: [await upload(request, file, mime, film)], metrics: { worker_id: id } } });
    expect(done.ok(), await done.text()).toBe(true);
  };
  const { project } = await (await request.post(`/api/v1/projects/${film}/commands`, { data: { command: 'add_shot', payload: { title: '开场', prompt: '渡口' } } })).json();
  await request.post(`/api/v1/projects/${film}/shots/${project.shots[0].id}/media`, { data: { asset_id: await upload(request, clip('配字幕的.mp4', '40'), 'video/mp4', film) } });
  const order = await request.post(`/api/v1/projects/${film}/exports`, { data: { format: 'mp4' } });
  expect(order.ok(), await order.text()).toBe(true);
  await handIn('render.final', clip('配字幕的成片.mp4', '80'), 'video/mp4');

  await page.goto(`/projects/${film}/guided`);
  await page.getByTestId('topbar-export-btn').click();
  await page.getByRole('button', { name: '先听出台词' }).click();
  await page.getByTestId('touchup-go').click();
  const words = path.join(SHOTS_DIR, '台词.json');
  writeFileSync(words, JSON.stringify({ segments: [{ start: 0, end: 2, text: '船来了' }, { start: 2, end: 4, text: '走吧' }] }));
  await handIn('asr.transcribe', words, 'application/json');

  await page.goto(`/projects/${film}/guided`);
  await page.getByTestId('topbar-export-btn').click();
  await page.getByTestId('export-opt-h264_standard').click(); // 只要字幕版，不再合成一遍
  const pick = page.getByTestId('export-subtitled');
  for (const name of ['英语', '日语']) await pick.getByRole('button', { name, exact: true }).click();
  await page.getByTestId('commercial-export-modal').getByRole('button', { name: '9:16' }).click();
  await page.getByTestId('export-confirm-btn').click();
  await expect(page.getByTestId('export-status').locator('li')).toHaveCount(4);
  await expect(page.getByTestId('export-status')).toContainText('英语字幕 9:16');
  const waiting = async () => (await (await request.get(`/api/v1/jobs?project_id=${film}`)).json()).items.filter((j: { kind: string; params: { srt?: string } }) => j.kind === 'variant.subtitle' && j.params.srt?.includes('Stand-in line 2')).length;
  await expect.poll(waiting, { timeout: 30_000 }).toBe(4); // 四个任务都拿到了译文
  await handIn('variant.subtitle', clip('字幕版.mp4', '200'), 'video/mp4');
  await expect(page.getByTestId('export-status').getByRole('button', { name: '保存到电脑' })).toHaveCount(1, { timeout: 15_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, '64-成片配字幕.png') });
});

test('镜头按多清楚生成：设置里定默认，每部片子能选，单个镜头再改', async ({ page, request }) => {
  const pick = async (name: string, to: RegExp) => {
    await page.getByRole('combobox', { name, exact: true }).click();
    await page.getByRole('option', { name: to }).click();
  };
  await page.goto('/settings?at=defaults');
  await pick('默认镜头清晰度', /^720p/);
  await expect.poll(async () => (await (await request.get('/api/v1/platform/preferences')).json()).defaults.shot_size).toBe('720p');
  const made = await (await request.post('/api/v1/projects', { data: { title: '清晰度' } })).json();
  expect(made.settings.shot_size).toBe('720p');
  await pick('默认镜头清晰度', /^480p/); // 改回来，不影响别的检查
  const film = async () => (await request.get(`/api/v1/projects/${projectId}`)).json();
  await page.goto(`/projects/${projectId}/auto`);
  await pick('镜头清晰度', /^1080p/);
  await expect.poll(async () => (await film()).settings.shot_size).toBe('1080p');
  await page.screenshot({ path: path.join(SHOTS_DIR, '65-镜头清晰度.png') });
  await pick('镜头清晰度', /^480p/);
  await page.goto(`/projects/${projectId}/assisted`);
  await pick('这个镜头的清晰度', /^720p/);
  await expect.poll(async () => (await film()).shots[0].camera.size).toBe('720p');
  await page.screenshot({ path: path.join(SHOTS_DIR, '66-单个镜头清晰度.png') });
  await pick('这个镜头的清晰度', /照全片/);
  await expect.poll(async () => (await film()).shots[0].camera.size).toBeUndefined();
});

test('前后接得上：请 AI 查一遍，照着改，自己定的留住，总时长对齐', async ({ page, request }) => {
  const id = (await (await request.post('/api/v1/projects', { data: { title: '场记', settings: { duration_seconds: 20 } } })).json()).id;
  for (const title of ['靠岸', '离岸']) await request.post(`/api/v1/projects/${id}/commands`, { data: { command: 'add_shot', payload: { title, prompt: `船夫${title}` } } });
  const film = async () => (await request.get(`/api/v1/projects/${id}`)).json();
  await page.goto(`/projects/${id}/assisted`);
  await page.getByTestId('ai-right-tab-match').click();
  const panel = page.getByTestId('continuity');
  await panel.getByTestId('continuity-ask').click();
  await expect(panel.getByTestId('conflict')).toContainText('第 2 个镜头', { timeout: 20_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, '67-前后接不接得上.png') });
  await panel.getByTestId('conflict').getByRole('button', { name: '照这个改' }).click();
  await expect(panel.getByTestId('conflict')).toHaveCount(0);
  expect((await film()).shots[1].prompt).toContain('灰蓑衣');
  const first = panel.getByTestId('shot-states').first();
  await first.locator('summary').click();
  await first.getByLabel('什么样子').fill('黑斗篷');
  await first.getByRole('button', { name: '存下来' }).click();
  await expect(first).toContainText('你定的');
  await panel.getByRole('button', { name: '对齐时长' }).click();
  await panel.getByRole('button', { name: '照这个改' }).click();
  await expect(panel.getByTestId('fit-length')).toContainText('镜头加起来 00:20，算上转场和声音是 00:20，定好的是 00:20', { timeout: 20_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, '68-时长对齐.png') });
});

test('AI 辅助：选镜头、看角色、看版本', async ({ page }) => {
  await page.goto(`/projects/${projectId}/assisted`);
  await expect(page.getByTestId('shot-video')).toBeVisible();
  const seen = new Set<string>();
  for (const tab of await page.locator('[data-testid^="ai-right-tab-"]').all()) {
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    seen.add(await page.locator('main aside').last().innerText());
  }
  expect(seen.size).toBe(4);
});

test('素材：上传后马上出现，能看大图、能逐镜拆解；没有电脑干活时如实说在等', async ({ page }) => {
  await page.goto('/media?at=library');
  await page.getByTestId('assets-upload').setInputFiles(clip('我的素材.mp4', '240'));
  const card = page.getByRole('button', { name: '打开 我的素材.mp4' });
  await expect(card).toBeVisible();
  await card.click();
  await expect(page.getByRole('button', { name: '存到电脑' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('checkbox', { name: '选中 我的素材.mp4' }).click();
  await page.getByRole('button', { name: '逐镜拆解' }).click();
  await expect(page.getByRole('button', { name: '回到灵感' })).toBeVisible();
  await expect(page.locator('body')).toContainText(/等|排队/);
});

test('素材库：贴标签、收藏、改名、列表，删掉能撤回', async ({ page }) => {
  await page.goto('/media?at=library');
  await page.getByTestId('assets-upload').setInputFiles(clip('码头空镜.mp4', '320'));
  await page.getByRole('checkbox', { name: '选中 码头空镜.mp4' }).click();
  await page.getByTestId('asset-tag').click();
  await page.getByLabel('贴什么标签').fill('空镜');
  await page.keyboard.press('Enter');
  await page.getByRole('group', { name: '标签' }).getByRole('button', { name: '空镜' }).click();
  await expect(page.getByTestId('asset-card')).toHaveCount(1);
  await page.getByTestId('asset-card').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '改名' }).click();
  await page.getByLabel('新名字').fill('清晨码头.mp4');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: '打开 清晨码头.mp4' })).toBeVisible();
  await page.getByRole('button', { name: '列表' }).click();
  await expect(page.getByTestId('asset-wall')).toContainText('空镜');
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS_DIR, '19-素材列表.png') });
  await page.getByRole('checkbox', { name: '选中 清晨码头.mp4' }).check();
  await page.getByTestId('asset-trash').click();
  await expect(page.getByRole('button', { name: '打开 清晨码头.mp4' })).toHaveCount(0);
  await page.getByRole('button', { name: '撤回' }).click();
  await expect(page.getByRole('button', { name: '打开 清晨码头.mp4' })).toBeVisible();
  await page.getByRole('button', { name: '网格' }).click();
});

test('素材多了也好找：AI 建议标签点头才贴，放进集合，几个条件一起找', async ({ page }) => {
  await page.goto('/media?at=library');
  await page.getByTestId('assets-upload').setInputFiles(clip('渡口外景.mp4', '260'));
  await page.getByRole('checkbox', { name: '选中 渡口外景.mp4' }).click();
  await page.getByTestId('asset-suggest').click();
  const box = page.getByTestId('suggested');
  await expect(box.getByRole('button', { name: /江南/ })).toHaveAttribute('aria-pressed', 'false');
  await box.getByRole('button', { name: '空镜' }).click();
  await page.screenshot({ path: path.join(SHOTS_DIR, '46-AI贴标签.png') });
  await box.getByRole('button', { name: '贴上' }).click();
  const tags = page.getByRole('group', { name: '标签' });
  await expect(tags.getByRole('button', { name: '码头' })).toBeVisible();
  await expect(tags.getByRole('button', { name: '江南' })).toHaveCount(0);

  await page.getByRole('checkbox', { name: '选中 渡口外景.mp4' }).click();
  await page.getByTestId('asset-collect').click();
  await page.getByLabel('新集合的名字').fill('开场备选');
  await page.keyboard.press('Enter');
  const shelf = page.getByRole('group', { name: '集合' });
  await shelf.getByRole('button', { name: /开场备选/ }).click();
  await expect(page.getByTestId('asset-card')).toHaveCount(1);
  await page.getByRole('button', { name: /^来源/ }).click();
  await page.getByRole('button', { name: '处理过的' }).click();
  await expect(page.getByText('没有找到这样的素材')).toBeVisible();
  await page.getByRole('button', { name: '清掉条件' }).click();
  await expect(page.getByTestId('asset-card')).toHaveCount(1);
  await page.screenshot({ path: path.join(SHOTS_DIR, '46-素材集合.png') });
  await shelf.getByRole('button', { name: /开场备选/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '拆掉集合' }).click();
  await expect(shelf).toHaveCount(0);
  await expect(page.getByRole('button', { name: '打开 渡口外景.mp4' })).toBeVisible();
});

test('处理素材：挑一种、只填它要的、排上队，结果就在旁边', async ({ page }) => {
  await page.goto('/media?at=library');
  await page.getByTestId('assets-upload').setInputFiles(clip('要处理的.mp4', '200'));
  await page.getByRole('checkbox', { name: '选中 要处理的.mp4' }).click();
  await page.getByTestId('asset-touchup').click();
  const box = page.getByTestId('touchup');
  await expect(box.getByTestId('tool-previz')).toBeVisible();
  await expect(box.getByTestId('tool-cutout')).toHaveCount(0);
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SHOTS_DIR, '20-处理素材.png') });
  await box.getByTestId('tool-say_edit').click();
  await expect(box.getByTestId('touchup-go')).toBeDisabled();
  await box.getByTestId('touchup-text').fill('把右边停着的红车去掉');
  await page.screenshot({ path: path.join(SHOTS_DIR, '21-处理素材-填写.png') });
  await box.getByTestId('touchup-go').click();
  await expect(box.getByTestId('touchup-result')).toContainText('说一句话改视频');
  await page.screenshot({ path: path.join(SHOTS_DIR, '22-处理素材-排队.png') });
});

test('素材剪成片子：选剪法，剪辑台自带的 AI 剪辑真把素材放上时间线，刷新不重剪', async ({ page, request }) => {
  await page.goto('/media?at=library');
  await page.getByTestId('assets-upload').setInputFiles(clip('要剪的.mp4', '300'));
  await page.getByRole('checkbox', { name: '选中 要剪的.mp4' }).click();
  await page.getByTestId('asset-rough').click();
  const box = page.getByTestId('rough-cut');
  await box.getByRole('button', { name: /混剪/ }).click();
  await box.getByLabel('想剪成什么样').fill('留三秒就行');
  await page.screenshot({ path: path.join(SHOTS_DIR, '60-剪成片子.png') });
  await box.getByTestId('rough-go').click();
  await expect(page).toHaveURL(/\/manual\?cut=1/);
  const made = page.url().match(/projects\/([^/]+)/)![1];
  const editor = page.frameLocator('[data-testid=editor-frame]');
  await expect(editor.locator('[data-timeline-clip]')).toHaveCount(1, { timeout: 45_000 }); // 只认时间线上真有的片段，不认 AI 说了什么
  await page.screenshot({ path: path.join(SHOTS_DIR, '61-剪辑台剪好.png') });
  const kept = async () => (await (await request.get(`/api/v1/projects/${made}/timeline`)).json()).tracks.flatMap((t: Track) => t.clips).length;
  await expect.poll(kept, { timeout: 15_000 }).toBeGreaterThan(0); // 存回了主控
  const count = await kept();
  await page.reload();
  await expect(editor.locator('[data-timeline-clip]')).toHaveCount(1, { timeout: 30_000 });
  expect(await kept()).toBe(count);
});

test('发布到平台：没账号先扫码，没选好发不出去，发之前再确认一次', async ({ page, request }) => {
  const { pairing_code } = await (await request.get('/api/v1/pairing/code')).json();
  const id = 'publisher';
  const { worker_token } = await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code, worker_public_id: id, nonce: '1' } })).json();
  const headers = { Authorization: `Bearer ${worker_token}` };
  await request.post('/api/v1/workers/register', { headers, data: { worker_id: id, hardware: { pool: 'cpu', gpu_name: 'cpu', gpu_uuid: id, vram_bytes: 0 } } });
  await request.post('/api/v3/cluster/qualifications', { headers, data: { device_uuid: id, pool: 'cpu', task_type: 'publish.video', model_lock: 'default', evidence_hash: 'd'.repeat(64) } });
  await page.goto('/media?at=library');
  await page.getByTestId('assets-upload').setInputFiles(clip('要发布的.mp4', '260'));
  await page.getByRole('img', { name: '要发布的.mp4' }).or(page.getByText('要发布的.mp4')).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '发布到平台' }).click();
  const box = page.getByTestId('publish-modal');
  await expect(box.getByTestId('publish-go')).toBeDisabled();
  await box.getByLabel('标题').fill('雾里的渡口');
  await box.getByTestId('take-cover').click();
  await expect(box.getByRole('img', { name: '封面' })).toBeVisible();
  await box.getByRole('button', { name: /加账号/ }).click();
  await page.getByRole('button', { name: '抖音' }).click();
  await box.getByLabel('账号叫什么').fill('叙光短剧');
  await box.getByRole('button', { name: '去扫码' }).click();
  await expect(box.getByTestId('account-douyin')).toContainText('正在取二维码');
  await expect(box.getByTestId('publish-go')).toBeDisabled();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS_DIR, '25-发布到平台.png') });
  // 登录好了：没检查过的视频先拦下，用户说看过了才交出去；这里没有真执行机，不会真发
  const doing = (await (await request.get('/api/v1/jobs?project_id=desk')).json()).items.find((j: { kind: string }) => j.kind === 'publish.video');
  const lease = await (await request.post(`/api/v1/workers/${id}/lease`, { headers, data: { job_id: doing.id } })).json();
  await request.post(`/api/v1/workers/${id}/jobs/${doing.id}/commit`, { headers, data: { attempt_id: lease.attempt_id, fence: lease.fence } });
  await box.getByRole('checkbox', { name: /叙光短剧/ }).check({ timeout: 15_000 });
  await box.getByTestId('publish-go').click();
  await expect(box.getByTestId('publish-summary')).toContainText('现在公开发到 抖音');
  await box.getByTestId('publish-confirm').click();
  await expect(box.getByTestId('publish-summary')).toContainText('没有检查过');
  await page.screenshot({ path: path.join(SHOTS_DIR, '74-没检查过先看一遍.png') });
  await box.getByRole('button', { name: '看过了，还是要发' }).click();
  await expect(box.getByTestId('sent')).toContainText('正在上传');
  await box.getByTestId('publish-go').click();
  await box.getByTestId('publish-confirm').click();
  await expect(box.getByTestId('publish-summary')).toContainText('已经发过抖音');
  await box.getByRole('button', { name: '再看看' }).click();
  // 要开窗口登录的平台：还没指定用哪台电脑，说清楚，不拿别的顶上
  await box.getByRole('button', { name: /加账号/ }).click();
  await page.getByRole('button', { name: 'YouTube' }).click();
  await box.getByLabel('账号叫什么').fill('叙光海外');
  await box.getByRole('button', { name: '打开窗口登录' }).click();
  await expect(page.locator('body')).toContainText('还没有指定用哪台电脑');
  await page.screenshot({ path: path.join(SHOTS_DIR, '62-海外平台登录.png') });
});

test('声音：改对白、给人物定声音要说清来源、配音排上队、音乐换成自己的', async ({ page, request }) => {
  const wav = path.join(SHOTS_DIR, '一段录音.wav');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'aevalsrc=0.4*sin(500*t)*sin(3*t):d=8', wav]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto(`/projects/${projectId}/assisted`);
  await page.getByTestId('ai-sound').click();
  const desk = page.getByTestId('sound-desk');
  await expect(desk.getByTestId('sound-shot')).toHaveCount(10);
  const line = desk.getByTestId('sound-line').first();
  await expect(line.getByLabel('谁说的')).not.toHaveValue('');
  await line.getByLabel('说什么').fill('船来了，都别挤');
  await line.getByLabel('什么语气').fill('扯着嗓子喊');
  await line.getByLabel('什么语气').press('Enter');
  const cue = async () => (await (await request.get(`/api/v1/projects/${projectId}/sound`)).json()).shots.flatMap((s: { lines: object[] }) => s.lines)[0];
  await expect.poll(async () => (await cue()).how).toBe('扯着嗓子喊');

  const voice = desk.getByTestId('sound-voice').first();
  await voice.getByRole('button', { name: /^声音/ }).click();
  await expect(page.locator('label', { hasText: '先选上面一项' })).toBeVisible();
  await page.getByRole('button', { name: '本人已经同意我用' }).click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS_DIR, '27-声音-定声音.png') });
  await page.locator('label', { hasText: '选录音' }).locator('input').setInputFiles(wav);
  await expect(voice).toContainText('本人已经同意我用');

  await desk.getByTestId('sound-music').locator('input[type=file]').setInputFiles(wav);
  await expect(desk.getByTestId('sound-music')).toContainText('一段录音.wav');
  await desk.getByTestId('speak-all').click();
  await expect(desk.getByTestId('speak-all')).toContainText(/正在配 \d+ 句/);
  const jobs = (await (await request.get(`/api/v1/projects/${projectId}/sound`)).json()).shots.flatMap((s: { lines: Array<{ job: { kind: string; input_assets?: string[] } }> }) => s.lines.map((l) => l.job));
  expect(jobs.length && jobs.every((j: { kind: string }) => j.kind === 'audio.tts')).toBeTruthy();
  expect((await tracksOf(page)).find((x) => x.id === 'A2')!.clips).toHaveLength(1);
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(SHOTS_DIR, '26-声音.png') });
});

test('两个本地视频引擎：设置里看各管什么、能装；环节里能指定用哪个', async ({ page, request }) => {
  const { pairing_code } = await (await request.get('/api/v1/pairing/code')).json();
  const id = 'gpu-two-engines';
  const { worker_token } = await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code, worker_public_id: id, nonce: '1' } })).json();
  const live_engines = { comfyui: { installed: true, ready: [['video.generate', 'minimax-h3']], missing: {} }, wangp: { installed: false, ready: [] } };
  const machine = { worker_id: id, capability_manifest: { pool: 'video', role: '出片显卡', live_engines }, hardware: { pool: 'video', gpu_name: 'NVIDIA GeForce RTX 5080', gpu_uuid: id, vram_bytes: 16 * 2 ** 30 } };
  expect((await request.post('/api/v1/workers/register', { headers: { Authorization: `Bearer ${worker_token}` }, data: machine })).ok()).toBe(true);
  await page.goto('/settings?at=models');
  await expect(page.getByTestId('engines')).toContainText('第二引擎');
  await page.getByTestId('engines').getByRole('button', { name: '装上' }).click();
  await expect(page.getByTestId('engines').getByRole('button', { name: '停下' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, '23-两个引擎.png') });
  await page.getByTestId('engines').getByRole('button', { name: '停下' }).click();
  await page.goto('/settings?at=stages');
  await page.getByRole('button', { name: /出镜头|出片|生成镜头/ }).first().click();
  await page.getByTestId('kit-engine-wangp').click();
  await expect(page.getByTestId('kit-engine-wangp')).toHaveAttribute('aria-checked', 'true');
  await page.screenshot({ path: path.join(SHOTS_DIR, '24-指定引擎.png') });
  await page.getByTestId('kit-engine-auto').click();
  await expect(page.getByTestId('kit-engine-auto')).toHaveAttribute('aria-checked', 'true');
  await page.waitForLoadState('networkidle'); // 存完再走，别影响后面的检查
});

test('模型：能关能开，从官方模型库挑一个加进来，再更新和去掉，电脑上的能删', async ({ page, request }) => {
  const { pairing_code } = await (await request.get('/api/v1/pairing/code')).json();
  const id = 'gpu-models';
  const { worker_token } = await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code, worker_public_id: id, nonce: '1' } })).json();
  const recipes = (await (await request.get('/api/v1/models')).json()).items.find((m: { id: string }) => m.id === 'wan-2.2').recipes as string[];
  const live_engines = { comfyui: { installed: true, ready: [['video.generate', 'wan-2.2']], missing: {}, files: Object.fromEntries(recipes.map((r) => [r, [{ folder: 'vae', filename: 'wan_only.safetensors' }]])) } };
  const machine = { worker_id: id, capability_manifest: { pool: 'video', role: '出片显卡', live_engines }, hardware: { pool: 'video', gpu_name: 'NVIDIA GeForce RTX 5070 Ti', gpu_uuid: id, vram_bytes: 16 * 2 ** 30 } };
  expect((await request.post('/api/v1/workers/register', { headers: { Authorization: `Bearer ${worker_token}` }, data: machine })).ok()).toBe(true);
  page.on('dialog', (d) => void d.accept());
  await page.goto('/settings?at=models');
  const onOff = page.getByTestId('model-wan-2.2').getByRole('switch');
  await onOff.click();
  await expect(onOff).toHaveAttribute('aria-checked', 'false');
  await page.reload();
  await expect(onOff).toHaveAttribute('aria-checked', 'false');
  await onOff.click();
  await expect(onOff).toHaveAttribute('aria-checked', 'true');

  await page.getByTestId('open-library').click();
  const library = page.getByTestId('model-library');
  await expect(library.getByTestId('library-item').first()).toBeVisible({ timeout: 40_000 });
  await library.getByLabel('搜模型').fill('图生视频');
  await expect.poll(() => library.locator('img').first().evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0), { timeout: 40_000 }).toBe(true);
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(SHOTS_DIR, '50-官方模型库.png') });
  await library.getByRole('button', { name: /^加上/ }).first().click();
  await expect(library.getByText('已经加了').first()).toBeVisible({ timeout: 40_000 });
  await library.getByLabel('关上').click();

  const mine = page.getByTestId('added-model');
  await expect(mine).toHaveCount(1);
  await mine.getByRole('button', { name: '更新' }).click();
  await expect(page.getByText('已经是最新的')).toBeVisible({ timeout: 40_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, '51-模型开关.png'), fullPage: true });
  await mine.getByRole('button', { name: '去掉' }).click();
  await page.getByTestId('confirm-ok').click();
  await expect(mine).toHaveCount(0);
  const remove = page.getByRole('button', { name: /^删掉 / });
  await remove.first().click();
  await page.getByTestId('confirm-ok').click();
  await expect(page.getByText('正在删模型')).toBeVisible();
  await remove.first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '52-电脑上的模型.png') });
});

test('设置：配对码能换，新项目默认画幅会存下来', async ({ page }) => {
  await page.goto('/settings?at=machines');
  const code = page.getByTestId('settings-pairing-code');
  await expect(code).not.toBeEmpty();
  const old = await code.innerText();
  await page.getByTestId('settings-generate-pair-btn').click();
  await expect(code).not.toHaveText(old);
  await page.getByTestId('settings-defaults').click();
  await page.getByRole('combobox', { name: '画幅' }).click();
  await page.getByRole('option', { name: '9:16' }).click();
  await expect.poll(async () => (await page.request.get('/api/v1/platform/preferences')).text()).toContain('9:16');
});

test('第一次打开有人带着走一遍', async ({ page }) => {
  await page.addInitScript(() => window.localStorage.removeItem('narralume.tour.seen'));
  await page.goto('/');
  await expect(page.getByText('从一句话开始')).toBeVisible();
  await page.getByRole('button', { name: '下一步' }).click();
  await expect(page.getByText('选一种做法', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('选一种做法', { exact: true })).toBeHidden();
});

test('哪一页都能搜：搜到镜头，点了就停在那个镜头上', async ({ page }) => {
  const shot = (await (await page.request.get(`/api/v1/projects/${projectId}`)).json()).shots[2];
  await page.goto('/settings');
  await expect(page.getByTestId('global-search')).toBeVisible();
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder(/搜项目、镜头/).fill(shot.title);
  await page.locator(`[cmdk-item][data-value="${shot.id}"]`).click();
  await page.waitForURL(new RegExp(`shot=${shot.id}`));
  await expect(page.getByRole('button', { name: `第 3 个镜头，${shot.title}` }).first()).toHaveAttribute('aria-current', 'true');
});

test('项目墙：右键复制，多选删除能撤回，网格列表切换不丢选中', async ({ page }) => {
  await page.goto('/projects');
  const cards = page.getByTestId('project-card');
  await cards.filter({ hasText: '渡口' }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '复制一份' }).click();
  await expect(cards.filter({ hasText: '渡口（副本）' })).toHaveCount(1);
  await page.getByRole('checkbox', { name: '选中《渡口（副本）》' }).click();
  await page.getByRole('button', { name: '列表' }).click();
  await expect(page.getByRole('checkbox', { name: '选中《渡口（副本）》' })).toBeChecked();
  await page.getByTestId('trash-chosen').click();
  await expect(cards.filter({ hasText: '渡口（副本）' })).toHaveCount(0);
  await page.getByRole('button', { name: '撤回' }).click();
  await expect(cards.filter({ hasText: '渡口（副本）' })).toHaveCount(1);
});

test('分镜板：按场分组，拖素材换画面，一批删除能撤回，点卡片停在时间线那一刻', async ({ page, request }) => {
  const id = (await (await request.post(`/api/v1/projects/${projectId}/duplicate`, { data: {} })).json()).id;
  const shotsNow = async () => (await (await request.get(`/api/v1/projects/${id}`)).json()).shots as Array<{ id: string; title: string; scene_id: string; preview_url: string | null }>;
  const before = await shotsNow();
  await request.post(`/api/v1/projects/${id}/commands`, { data: { command: 'update_meta', payload: { guided_step: 3 } } });
  await page.goto(`/projects/${id}/guided`);
  const cards = page.getByTestId('shot-card');
  await expect(cards).toHaveCount(before.length);
  await expect(page.getByTestId('scene')).toHaveCount(new Set(before.map((s) => s.scene_id)).size);
  await page.screenshot({ path: path.join(SHOTS_DIR, '16-分镜按场.png') });

  await page.getByTestId('open-tray').click();
  await page.getByRole('radio', { name: '全部素材' }).click();
  await page.getByTestId('tray-item').first().dragTo(cards.nth(2));
  await expect.poll(async () => (await shotsNow())[2].preview_url).toBeTruthy();

  for (const n of [3, 4]) await cards.nth(n).getByRole('checkbox').click({ force: true });
  await page.getByTestId('delete-shots').click();
  await expect(cards).toHaveCount(before.length - 2);
  await page.getByRole('button', { name: '撤回' }).click();
  await expect(cards).toHaveCount(before.length);
  expect((await shotsNow()).map((s) => s.id)).toEqual(before.map((s) => s.id));

  await cards.nth(1).getByRole('button', { name: /^在时间线里看/ }).click();
  await page.waitForURL(new RegExp(`manual\\?shot=${before[1].id}`));
  await expect(page.frameLocator('[data-testid=editor-frame]').locator('body')).toContainText(/00:00:0[1-9]/, { timeout: 30_000 });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: path.join(SHOTS_DIR, '17-停在那个镜头.png') });
});

test('跟导演对话：点名镜头，改动先看差别，逐条采用、不要、撤销；另开对话旧的还在', async ({ page, request }) => {
  const id = (await (await request.post(`/api/v1/projects/${projectId}/duplicate`, { data: {} })).json()).id;
  const shotsNow = async () => (await (await request.get(`/api/v1/projects/${id}`)).json()).shots as Array<{ title: string; duration_frames: number }>;
  const before = await shotsNow();
  await page.goto(`/projects/${id}/assisted`);
  const box = page.getByTestId('ai-chat-input');
  await box.click();
  await page.keyboard.type('把@3');
  await expect(page.getByTestId('mention-list').getByRole('option').first()).toContainText(before[2].title);
  await page.keyboard.press('Enter');
  await page.keyboard.type('压到四秒');
  await page.keyboard.press('Enter');
  const items = page.getByTestId('plan-item');
  await expect(items).toHaveCount(2);
  await expect(page.locator('main aside').last().locator('.mention').first()).toContainText(before[2].title);
  await items.first().getByRole('button', { name: '看差别' }).click();
  await expect(items.first().locator('ins').first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, '19-导演的改动.png') });
  expect((await shotsNow())[2].title).toBe(before[2].title); // 没点采用就什么都不动

  await items.first().getByRole('button', { name: '采用' }).click();
  await expect(items.first()).toHaveAttribute('data-state', 'applied');
  await items.nth(1).getByRole('button', { name: '不要' }).click();
  await expect(items.nth(1)).toHaveAttribute('data-state', 'rejected');
  expect((await shotsNow())[2]).toMatchObject({ title: '船头对望', duration_frames: 96 });
  await items.first().getByRole('button', { name: '撤销这一条' }).click();
  await expect(items.first()).toHaveAttribute('data-state', 'pending');
  expect((await shotsNow())[2]).toMatchObject({ title: before[2].title, duration_frames: before[2].duration_frames });

  await page.getByTestId('new-talk').click();
  await expect(items).toHaveCount(0);
  await box.click();
  await page.keyboard.type('接下来拍什么');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('proposal')).toHaveCount(2);
  await page.screenshot({ path: path.join(SHOTS_DIR, '20-导演的方案.png') });
  await page.getByTestId('ai-apply-proposal-btn').click();
  await expect.poll(async () => (await shotsNow()).length).toBe(before.length + 1);
  await page.getByRole('button', { name: /接下来拍什么/ }).first().click();
  await page.getByRole('button', { name: /压到四秒/ }).first().click();
  await expect(items).toHaveCount(2);
});

/** 合好的那一段真的能放：画面在走，宽高比和配置里写的一样。 */
const playsBeside = async (page: Page, where: string) => {
  const film = page.getByTestId(where).getByLabel('两段并排着放');
  const read = (name: 'currentTime' | 'videoWidth' | 'videoHeight') => film.evaluate((v, key) => (v as HTMLVideoElement)[key], name);
  await film.evaluate((v) => (v as HTMLVideoElement).play());
  await expect.poll(() => read('currentTime')).toBeGreaterThan(0);
  const [wide, high] = JSON.parse(readFileSync(path.join(ROOT, 'config/platform.json'), 'utf-8')).beside.shape;
  expect((await read('videoWidth')) * high).toBe((await read('videoHeight')) * wide);
};

test('前后对比：两版左右并排着放，看好了再换', async ({ page, request }) => {
  const { shots } = await (await request.get(`/api/v1/projects/${projectId}`)).json();
  const asset = await upload(request, clip('第二版.mp4', '240'), 'video/mp4', projectId);
  await request.post(`/api/v1/projects/${projectId}/shots/${shots[1].id}/media`, { data: { asset_id: asset } });
  await page.goto(`/projects/${projectId}/assisted?shot=${shots[1].id}`);
  await page.getByTestId('ai-takes-compare-btn').click();
  await playsBeside(page, 'compare');
  await page.screenshot({ path: path.join(SHOTS_DIR, '18-前后对比.png') });
  await page.getByTestId('use-take').click();
  await expect.poll(async () => (await (await request.get(`/api/v1/projects/${projectId}`)).json()).shots[1].preview_url).not.toContain(asset);
});

test('工作台：不建项目直接出图，几份一起排队，进度就在下面', async ({ page }) => {
  await page.goto('/studio');
  await page.getByTestId('make-text').fill('雨夜的老街，一个撑伞的背影');
  await page.getByRole('button', { name: /^做几份/ }).click();
  await page.getByRole('button', { name: '3 份' }).click();
  await page.keyboard.press('Escape');
  await page.waitForLoadState('networkidle');
  const before = await page.getByTestId('made').count();
  await page.getByTestId('make-go').click();
  await expect(page.getByTestId('made')).toHaveCount(before + 3);
  await page.screenshot({ path: path.join(SHOTS_DIR, '14-工作台排队.png') });
});

test('工作台：几张图按先后连成片，选画风，查怎么做的，左右对比，存成常用做法再填回来', async ({ page, request }) => {
  const pics = [still('连片1.png', 'navy'), still('连片2.png', 'teal'), still('连片3.png', 'olive')];
  const { pairing_code } = await (await request.get('/api/v1/pairing/code')).json();
  const id = 'gpu-maker';
  const { worker_token } = await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code, worker_public_id: id, nonce: '1' } })).json();
  const headers = { Authorization: `Bearer ${worker_token}` };
  await request.post('/api/v1/workers/register', { headers, data: { worker_id: id, hardware: { pool: 'aux_cuda', gpu_name: 'NVIDIA GeForce RTX 3060', gpu_uuid: id, vram_bytes: 12 * 2 ** 30 } } });
  await request.post('/api/v3/cluster/qualifications', { headers, data: { device_uuid: id, pool: 'aux_cuda', task_type: 'image.generate', model_lock: 'default', evidence_hash: '0'.repeat(64) } });

  await page.goto('/studio');
  await page.getByTestId('make-keys').click();
  await page.getByTestId('make-text').fill('镜头一路往前推');
  await expect(page.getByTestId('make-go')).toBeDisabled();
  await page.locator('form[data-tour="make"] input[type=file]').setInputFiles(pics);
  await expect(page.getByRole('button', { name: '第 3 张往前挪' })).toBeVisible();
  const order = () => page.locator('form[data-tour="make"] li img').evaluateAll((all) => all.map((i) => (i as HTMLImageElement).src));
  const before = await order();
  await page.getByRole('button', { name: '第 3 张往前挪' }).click();
  expect(await order()).toEqual([before[0], before[2], before[1]]);
  await page.getByRole('button', { name: /^每段/ }).click();
  await page.getByRole('button', { name: '很长', exact: true }).click();
  await expect(page.getByRole('button', { name: /^每段/ })).toContainText('很长');
  await page.screenshot({ path: path.join(SHOTS_DIR, '53-多图连片.png') });
  await page.getByTestId('make-go').click();
  await expect(page.getByTestId('made').first()).toContainText('镜头一路往前推');

  // 做两张图，由电脑交回来
  await page.getByTestId('make-image').click();
  await page.getByRole('button', { name: /^画风/ }).click();
  await page.getByRole('button', { name: '水墨国画' }).click();
  for (const [i, words] of ['灯塔与海', '灯塔与雪'].entries()) {
    await page.getByTestId('make-text').fill(words);
    const sent = page.waitForResponse((r) => r.url().endsWith('/api/v1/make') && r.request().method() === 'POST');
    await page.getByTestId('make-go').click();
    const job = (await (await sent).json()).items[0].id;
    const lease = await (await request.post(`/api/v1/workers/${id}/lease`, { headers, data: { job_id: job } })).json();
    const asset = await upload(request, still(`灯塔${i}.png`, i ? 'gray' : 'maroon'), 'image/png');
    // 和真执行机一样，报这次用的是配置里哪一条做法
    const used = JSON.parse(readFileSync(path.join(ROOT, 'config/generation_workflows.json'), 'utf-8')).capabilities['image.generate'][0];
    const done = await request.post(`/api/v1/workers/${id}/jobs/${job}/commit`, { headers, data: { attempt_id: lease.attempt_id, fence: lease.fence, output_asset_ids: [asset], metrics: { engine: `comfyui:${used.template}`, model_used: `${used.model}@comfyui`, worker_id: id, workflow_sha: `ab${i}` } } });
    expect(done.ok(), await done.text()).toBe(true);
  }
  await page.reload();
  await page.getByTestId('made').filter({ hasText: '灯塔与雪' }).getByTitle('看是怎么做的').click();
  const how = page.getByTestId('how-made');
  await expect(how.getByTestId('how-rows')).toContainText('水墨国画');
  await expect(how.getByTestId('how-rows')).toContainText('MiniMax H3 出图');
  await page.screenshot({ path: path.join(SHOTS_DIR, '54-怎么做的.png') });
  await how.getByRole('button', { name: '和“灯塔与海”比' }).click();
  await expect(how.getByTestId('differences')).toContainText('灯塔与海');
  await expect(how.getByTestId('differences')).not.toContainText('水墨国画');
  await page.screenshot({ path: path.join(SHOTS_DIR, '55-左右对比.png') });
  await how.getByLabel('常用做法叫什么').fill('水墨灯塔');
  await how.getByRole('button', { name: '存下来' }).click();
  await how.getByLabel('关上').click();
  await page.getByRole('button', { name: /^常用做法/ }).click();
  await page.getByRole('button', { name: '水墨灯塔', exact: true }).click();
  await expect(page.getByTestId('make-text')).toHaveValue('灯塔与雪');
  await expect(page.getByRole('button', { name: /^画风/ })).toContainText('水墨国画');
  await expect(page.getByTestId('drop-choice')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, '56-常用做法.png') });
  await page.getByTestId('made').filter({ hasText: '灯塔与海' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '当参考图' }).click();
  await expect(page.locator('form[data-tour="make"] li img')).toHaveCount(1);
});

test('口播和哼成歌：没给照片或录音开不了工，给了就排上', async ({ page }) => {
  const face = path.join(SHOTS_DIR, '人像.png');
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=360x640', '-frames:v', '1', face]);
  await page.goto('/studio');
  await page.getByTestId('make-talk').click();
  await page.getByTestId('make-text').fill('大家好，今天说说这条渡口的来历。');
  await expect(page.getByTestId('make-go')).toBeDisabled();
  await expect(page.getByRole('button', { name: '先放一张人像照片' })).toBeVisible();
  await page.locator('form[data-tour="make"] input[type=file]').setInputFiles(face);
  await expect(page.getByAltText('参考图')).toBeVisible();
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(SHOTS_DIR, '28-口播.png') });
  await page.getByTestId('make-go').click();
  await expect.poll(async () => (await (await page.request.get('/api/v1/make')).json()).items[0].params.photo).toBeTruthy();
  await page.getByTestId('make-cover').click();
  await expect(page.getByRole('button', { name: '先放一段哼唱或原曲' })).toBeVisible();
});

test('每个环节各存各的提示词：新建、改、恢复旧版、选用，只影响这一部片子', async ({ page }) => {
  await page.goto(`/projects/${projectId}/guided`);
  await page.getByTestId('guided-step-3').click();
  await page.getByTestId('advanced-settings').first().locator('summary').click();
  await page.getByTestId('kit-storyboard').click();
  await page.getByRole('radio', { name: '只这部片子' }).click();
  await page.getByTestId('kit-tab-prompt').click();
  await page.getByTestId('kit-new').click();
  const text = page.getByTestId('kit-text');
  const first = await text.inputValue();
  await text.fill(`${first}多用特写。`);
  await page.getByTestId('kit-save').click();
  await expect(page.getByText('改过的每一版（2）')).toBeVisible();
  await page.getByText('改过的每一版（2）').click();
  await page.getByRole('button', { name: '回到这版' }).click();
  await expect(text).toHaveValue(first);
  await page.getByTestId('kit-use').click();
  await expect(page.getByTestId('kit-use')).toHaveText('不用它了');
  const own = await (await page.request.get(`/api/v1/toolbox/stages/storyboard?project_id=${projectId}`)).json();
  const shared = await (await page.request.get('/api/v1/toolbox/stages/storyboard')).json();
  expect(own.choice.prompt).toBeTruthy();
  expect(shared.choice.prompt).toBeFalsy();
  await page.screenshot({ path: path.join(SHOTS_DIR, '15-分镜的提示词.png') });
});

for (const [width, height] of [
  [1366, 768],
  [1920, 1080],
  [2560, 1440],
  [3840, 2160],
]) {
  test(`${width}×${height} 首页和剪辑页不横向溢出`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const [route, name] of [
      ['/', '首页'],
      [`/projects/${projectId}/manual`, '剪辑页'],
    ]) {
      await page.goto(route);
      await expect(page.locator('main')).not.toBeEmpty();
      await page.waitForTimeout(800);
      expect(await fits(page), name).toBeTruthy();
      await page.screenshot({ path: path.join(SHOTS_DIR, `${name}-${width}.png`) });
    }
  });
}

test('爆款变体：写好几个版本，开做前先告诉要做多少、哪些共用，再一起开做', async ({ page }) => {
  await page.goto('/media?topic=一杯咖啡凭什么卖四十');
  await page.getByTestId('make-write').click();
  await expect(page.getByTestId('variant')).toHaveCount(2, { timeout: 20_000 });
  // 写好自动换一个审稿人打分，照意见改一版，原稿还能换回来
  await expect(page.getByTestId('verdict')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.getByTestId('variant').nth(1)).toContainText('审稿人会先拍这个');
  await page.getByTestId('improve').first().click();
  const fixed = page.getByTestId('variant').first();
  await expect(fixed).toContainText('加了一位被价格劝退的客人', { timeout: 20_000 });
  await page.getByTestId('variant').nth(1).getByText('每一项的分数').click();
  await page.screenshot({ path: path.join(SHOTS_DIR, '42-审稿打分.png') });
  await fixed.getByRole('button', { name: '换回原稿' }).click();
  await expect(fixed.getByLabel('内容')).toHaveValue(/这杯我请/);
  await page.getByTestId('make-together').click();
  const plan = page.getByTestId('batch-plan');
  await expect(plan).toContainText('2 个版本一共要做 5 件', { timeout: 55_000 });
  await expect(plan).toContainText('有 3 件是几个版本共用的');
  await plan.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '27-变体开做前.png') });
  await page.getByTestId('batch-start').click();
  await expect(page.getByTestId('make-studio')).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId('film').filter({ hasText: '八千公里' }).first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, '28-变体在做.png') });
  // 看这一批每个镜头，锁一个，再放开
  await page.getByTestId('batch-shots').first().click();
  await expect(page.getByRole('dialog', { name: '每个镜头' })).toContainText('还没有分好镜头');
  const film = (await page.getByRole('link', { name: '进剪辑' }).getAttribute('href'))!.split('/')[2];
  const added = await page.request.post(`/api/v1/projects/${film}/commands`, { data: { command: 'add_shot', payload: { title: '店里排队的人', prompt: '清晨的咖啡店' } } });
  expect(added.ok(), await added.text()).toBe(true); // 加完不刷新页面，它自己要出来
  const shot = page.getByTestId('batch-shot').first();
  await expect(shot).toContainText('第 1 个镜头', { timeout: 20_000 });
  await shot.getByTestId('lock-shot').click();
  await expect(shot.getByTestId('lock-shot')).toContainText('锁住了');
  await page.screenshot({ path: path.join(SHOTS_DIR, '63-批量镜头.png') });
  await shot.getByTestId('lock-shot').click();
  await expect(shot.getByTestId('lock-shot')).toHaveAttribute('aria-pressed', 'false');
});

test('深拆剧本：贴一段剧本就能拆，看得到正在写、能停，拆完有情绪曲线、为什么火、能学什么', async ({ page }) => {
  await page.goto('/media');
  await page.getByTestId('script-open').click();
  await page.getByTestId('script-text').fill('第一场，会议室。主管把稿子扔回桌上。\n第二场，走廊。她翻出一份旧合同。');
  await page.getByTestId('script-go').click();
  await page.getByTestId('study-script').click();
  await page.getByRole('button', { name: '停下' }).click();
  await expect(page.getByTestId('study-script')).toBeVisible({ timeout: 10_000 });
  await page.getByTestId('study-script').click();
  const study = page.getByTestId('script-study');
  await expect(study).toContainText('借一份旧合同翻盘', { timeout: 20_000 });
  await expect(page.getByTestId('feeling-curve').locator('path.recharts-area-curve')).toBeVisible();
  await expect(study).toContainText('它为什么能火');
  await page.screenshot({ path: path.join(SHOTS_DIR, '41-深拆剧本.png') });
  await study.getByText('只属于它，不能照搬').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '41-深拆剧本-下半.png') });
});

test('总导演：每一关说了什么、退给谁都看得见，退回几次能调', async ({ page, request }) => {
  test.setTimeout(90_000);
  const id = (
    await (
      await request.post('/api/v1/projects', {
        data: {
          title: '把关',
          prompt: '灯塔看守人等一条船',
          settings: { confirm_storyboard_before_generate: false, auto_music: false, auto_review: false, chief_rounds: 1 },
        },
      })
    ).json()
  ).id as string;
  const added = await (await request.post(`/api/v1/projects/${id}/commands`, { data: { command: 'add_shot', payload: { title: '守望灯塔', prompt: '灯塔看守人等一条船' } } })).json();
  const shotId = added.project.shots[0].id as string;
  const sourceClip = clip('把关源片.mp4', '40');
  const sourceAssetId = await upload(request, sourceClip, 'video/mp4', id);
  expect((await request.post(`/api/v1/projects/${id}/shots/${shotId}/media`, { data: { asset_id: sourceAssetId } })).ok()).toBeTruthy();

  // Pair & register a real CPU worker that leases and commits render.final + quality.technical via Temporal so ProductionWorkflow executes real chief_check
  const workerId = 'chief-cpu-worker';
  const { pairing_code } = await (await request.get('/api/v1/pairing/code')).json();
  const { worker_token } = await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code, worker_public_id: workerId, nonce: `chief-${Date.now()}` } })).json();
  const headers = { Authorization: `Bearer ${worker_token}` };
  const reg = await (
    await request.post('/api/v1/workers/register', {
      headers,
      data: { worker_id: workerId, capability_manifest: { pool: 'cpu', role: '合成与检查节点' }, hardware: { pool: 'cpu', gpu_name: 'CPU', gpu_uuid: workerId, vram_bytes: 0 } },
    })
  ).json();
  for (const task_type of ['render.final', 'quality.technical']) {
    const qRes = await request.post('/api/v3/cluster/qualifications', {
      headers,
      data: { device_uuid: workerId, pool: 'cpu', task_type, model_lock: 'default', workflow_sha: 'default', evidence_hash: 'c'.repeat(64), metrics: {} },
    });
    expect(qRes.ok(), await qRes.text()).toBeTruthy();
  }
  const renderedFilmId = await upload(request, clip('把关成片.mp4', '80'), 'video/mp4', id);
  const qcReportPath = path.join(SHOTS_DIR, 'video.txt');
  writeFileSync(qcReportPath, '\n', 'utf-8');
  const qcAssetId = await upload(request, qcReportPath, 'text/plain', id);

  const pythonExe = path.join(ROOT, 'services/controller/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  const workerScript = [
    'import asyncio, json, os, urllib.request',
    'from temporalio import activity',
    'from temporalio.client import Client',
    'from temporalio.worker import Worker',
    'API = "http://127.0.0.1:18102"',
    'WID = os.environ["W_ID"]',
    'HDR = {"Authorization": f"Bearer {os.environ[\'W_TOKEN\']}", "Content-Type": "application/json"}',
    'FILM_ID = os.environ["W_FILM"]',
    'QC_ID = os.environ["W_QC"]',
    'def req(method, url, body=None):',
    '    r = urllib.request.Request(API + url, data=(json.dumps(body).encode() if body is not None else None), headers=HDR, method=method)',
    '    with urllib.request.urlopen(r, timeout=20) as resp: return json.loads(resp.read().decode())',
    'done_ev = asyncio.Event()',
    '@activity.defn(name="execute_job")',
    'async def execute_job(job_id: str) -> dict:',
    '    lease = req("POST", f"/api/v1/workers/{WID}/lease", {"job_id": job_id})',
    '    kind = lease["job_snapshot"]["kind"]',
    '    out_id = FILM_ID if kind == "render.final" else QC_ID',
    '    req("POST", f"/api/v1/workers/{WID}/jobs/{job_id}/commit", {"attempt_id": lease["attempt_id"], "fence": lease["fence"], "output_asset_ids": [out_id], "metrics": {"worker_id": WID}})',
    '    if kind == "quality.technical": done_ev.set()',
    '    return {"ok": True}',
    'async def main():',
    '    client = await Client.connect(f"127.0.0.1:{os.environ[\'T_PORT\']}", namespace=os.environ["T_NS"], api_key=os.environ["T_TOKEN"], tls=False)',
    '    async with Worker(client, task_queue="narralume-render.final-default", activities=[execute_job]):',
    '        async with Worker(client, task_queue="narralume-quality.technical-default", activities=[execute_job]):',
    '            await asyncio.wait_for(done_ev.wait(), timeout=45)',
    'asyncio.run(main())',
  ].join('\n');
  const workerProc = spawn(pythonExe, ['-c', workerScript], {
    env: {
      ...process.env,
      W_ID: workerId,
      W_TOKEN: worker_token,
      W_FILM: renderedFilmId,
      W_QC: qcAssetId,
      T_PORT: String(reg.temporal.port),
      T_NS: String(reg.temporal.namespace),
      T_TOKEN: String(reg.temporal.token),
    },
    stdio: 'pipe',
  });
  let workerErr = '';
  workerProc.stderr.on('data', (d) => {
    workerErr += String(d);
  });

  try {
    const runRes = await request.post('/api/v1/workflows/auto-produce/runs', { data: { project_id: id, inputs: { mode: 'auto' } } });
    expect(runRes.ok(), await runRes.text()).toBeTruthy();

    // Poll real Postgres workflow run until real chief_check writes chief_said on export step
    await expect
      .poll(
        async () => {
          const latest = await (await request.get(`/api/v1/projects/${id}/runs/latest`)).json();
          const exportStep = (latest?.steps ?? []).find((s: { step_id: string }) => s.step_id === 'export');
          return (exportStep?.chief_said ?? []).length;
        },
        { timeout: 50_000, message: () => `waiting for real chief_said from controller; worker stderr: ${workerErr}` },
      )
      .toBeGreaterThan(0);
  } finally {
    workerProc.kill();
  }

  await page.goto(`/projects/${id}/auto`);
  const chief = page.getByTestId('chief');
  await expect(chief).toBeVisible({ timeout: 15_000 });
  await expect(chief).toContainText('总导演怎么说');
  await expect(chief).toContainText('合成导出');
  await expect(chief).toContainText(/没看成|退回重写|放行|有意见/);

  // Verify chief_rounds selector persists real setting to backend
  await page.getByRole('combobox', { name: '总导演把关' }).click();
  await page.getByRole('option', { name: '每关最多退回 2 次' }).click();
  await expect.poll(async () => (await (await request.get(`/api/v1/projects/${id}`)).json()).settings.chief_rounds).toBe(2);

  await chief.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '43-总导演.png') });
});

test('随手写一句，点一下变成专业描述：说清补了什么，能接着提要求，能换回来', async ({ page }) => {
  await page.goto('/studio');
  const box = page.getByTestId('make-text');
  await box.fill('雨夜的老街，一个撑伞的背影');
  await page.getByTestId('better-go').click();
  await expect(box).toHaveValue(/低机位中景/);
  await expect(page.getByTestId('better')).toContainText('你说的背影没动');
  await page.screenshot({ path: path.join(SHOTS_DIR, '45-写专业.png') });
  await page.getByLabel('还想怎么改').fill('更冷清一点');
  await page.keyboard.press('Enter');
  await expect(box).toHaveValue(/空无一人/);
  await page.getByRole('button', { name: '换回我写的' }).click();
  await expect(box).toHaveValue('雨夜的老街，一个撑伞的背影');

  await page.goto(`/projects/${projectId}/assisted`);
  await page.getByRole('button', { name: '改这个镜头' }).click();
  await page.getByTestId('better-go').first().click();
  await expect(page.getByTestId('better').first()).toContainText('换回我写的');
  await page.getByTestId('better').first().scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '45-写专业-镜头.png') });
});

test('备份：选好存到哪，备一份就在列表里，恢复前先讲清楚后果', async ({ page }) => {
  await page.goto('/settings?at=backup');
  const box = page.getByTestId('backup');
  await box.getByLabel('存到哪').fill('随便写');
  await box.getByRole('button', { name: '就存这里' }).click();
  await expect(box.getByRole('alert')).toContainText('完整的位置');
  await box.getByLabel('存到哪').fill(path.join(mkdtempSync(path.join(tmpdir(), 'nrlm-backup-')), '叙光备份'));
  await box.getByRole('button', { name: '就存这里' }).click();
  await expect(box).toContainText('还没有备份');
  await page.getByTestId('backup-now').click();
  await expect(box).toContainText('正在备份');
  await expect(box.getByRole('listitem')).toHaveCount(1, { timeout: 45_000 });
  await box.getByRole('button', { name: '回到这一天' }).click();
  await expect(box).toContainText('这之后做的会从平台里消失');
  await page.screenshot({ path: path.join(SHOTS_DIR, '44-备份.png') });
  await box.getByRole('button', { name: '算了' }).click();
});

test('自动工作流：工作台能进，工作流服务没开时说清楚，能再试', async ({ page }) => {
  await page.goto('/studio');
  await page.getByTestId('tool-自动工作流').click();
  await expect(page.getByRole('heading', { name: '自动工作流' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('工作流服务还没有启动', { timeout: 20_000 });
  await expect(page.getByRole('button', { name: '再试一次' })).toBeVisible();
  await expect(page.getByTestId('flow-write')).toBeDisabled();
});

test('口述：点麦克风说话，边说边出字，说完放进输入框；弹窗和小框里也能说', async () => {
  // 假麦克风里放的是一段真录音，听写是真的
  const heard = path.join(ROOT, 'runtime/voice/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17/test_wavs/zh.wav');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${heard}`] });
  const page = await browser.newPage({ baseURL: 'http://127.0.0.1:18102', viewport: { width: 1600, height: 1000 } });
  await page.addInitScript(() => window.localStorage.setItem('narralume.tour.seen', 'yes'));
  await page.goto('/');
  await page.getByTestId('home-prompt-input').fill('门口贴着：');
  await page.getByTestId('voice').click();
  await expect(page.getByTestId('voice-words')).toContainText('早上9点至下午5点', { timeout: 30_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, '29-口述.png') });
  await page.getByTestId('voice').click();
  await expect(page.getByTestId('home-prompt-input')).toHaveValue(/^门口贴着：.*早上9点至下午5点/, { timeout: 20_000 });
  await expect(page.getByTestId('voice-words')).toBeHidden();
  // 不要了：按 Esc，框里不变
  const before = await page.getByTestId('home-prompt-input').inputValue();
  await page.getByTestId('voice').click();
  await expect(page.getByTestId('voice-words')).toContainText('1 秒', { timeout: 10_000 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('voice-words')).toBeHidden();
  await expect(page.getByTestId('home-prompt-input')).toHaveValue(before);
  // 弹窗里没有固定麦克风的框，光标点进去就有；点它、按 Esc 都不会把弹窗关掉
  await page.goto('/studio');
  await page.getByTestId('advanced-settings').first().locator('summary').click();
  await page.locator('[data-testid^="kit-"]').first().click();
  await page.getByTestId('kit-tab-prompt').click();
  await page.getByTestId('kit-new').click();
  const text = page.getByTestId('kit-text');
  await text.fill('');
  await page.getByTestId('stage-kit').getByTestId('voice').click();
  await expect(page.getByTestId('voice-words')).toContainText('早上9点至下午5点', { timeout: 30_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, '30-弹窗里口述.png') });
  await page.getByTestId('stage-kit').getByTestId('voice').click();
  await expect(text).toHaveValue(/早上9点至下午5点/, { timeout: 20_000 });
  await page.getByTestId('stage-kit').getByTestId('voice').click();
  await expect(page.getByTestId('voice-words')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('voice-words')).toBeHidden();
  await expect(text).toBeVisible();
  await browser.close();
});

test('写到名字就带上他的样子，能 @ 也能拿掉；全片跟着一张画面走；换了样子会列出旧镜头', async ({ page, request }) => {
  const id = (await (await request.post('/api/v1/projects', { data: { title: '茶馆' } })).json()).id;
  const command = async (name: string, payload: object) => expect((await request.post(`/api/v1/projects/${id}/commands`, { data: { command: name, payload } })).ok()).toBeTruthy();
  const [rain, tea] = [await upload(request, still('雨.png', 'pink'), 'image/png', id), await upload(request, still('茶.png', 'brown'), 'image/png', id)];
  await command('update_script', { sheets: { 小雨: { kind: 'character', prompt: '短发女孩', asset_id: rain }, 茶馆: { kind: 'scene', prompt: '老茶馆', asset_id: tea } } });
  await command('add_shot', { title: '进门', prompt: '清晨的街道' });
  await page.goto(`/projects/${id}/guided`);
  await page.getByTestId('guided-step-3').click();
  await page.getByTestId('shot-card').getByRole('button', { name: /的操作/ }).click();
  await page.getByRole('menuitem', { name: '改名字、内容和时长' }).click();
  const words = page.getByRole('textbox', { name: '画面描述' });
  const refs = page.getByTestId('shot-references');
  await words.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('，小雨走进');
  await expect(refs).toContainText('小雨');
  await page.keyboard.type('@茶');
  await page.getByTestId('mention-list').getByRole('option', { name: /茶馆/ }).click();
  await expect(words).toHaveText('清晨的街道，小雨走进茶馆');
  await expect(refs).toContainText('茶馆');
  await page.screenshot({ path: path.join(SHOTS_DIR, '31-写到名字带上参考图.png') });
  await refs.getByRole('button', { name: '不参考“茶馆”' }).click();
  await page.getByRole('button', { name: '完成' }).click();
  const shotNow = async () => (await (await request.get(`/api/v1/projects/${id}`)).json()).shots[0];
  await expect.poll(async () => (await shotNow()).camera.references).toEqual(['小雨']);
  expect((await shotNow()).prompt).toBe('清晨的街道，小雨走进茶馆');

  await page.getByTestId('guided-step-4').click();
  await page.getByTestId('film-look').getByRole('button', { name: '挑一张' }).click();
  await page.getByTestId('pick-picture').getByRole('button', { name: '用“茶.png”' }).click();
  await expect(page.getByTestId('film-look')).toContainText('都照这张');
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(SHOTS_DIR, '32-全片气质.png') });

  const take = await (await request.post(`/api/v1/projects/${id}/shots/${(await shotNow()).id}/takes`, { data: {} })).json();
  expect(take.job.input_assets).toEqual([rain, tea]);
  // 真实算力机领活交活完成这一版，再换掉“小雨”的设定图，让主控真算出来 out-of-date（0 page.route）
  const wid = 'outdated-gpu-worker';
  const { pairing_code: oCode } = await (await request.get('/api/v1/pairing/code')).json();
  const { worker_token: oToken } = await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code: oCode, worker_public_id: wid, nonce: `ood-${Date.now()}` } })).json();
  const oHeaders = { Authorization: `Bearer ${oToken}` };
  expect((await request.post('/api/v1/workers/register', { headers: oHeaders, data: { worker_id: wid, capability_manifest: { pool: 'video', role: '出片显卡' }, hardware: { pool: 'video', gpu_name: 'NVIDIA GeForce RTX 5080', gpu_uuid: wid, vram_bytes: 16 * 2 ** 30 } } })).ok()).toBeTruthy();
  expect((await request.post('/api/v3/cluster/qualifications', { headers: oHeaders, data: { device_uuid: wid, pool: 'video', task_type: 'video.generate', model_lock: take.job.model_ids[0], workflow_sha: 'default', evidence_hash: 'a'.repeat(64), metrics: {} } })).ok()).toBeTruthy();
  const oLease = await (await request.post(`/api/v1/workers/${wid}/lease`, { headers: oHeaders, data: { job_id: take.job.id } })).json();
  const shotClipAsset = await upload(request, clip('茶馆初版.mp4', '100'), 'video/mp4', id);
  const oCommit = await request.post(`/api/v1/workers/${wid}/jobs/${take.job.id}/commit`, { headers: oHeaders, data: { attempt_id: oLease.attempt_id, fence: oLease.fence, output_asset_ids: [shotClipAsset], metrics: { worker_id: wid } } });
  expect(oCommit.ok(), await oCommit.text()).toBeTruthy();
  // 替换“小雨”的设定图，触发真实后端 out-of-date 检测
  const rainNew = await upload(request, still('雨新版.png', 'orange'), 'image/png', id);
  const sheetRes = await request.post(`/api/v1/projects/${id}/sheets/${encodeURIComponent('小雨')}/media`, { data: { asset_id: rainNew } });
  expect(sheetRes.ok(), await sheetRes.text()).toBeTruthy();

  await page.reload();
  await page.getByTestId('guided-step-4').click();
  await expect(page.getByTestId('out-of-date')).toContainText('“小雨”换了样子', { timeout: 15_000 });
  await page.waitForLoadState('networkidle');
  await page.screenshot({ path: path.join(SHOTS_DIR, '33-还是旧样子的镜头.png') });
  const [fineRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/projects/${id}/commands`) && r.request().method() === 'POST'),
    page.getByRole('button', { name: '就用现在的，不用重拍' }).click(),
  ]);
  expect(fineRes.status(), await fineRes.text()).toBe(200);
  await expect(page.getByTestId('out-of-date')).toBeHidden();
  await expect.poll(async () => (await (await request.get(`/api/v1/projects/${id}/out-of-date`)).json()).items.length).toBe(0);
});

test('一场几个镜头连着拍：点一下就排上，每个镜头都显示在等', async ({ page, request }) => {
  const id = (await (await request.post('/api/v1/projects', { data: { title: '连着拍' } })).json()).id;
  for (const title of ['进门', '坐下', '喝茶']) await request.post(`/api/v1/projects/${id}/commands`, { data: { command: 'add_shot', payload: { title, prompt: `小雨${title}` } } });
  await page.goto(`/projects/${id}/guided`);
  await page.getByTestId('guided-step-3').click();
  await page.getByRole('button', { name: '连着拍这一场' }).click();
  await expect(page.getByTestId('shot-card').filter({ hasText: '等电脑上线' })).toHaveCount(3);
  await expect(page.getByRole('button', { name: '连着拍这一场' })).toBeDisabled();
  await page.screenshot({ path: path.join(SHOTS_DIR, '34-连着拍一场.png') });
  const jobs = (await (await request.get(`/api/v1/jobs?project_id=${id}`)).json()).items;
  expect(jobs[0].model_ids).toEqual(['one-scene@wangp']);
  expect(jobs[0].params.one_scene).toHaveLength(3);
});

test('制作现场：几部片子一起排，谁在等什么说得清，能加急', async ({ page, request }) => {
  const machine = async (id: string, gpu_name: string, pool: string, role: string, ready: string[][], vitals: object) => {
    const code = (await (await request.get('/api/v1/pairing/code')).json()).pairing_code;
    const token = (await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code: code, worker_public_id: id, nonce: id } })).json()).worker_token;
    const headers = { Authorization: `Bearer ${token}` };
    await request.post('/api/v1/workers/register', { headers, data: { worker_id: id, capability_manifest: { pool, role, live_engines: {} }, hardware: { pool, gpu_name, gpu_uuid: id, vram_bytes: 16 * 2 ** 30 } } });
    for (const [task_type, model_lock] of ready) expect((await request.post('/api/v3/cluster/qualifications', { headers, data: { device_uuid: id, pool, task_type, model_lock, workflow_sha: 'default', evidence_hash: 'x', metrics: {} } })).ok()).toBeTruthy();
    await request.post(`/api/v1/workers/${id}/heartbeat`, { headers, data: { metrics: vitals } });
  };
  await machine('gpu-a', 'NVIDIA GeForce RTX 5080', 'video', '出片显卡（50 系，16GB 起）', [['video.generate', 'minimax-h3']], { gpu: 0, vram: 71, heat: 48, heat_limit: 90, watts: 31, cpu: 6, ram: 40, disk_free: 600 * 2 ** 30 });
  await machine('gpu-b', 'AMD Radeon RX 6700', 'aux_amd', '杂活显卡（AMD：看画面、放大补帧、听写、转码、合成和检查，不出片）', [['enhance.video', 'video2x-upscale']], { cpu: 4, ram: 35, disk_free: 12 * 2 ** 30 });
  const film = async (title: string, model: string, count: number) => {
    const id = (await (await request.post('/api/v1/projects', { data: { title } })).json()).id;
    for (let i = 0; i < count; i++) await request.post('/api/v1/jobs', { data: { project_id: id, capability: 'video.generate', params: { prompt: title, duration_s: 5, seed: i }, model_selection: [model] } });
    return id;
  };
  const ship = await film('渡船', 'minimax-h3', 3);
  await film('新品广告', 'wan-2.2', 2);
  await page.goto('/projects');
  await page.getByRole('button', { name: '制作现场' }).click();
  const row = page.getByTestId('floor-film').filter({ hasText: '渡船' });
  await expect(row).toContainText('还排着 3 件');
  await expect(row).toContainText('1 台电脑能做');
  await expect(page.getByTestId('floor-film').filter({ hasText: '新品广告' })).toContainText('还没有在线的电脑能做它');
  await expect(page.getByTestId('floor-machine').filter({ hasText: 'gpu-a' })).toContainText('温度 48°');
  await expect(page.getByTestId('floor-machine').filter({ hasText: 'gpu-b' })).toContainText('闲着');
  await row.getByRole('radio', { name: '加急' }).click();
  await expect(row.getByRole('radio', { name: '加急' })).toHaveAttribute('aria-checked', 'true');
  expect((await (await request.get(`/api/v1/projects/${ship}`)).json()).settings.urgency).toBe(1);
  await page.screenshot({ path: path.join(SHOTS_DIR, '35-制作现场.png') });
});

test('盲比：挑两个模型各拍一版，选之前不露名字，选完揭晓', async ({ page, request }) => {
  const projectId = (await (await request.post('/api/v1/projects', { data: { title: '盲比' } })).json()).id;
  for (const title of ['靠岸', '离岸']) await request.post(`/api/v1/projects/${projectId}/commands`, { data: { command: 'add_shot', payload: { title, prompt: `雾里的船${title}` } } });
  let [shot, second] = (await (await request.get(`/api/v1/projects/${projectId}`)).json()).shots;
  const assetIds: string[] = [];
  for (const [i, s] of [shot, second].entries()) {
    const aid = await upload(request, clip(`盲比${i}.mp4`, `${i * 120}`), 'video/mp4', projectId);
    assetIds.push(aid);
    await request.post(`/api/v1/projects/${projectId}/shots/${s.id}/media`, { data: { asset_id: aid } });
  }
  [shot, second] = (await (await request.get(`/api/v1/projects/${projectId}`)).json()).shots;
  await page.goto(`/projects/${projectId}/assisted`);
  await page.getByTestId('ai-takes-compare-btn').click();
  await page.getByRole('button', { name: '让两个模型盲比' }).click();
  await page.getByRole('button', { name: '各拍一版' }).click();
  await expect(page.getByTestId('blind')).toContainText('两个模型都在拍');
  const names = (await (await request.get(`/api/v1/projects/${projectId}/shots/${shot.id}/blind`)).json()).models.map((m: { name: string }) => m.name) as string[];

  // 真实算力机对两路盲比 video.generate 任务依次租约交活（0 page.route，全走真后端 /blind 与 /blind/vote）
  const blindJobs = ((await (await request.get(`/api/v1/jobs?project_id=${projectId}`)).json()).items as Array<{ id: string; kind: string; state: string; model_ids: string[] }>).filter(
    (j) => j.kind === 'video.generate' && j.state !== 'succeeded',
  );
  expect(blindJobs).toHaveLength(2);
  const wid = 'blind-gpu-worker';
  const { pairing_code: bCode } = await (await request.get('/api/v1/pairing/code')).json();
  const { worker_token: bToken } = await (await request.post('/api/v1/pairing/redeem', { data: { pairing_code: bCode, worker_public_id: wid, nonce: `blind-${Date.now()}` } })).json();
  const bHeaders = { Authorization: `Bearer ${bToken}` };
  expect((await request.post('/api/v1/workers/register', { headers: bHeaders, data: { worker_id: wid, capability_manifest: { pool: 'video', role: '出片显卡' }, hardware: { pool: 'video', gpu_name: 'NVIDIA GeForce RTX 5080', gpu_uuid: wid, vram_bytes: 16 * 2 ** 30 } } })).ok()).toBeTruthy();
  for (const job of blindJobs) {
    expect((await request.post('/api/v3/cluster/qualifications', { headers: bHeaders, data: { device_uuid: wid, pool: 'video', task_type: 'video.generate', model_lock: job.model_ids[0], workflow_sha: 'default', evidence_hash: 'b'.repeat(64), metrics: {} } })).ok()).toBeTruthy();
  }
  for (const [idx, job] of blindJobs.entries()) {
    const lease = await (await request.post(`/api/v1/workers/${wid}/lease`, { headers: bHeaders, data: { job_id: job.id } })).json();
    const outAsset = await upload(request, clip(`盲比成片${idx}.mp4`, `${idx * 140 + 30}`), 'video/mp4', projectId);
    const commitRes = await request.post(`/api/v1/workers/${wid}/jobs/${job.id}/commit`, {
      headers: bHeaders,
      data: { attempt_id: lease.attempt_id, fence: lease.fence, output_asset_ids: [outAsset], metrics: { worker_id: wid } },
    });
    expect(commitRes.ok(), await commitRes.text()).toBeTruthy();
  }

  await expect(page.getByTestId('blind')).toContainText('哪一版更好', { timeout: 15_000 });
  for (const name of names) await expect(page.getByTestId('blind')).not.toContainText(name);
  await playsBeside(page, 'blind');
  await page.screenshot({ path: path.join(SHOTS_DIR, '36-盲比.png') });
  const [voteRes] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/blind/vote') && r.request().method() === 'POST'),
    page.getByRole('button', { name: '左边好' }).click(),
  ]);
  expect(voteRes.status()).toBe(200);
  const voteJson = await voteRes.json();
  expect(names).toContain(voteJson.names.left);
  expect(names).toContain(voteJson.names.right);
  await expect(page.getByTestId('blind')).toContainText(`左边是 ${voteJson.names.left}`);
  const afterBlind = await (await request.get(`/api/v1/projects/${projectId}/shots/${shot.id}/blind`)).json();
  expect(afterBlind.sides).toEqual([]);
  expect(afterBlind.score.length).toBeGreaterThanOrEqual(2);
});

test('画风与人物：贴链接先看是什么，存进来就能用，本机文件也收', async ({ page, request }) => {
  const id = (await (await request.post('/api/v1/projects', { data: { title: '水墨短片' } })).json()).id;
  await request.post(`/api/v1/projects/${id}/commands`, { data: { command: 'add_shot', payload: { title: '靠岸', prompt: '雾里的船' } } });
  // 先走真实后端校验非支持站点链接（0 page.route）
  const invalidLook = await request.post('/api/v1/models/look', { data: { link: 'https://example.com/not-a-model' } });
  expect(invalidLook.status()).toBeGreaterThanOrEqual(400);
  expect(await invalidLook.text()).toContain('huggingface.co');
  // 外部第三方站点边界：离线 E2E 无法联网访问外网 huggingface.co，仅对此外部域名解析接口保留最小边界桩并立即 unroute
  await page.route('**/models/look', (route) =>
    route.fulfill({ json: { name: '水墨画风', base: 'MiniMax H3', words: 'shuimo', family: 'minimax-h3', page: 'https://huggingface.co/a/b', files: [{ filename: 'shuimo.safetensors', sha256: 'a'.repeat(64), size: 3e8 }, { filename: 'shuimo_v2.safetensors', sha256: 'b'.repeat(64), size: 3e8 }], families: [{ id: 'minimax-h3', name: 'MiniMax H3' }] } }),
  );
  await page.goto(`/projects/${id}/assisted`);
  await page.getByTestId('kit-video.generate').first().click();
  await page.getByTestId('kit-tab-lora').click();
  await page.getByLabel('模型的链接').fill('https://huggingface.co/a/b');
  await page.getByRole('button', { name: '看看' }).click();
  await expect(page.getByTestId('lora-found')).toContainText('页面上写的是 MiniMax H3');
  await expect(page.getByTestId('lora-found').getByPlaceholder('没有就空着')).toHaveValue('shuimo');
  await page.screenshot({ path: path.join(SHOTS_DIR, '37-导入画风.png') });
  await page.unroute('**/models/look');
  // 以下本机 .safetensors 上传、入库、启用与带 LoRA 生成全程走真实后端（0 page.route）
  await page.getByTestId('lora-file').setInputFiles({ name: '我的人物.safetensors', mimeType: 'application/octet-stream', buffer: Buffer.concat([Buffer.from([2, 0, 0, 0, 0, 0, 0, 0]), Buffer.from('{}')]) });
  await expect(page.getByTestId('lora-found').locator('input').first()).toHaveValue('我的人物');
  await page.getByLabel('给哪个模型用').click();
  await page.getByRole('option', { name: 'MiniMax H3' }).click();
  await page.getByTestId('lora-found').getByPlaceholder('没有就空着').fill('阿青');
  await page.getByRole('button', { name: '存进来' }).click();
  await page.getByTestId('kit-use').click();
  await expect(page.getByTestId('kit-use')).toHaveText('不用它了');
  await page.screenshot({ path: path.join(SHOTS_DIR, '38-我的人物模型.png') });
  const shot = (await (await request.get(`/api/v1/projects/${id}`)).json()).shots[0].id;
  const { job } = await (await request.post(`/api/v1/projects/${id}/shots/${shot}/takes`, { data: {} })).json();
  expect(job.params.loras[0].filename).toBe('我的人物.safetensors');
  expect(job.params.prompt).toContain('阿青');
  await page.getByTestId('kit-use').click();
  await expect(page.getByTestId('kit-use')).toHaveText('用这个');
});

test('照着片段拍：选一段视频，框几秒，加进镜头', async ({ page, request }) => {
  const id = (await (await request.post('/api/v1/projects', { data: { title: '照着跳' } })).json()).id;
  await request.post(`/api/v1/projects/${id}/commands`, { data: { command: 'add_shot', payload: { title: '起舞', prompt: '她起舞' } } });
  const shot = (await (await request.get(`/api/v1/projects/${id}`)).json()).shots[0].id;
  await upload(request, clip('舞蹈参考.mp4', '30'), 'video/mp4', id);
  await page.goto(`/projects/${id}/assisted`);
  await page.getByTestId('ai-quick-edit-btn').click();
  const clips = page.getByTestId('shot-clips');
  await clips.getByRole('button', { name: '照着片段拍' }).click();
  await clips.getByRole('button', { name: '舞蹈参考.mp4', exact: true }).click();
  await clips.getByRole('slider', { name: '到这里结束' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(clips.getByTestId('part-picker')).toContainText('秒');
  await page.screenshot({ path: path.join(SHOTS_DIR, '69-照着片段拍.png') });
  await clips.getByRole('button', { name: '就照这几秒' }).click();
  await expect(clips.getByRole('button', { name: '不照“舞蹈参考.mp4”拍' })).toBeVisible({ timeout: 20_000 });
  const saved = (await (await request.get(`/api/v1/projects/${id}`)).json()).shots.find((s: { id: string }) => s.id === shot);
  expect(saved.camera.clips).toHaveLength(1);
});

test('混剪、分章、和基准图比：文案让 AI 写，几件素材合成一件任务；分好的章到了剪辑台就是章节标记', async ({ page, request }) => {
  await page.goto('/media?at=library');
  await page.getByTestId('assets-upload').setInputFiles([clip('混剪一.mp4', '20'), still('混剪二.png', 'teal')]);
  for (const name of ['混剪一.mp4', '混剪二.png']) await page.getByRole('checkbox', { name: `选中 ${name}` }).click();
  await page.getByTestId('asset-touchup').click();
  const box = page.getByTestId('touchup');
  await box.getByTestId('tool-mix').click();
  await box.getByTestId('touchup-write').click();
  await expect(box.getByTestId('touchup-text')).toHaveValue(/测试替身/, { timeout: 20_000 });
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS_DIR, '70-混剪成短视频.png') });
  const [sent] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/v1/touchup') && r.request().method() === 'POST'), box.getByTestId('touchup-go').click()]);
  const mixed = (await sent.json()).items;
  expect(mixed).toHaveLength(1);
  expect(mixed[0].input_assets).toHaveLength(2);

  const id = (await (await request.post('/api/v1/projects', { data: { title: '长片' } })).json()).id;
  const command = (name: string, payload: Record<string, unknown>) => request.post(`/api/v1/projects/${id}/commands`, { data: { command: name, payload } });
  for (const title of ['靠岸', '上岸', '进城', '回头']) await command('add_shot', { title, prompt: `船夫${title}` });
  const film = async () => (await request.get(`/api/v1/projects/${id}`)).json();
  const shots = (await film()).shots;
  await request.post(`/api/v1/projects/${id}/shots/${shots[0].id}/media`, { data: { asset_id: await upload(request, clip('靠岸.mp4', '80'), 'video/mp4', id) } });
  await command('update_script', { sheets: { 船夫: { kind: 'character', prompt: '船夫', asset_id: await upload(request, still('船夫基准图.png', 'navy'), 'image/png', id) } } });
  await command('update_shot', { shot_id: shots[0].id, camera: { references: ['船夫'] } });

  await command('update_meta', { guided_step: 3 });
  await page.goto(`/projects/${id}/guided`);
  const chapters = page.getByTestId('chapters');
  await chapters.getByTestId('chapters-ask').click();
  await expect(chapters.getByTestId('chapter')).toHaveCount(2, { timeout: 20_000 });
  await chapters.getByLabel('第 2 章叫什么').fill('进城以后');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await film()).settings.chapters[1].name).toBe('进城以后');
  await chapters.getByTestId('chapter').nth(1).getByRole('button', { name: '选中还差的' }).click();
  await expect(page.getByRole('toolbar', { name: '批量操作' })).toContainText('选了 2 个镜头');
  await page.screenshot({ path: path.join(SHOTS_DIR, '71-长片分章.png') });

  await page.goto(`/projects/${id}/assisted`);
  await page.getByTestId('ai-takes-compare-btn').click();
  await page.getByTestId('against-basis').getByRole('button', { name: '船夫' }).click();
  await expect(page.getByTestId('compare')).toContainText('船夫的基准图');
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(SHOTS_DIR, '72-和基准图比.png') });

  await page.goto(`/projects/${id}/manual`);
  await expect(page.frameLocator('iframe').locator('[data-testid=ruler-marker][title="进城以后"] > div').first()).toBeVisible({ timeout: 45_000 }); // 外框宽度是零，认里面的小旗
  await page.screenshot({ path: path.join(SHOTS_DIR, '73-剪辑台章节标记.png') });
});

test('只重做其中几秒：拖两头框住，片子跟着停到那一帧，说一句就开始', async ({ page, request }) => {
  const id = (await (await request.post('/api/v1/projects', { data: { title: '重做几秒' } })).json()).id;
  await request.post(`/api/v1/projects/${id}/commands`, { data: { command: 'add_shot', payload: { title: '回头', prompt: '她回头' } } });
  const shot = (await (await request.get(`/api/v1/projects/${id}`)).json()).shots[0].id;
  await request.post(`/api/v1/projects/${id}/shots/${shot}/media`, { data: { asset_id: await upload(request, clip('重做.mp4', '60'), 'video/mp4', id) } });
  await page.goto(`/projects/${id}/assisted`);
  await page.getByRole('button', { name: '处理画面' }).click();
  await page.getByTestId('tool-redo_part').click();
  const from = page.getByRole('slider', { name: '从这里开始' });
  await from.focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('part-picker')).toContainText('第 0.5 秒');
  await expect.poll(() => page.getByTestId('touchup').locator('video').first().evaluate((v: HTMLVideoElement) => v.currentTime)).toBeCloseTo(0.5, 1);
  await page.getByTestId('touchup-text').fill('她先停一下，再慢慢回头');
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOTS_DIR, '39-只重做其中几秒.png') });
  const [sent] = await Promise.all([page.waitForResponse((r) => r.url().endsWith('/api/v1/touchup') && r.request().method() === 'POST'), page.getByTestId('touchup-go').click()]);
  const job = (await sent.json()).items[0];
  expect(job.params.part.from).toBe(0.5);
  await expect(page.getByTestId('touchup-result')).toContainText('只重做其中几秒');
});
