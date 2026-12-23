import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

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
  return (await (await request.post(`/api/v1/assets/uploads/${up.upload_id}/commit`, { data: { sha256, project_id: project } })).json()).id;
}

const clip = (name: string, hue: string) => {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, name);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=d=15:s=640x360:r=24,hue=h=${hue}`, '-f', 'lavfi', '-i', 'sine=d=15', '-pix_fmt', 'yuv420p', '-g', '12', '-shortest', file]);
  return file;
};

/** 方法库自带的样例《渡口》：十个镜头，前两个配上真视频。 */
test.beforeAll(async ({ request }) => {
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
  await page.getByTestId('theme-toggle').click();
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
  for (const id of ['srt', 'package']) {
    await page.getByTestId(`export-opt-${id}`).click();
    const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('export-confirm-btn').click()]);
    const content = readFileSync(await file.path());
    if (id === 'srt') expect(content.toString('utf-8')).toContain('-->');
    else expect(content.subarray(0, 2).toString()).toBe('PK');
  }
  await page.getByTestId('export-opt-h264_standard').click();
  await page.getByTestId('export-confirm-btn').click();
  await expect(page.locator('body')).toContainText('还没有画面');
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
  expect(seen.size).toBe(3);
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

test('设置：配对码能换，新项目默认画幅会存下来', async ({ page }) => {
  await page.goto('/settings?at=machines');
  const code = page.getByTestId('settings-pairing-code');
  await expect(code).not.toBeEmpty();
  const old = await code.innerText();
  await page.getByTestId('settings-generate-pair-btn').click();
  await expect(code).not.toHaveText(old);
  await page.getByRole('combobox', { name: '画幅' }).click();
  await page.getByRole('option', { name: '9:16' }).click();
  await expect.poll(async () => (await page.request.get('/api/v1/platform/preferences')).text()).toContain('9:16');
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
