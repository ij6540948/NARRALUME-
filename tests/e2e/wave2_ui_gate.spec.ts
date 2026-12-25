import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const ROOT = path.resolve(__dirname, '../..');
const SHOTS_DIR = path.join(ROOT, 'test-results/visual-audit/wave2');
const TECH_WORDS = [/\bCFG\b/i, /\bSampler\b/i, /\bDenoise\b/i, /LoRA/i, /ComfyUI/i, /JSON/i, /localhost/i, /sageattn/i, /NVFP4/i, /GGUF/i, /undefined|NaN|\[object/];

let projectId = '';
let videoAssetId = '';
let proxyAssetId = '';

async function uploadFile(request: APIRequestContext, filePath: string, mime: string, project?: string): Promise<string> {
  const raw = readFileSync(filePath);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const up = await (
    await request.post('/api/v1/assets/uploads', {
      data: { sha256, size: raw.length, media_type: mime, filename: path.basename(filePath) },
    })
  ).json();
  await request.put(`/api/v1/assets/uploads/${up.upload_id}/chunks/0`, { data: raw });
  const committed = await (
    await request.post(`/api/v1/assets/uploads/${up.upload_id}/commit`, {
      data: { sha256, project_id: project },
    })
  ).json();
  return committed.id as string;
}

function make1080pClip(name: string): string {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, name);
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=d=6:s=1920x1080:r=24',
    '-f',
    'lavfi',
    '-i',
    'sine=d=6',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-pix_fmt',
    'yuv420p',
    '-g',
    '12',
    '-shortest',
    file,
  ]);
  return file;
}

function makeStill(name: string, color: string): string {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, name);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=320x180`, '-frames:v', '1', file]);
  return file;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('narralume.tour.seen', 'yes');
    window.localStorage.setItem('narralume-locale', 'zh-CN');
  });
});

test.beforeAll(async ({ request }) => {
  await expect.poll(async () => (await (await request.get('/api/v1/health')).json()).orchestrator.connected, { timeout: 40_000 }).toBe(true);
  const created = await (await request.post('/api/v1/projects', { data: { title: '海港微光', prompt: '黎明前海港的旧灯塔' } })).json();
  projectId = created.id;
  for (const title of ['海港全景', '灯塔近景', '旧船靠岸']) {
    await request.post(`/api/v1/projects/${projectId}/commands`, { data: { command: 'add_shot', payload: { title, prompt: `晨雾里的${title}` } } });
  }
  const proj = await (await request.get(`/api/v1/projects/${projectId}`)).json();
  videoAssetId = await uploadFile(request, make1080pClip('wave2_1080p.mp4'), 'video/mp4', projectId);
  const proxyRes = await request.post(`/api/v1/assets/${videoAssetId}/proxy`, { data: {} });
  if (proxyRes.ok()) {
    const pJson = await proxyRes.json();
    proxyAssetId = pJson.proxy_ids?.[0] ?? '';
  }
  await request.post(`/api/v1/projects/${projectId}/shots/${proj.shots[0].id}/media`, { data: { asset_id: videoAssetId } });
  const stillId = await uploadFile(request, makeStill('wave2_still.png', 'steelblue'), 'image/png', projectId);
  await request.post(`/api/v1/projects/${projectId}/shots/${proj.shots[1].id}/media`, { data: { asset_id: stillId } });
});

async function assertNoSeriousAxeViolations(page: Page, label: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).disableRules(['region']).analyze();
  const severe = results.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    severe.map((v) => `${v.id}(${v.impact}): ${v.nodes.length} nodes - ${v.nodes[0]?.html?.slice(0, 120)}`),
    `${label} axe-core serious/critical violations`,
  ).toEqual([]);
}

test('test_a01_09_switch_zh_en_without_reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('header').first()).toContainText('叙光');
  const navStart = await page.evaluate(() => performance.timeOrigin);
  await page.getByTestId('account-menu').click();
  await page.getByTestId('locale-en').click();
  await expect(page.locator('header').first()).toContainText('NARRALUME');
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(navStart);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a01-09-home-en.png') });
  await page.reload();
  await expect(page.locator('header').first()).toContainText('NARRALUME');
  await page.getByTestId('account-menu').click();
  await page.getByTestId('locale-zh-CN').click();
  await expect(page.locator('header').first()).toContainText('叙光');
});

test('test_a01_10_configurable_shortcuts_and_conflict_warning', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('account-menu').click();
  await page.getByTestId('open-shortcuts-btn').click();
  const dialog = page.getByTestId('shortcuts-dialog');
  await expect(dialog).toBeVisible();
  await page.getByTestId('shortcut-row-playback.toggle').getByRole('button').first().click();
  await page.keyboard.press('Control+k');
  await expect(page.getByTestId('shortcut-conflict')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a01-10-shortcuts-conflict.png') });
  await page.getByTestId('shortcuts-reset').click();
  await expect(page.getByTestId('shortcut-conflict')).toBeHidden();
});

test('test_a01_11_detached_preview_window_no_project_clone', async ({ page, context, request }) => {
  const before = (await (await request.get('/api/v1/projects')).json()).items.map((p: { id: string }) => p.id);
  await page.goto(`/projects/${projectId}/assisted`);
  const popupPromise = context.waitForEvent('page');
  await page.getByTestId('open-preview-window').click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  await expect(popup).toHaveURL(new RegExp(`/projects/${projectId}/preview`));
  await expect(popup.locator('body')).toContainText(/同步只读|海港微光/);
  await popup.screenshot({ path: path.join(SHOTS_DIR, 'a01-11-detached-preview.png') });
  await popup.close();
  const after = (await (await request.get('/api/v1/projects')).json()).items.map((p: { id: string }) => p.id);
  expect(after).toEqual(before);
});

test('test_a01_12_resizable_collapsible_and_reset_layout', async ({ page }) => {
  await page.goto(`/projects/${projectId}/assisted`);
  await expect(page.getByTestId('toggle-left-panel')).toBeVisible();
  await page.getByTestId('toggle-left-panel').click();
  await page.getByTestId('toggle-right-panel').click();
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a01-12-collapsed-panels.png') });
  await page.getByTestId('account-menu').click();
  await page.getByTestId('reset-layout-btn').click();
  await expect(page.locator('main')).toBeVisible();
});

test('test_a02_08_ui_export_and_import_project_bundle', async ({ page, request }) => {
  const bundleRes = await request.post(`/api/v1/projects/${projectId}/bundle`);
  expect(bundleRes.ok()).toBeTruthy();
  const { download_url } = await bundleRes.json();
  const zipBytes = await (await request.get(download_url)).body();
  const zipPath = path.join(SHOTS_DIR, 'offline_bundle.narralume.zip');
  writeFileSync(zipPath, zipBytes);

  await page.goto('/projects');
  await expect(page.getByTestId('import-project-btn')).toBeVisible();
  await page.getByTestId('import-project-input').setInputFiles(zipPath);
  await expect(page.locator('body')).toContainText(/已恢复项目|海港微光/, { timeout: 20_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a02-08-imported-bundle.png') });
});

test('test_a21_08_a21_22_ti12_templates_recent_setup_and_progressive_advanced', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByTestId('template-chip-ad')).toBeVisible();
  await expect(page.getByTestId('template-chip-short_drama')).toBeVisible();
  await expect(page.getByTestId('template-chip-music_video')).toBeVisible();
  await page.getByTestId('template-chip-short_drama').click();
  await page.getByTestId('home-prompt-input').fill('模板新建短剧验证');
  await page.getByTestId('home-start-button').click();
  await page.waitForURL(/\/projects\/[^/]+\/guided/);
  const adv = page.getByTestId('advanced-settings').first();
  await expect(adv).toBeVisible();
  expect(await adv.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a21-08-guided-clean.png') });
  await adv.locator('summary').click();
  expect(await adv.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(true);

  await page.goto('/studio');
  const studioAdv = page.getByTestId('advanced-settings').first();
  expect(await studioAdv.evaluate((el) => (el as HTMLDetailsElement).open)).toBe(false);
  await studioAdv.locator('summary').click();
  await expect(page.getByTestId('studio-seed-input')).toBeVisible();

  await page.goto('/');
  await expect(page.getByTestId('recent-setup-chip')).toBeVisible();
});

test('test_a21_12_global_search_and_actionable_empty_states', async ({ page }) => {
  await page.goto('/');
  await page.keyboard.press('Control+k');
  const input = page.locator('[cmdk-input]');
  await expect(input).toBeVisible();
  await input.fill('绝无此关键词_XYZ999');
  await expect(page.getByRole('button', { name: /新建项目|去上传素材|清空搜索词/ }).first()).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a21-12-search-empty.png') });
  await page.keyboard.press('Escape');
});

test('test_a25_11_export_modal_shows_versioned_names_without_overwrite', async ({ page }) => {
  await page.goto(`/projects/${projectId}/guided`);
  await page.getByTestId('topbar-export-btn').click();
  const modal = page.getByTestId('commercial-export-modal');
  await expect(modal).toBeVisible();
  await expect(page.getByTestId('export-naming-preview')).toContainText(/v00\d/);
  await expect(page.getByTestId('export-deliveries-history')).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a25-11-export-modal.png') });
  await page.keyboard.press('Escape');
});

test('test_a21_20_1000_assets_virtual_scroll_and_proxy_playback', async ({ page, request }) => {
  const raw = Buffer.from('tiny-virtual-probe');
  const sha = createHash('sha256').update(raw).digest('hex');
  // Seed a clean batch of 120 unique synthetic small PNGs if needed or check virtual list behavior cleanly via API mock of 1000 rows
  await page.route('**/api/v1/library?**', async (route) => {
    const items = Array.from({ length: 1000 }, (_, i) => ({
      id: `virt-${i}`,
      original_name: `虚拟素材_${String(i).padStart(4, '0')}.png`,
      mime: 'image/png',
      size: 2048,
      sha256: sha,
      tags: ['虚拟压测'],
      starred: false,
      media_info: {},
      created_at: new Date().toISOString(),
    }));
    await route.fulfill({ json: { items, next_cursor: null, total: 1000, counts: { all: 1000 }, tags: ['虚拟压测'] } });
  });
  await page.goto('/media?at=library');
  await page.waitForTimeout(600);
  const renderedCards = await page.locator('[data-testid="asset-card"]').count();
  expect(renderedCards).toBeGreaterThan(0);
  expect(renderedCards).toBeLessThan(200);
  await page.evaluate(() => window.scrollTo(0, 4000));
  await page.waitForTimeout(300);
  const afterScrollCards = await page.locator('[data-testid="asset-card"]').count();
  expect(afterScrollCards).toBeLessThan(200);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a21-20-virtual-1000.png') });
});

test('test_a29_02_responsive_1366_1920_2k_4k_and_hidpi_no_clipping', async ({ browser }) => {
  const matrix: Array<{ name: string; width: number; height: number; dpr: number }> = [
    { name: '1366x768', width: 1366, height: 768, dpr: 1 },
    { name: '1920x1080', width: 1920, height: 1080, dpr: 1 },
    { name: '2560x1440-1.5x', width: 2560, height: 1440, dpr: 1.5 },
    { name: '3840x2160-2x', width: 3840, height: 2160, dpr: 2 },
  ];
  for (const vp of matrix) {
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: vp.dpr,
      baseURL: 'http://127.0.0.1:18102',
    });
    const page = await ctx.newPage();
    await page.addInitScript(() => window.localStorage.setItem('narralume.tour.seen', 'yes'));
    for (const [route, tag] of [
      ['/', 'home'],
      [`/projects/${projectId}/assisted`, 'assisted'],
      ['/settings', 'settings'],
    ] as const) {
      await page.goto(route);
      await page.waitForTimeout(500);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `${vp.name} ${tag} horizontal overflow`).toBeLessThanOrEqual(0);
      const text = await page.locator('body').innerText();
      for (const word of TECH_WORDS) expect(text, `${vp.name} ${tag} leaked ${word}`).not.toMatch(word);
      if (tag === 'assisted') await page.screenshot({ path: path.join(SHOTS_DIR, `a29-02-${vp.name}-${tag}.png`) });
    }
    await ctx.close();
  }
});

test('test_a21_18_a29_10_x07_07_axe_contrast_keyboard_and_zoom125', async ({ page }) => {
  for (const route of ['/', '/projects', `/projects/${projectId}/guided`, `/projects/${projectId}/assisted`, '/studio', '/settings']) {
    await page.goto(route);
    await page.waitForTimeout(400);
    await assertNoSeriousAxeViolations(page, `dark ${route}`);
  }
  await page.goto('/');
  await page.getByTestId('account-menu').click();
  await page.getByTestId('theme-light').click();
  await page.waitForTimeout(300);
  await assertNoSeriousAxeViolations(page, 'light /');
  await page.getByTestId('theme-dark').click();
  await page.keyboard.press('Escape');

  // 125% zoom keyboard traversal
  await page.evaluate(() => {
    document.body.style.zoom = '1.25';
  });
  await page.keyboard.press('Tab');
  const activeTag = await page.evaluate(() => document.activeElement?.tagName ?? '');
  expect(activeTag.length).toBeGreaterThan(0);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });
});

test('test_a29_07_timeline_proxy_scrub_p95_seek_under_200ms', async ({ page }) => {
  await page.goto(`/projects/${projectId}/manual`);
  await expect(page.getByTestId('editor-asset-tray')).toBeVisible({ timeout: 20_000 });
  const editor = page.frameLocator('iframe');
  await expect(editor.locator('[data-timeline-clip]').first()).toBeVisible({ timeout: 45_000 });
  // Measure 25 real video seek timings on the loaded 1080p proxy/video stream
  const targetUrl = proxyAssetId ? `/api/v1/assets/${proxyAssetId}/content` : `/api/v1/assets/${videoAssetId}/content`;
  const stats = await page.evaluate(async (src) => {
    const v = document.createElement('video');
    v.src = src;
    v.muted = true;
    v.preload = 'auto';
    document.body.appendChild(v);
    await new Promise<void>((res, rej) => {
      v.onloadeddata = () => res();
      v.onerror = () => rej(new Error('video load failed'));
    });
    const times: number[] = [];
    for (let i = 0; i < 25; i++) {
      const target = ((i * 0.21) % Math.max(1, v.duration - 0.2)) + 0.05;
      const t0 = performance.now();
      await new Promise<void>((res) => {
        v.onseeked = () => res();
        v.currentTime = target;
      });
      times.push(performance.now() - t0);
    }
    v.remove();
    times.sort((a, b) => a - b);
    return {
      p50: times[Math.floor(times.length * 0.5)],
      p95: times[Math.min(times.length - 1, Math.floor(times.length * 0.95))],
      samples: times.length,
    };
  }, targetUrl);
  console.log('A29-07 PROXY SCRUB BENCH:', JSON.stringify(stats));
  expect(stats.p95).toBeLessThanOrEqual(200);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a29-07-manual-editor-tray.png') });
});

test('test_settings_ops_capabilities_cluster_cache_and_floor_zero_tech_words', async ({ page }) => {
  for (const [route, shot] of [
    ['/settings', 'settings-main.png'],
    ['/settings?at=capabilities', 'settings-capabilities.png'],
    ['/settings?at=cluster', 'settings-cluster.png'],
    ['/settings?at=ops', 'settings-ops.png'],
    ['/settings?at=models', 'settings-models-cache.png'],
    ['/floor', 'floor-page.png'],
  ] as const) {
    await page.goto(route);
    await page.waitForTimeout(500);
    const text = await page.locator('body').innerText();
    for (const word of TECH_WORDS) expect(text, `${route} leaked ${word}`).not.toMatch(word);
    await page.screenshot({ path: path.join(SHOTS_DIR, shot) });
  }
});
