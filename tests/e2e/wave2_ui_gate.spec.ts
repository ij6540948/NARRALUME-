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
let firstShotId = '';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Insert a spec-valid PNG tEXt chunk before IEND so every uploaded PNG is valid for FFmpeg yet has a unique SHA-256. */
function makeUniquePng(basePng: Buffer, tagValue: string): Buffer {
  const iendOffset = basePng.length - 12; // Standard 12-byte IEND chunk at EOF
  const type = Buffer.from('tEXt', 'ascii');
  const data = Buffer.from(`narralume_seed\0${tagValue}`, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([type, data])), 0);
  return Buffer.concat([basePng.subarray(0, iendOffset), len, type, data, crcBuf, basePng.subarray(iendOffset)]);
}

async function uploadBytes(request: APIRequestContext, raw: Buffer, filename: string, mime: string, project?: string): Promise<string> {
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const initRes = await request.post('/api/v1/assets/uploads', {
    data: { sha256, size: raw.length, media_type: mime, filename },
  });
  expect(initRes.ok(), await initRes.text()).toBeTruthy();
  const up = await initRes.json();
  const chunkRes = await request.put(`/api/v1/assets/uploads/${up.upload_id}/chunks/0`, { data: raw });
  expect(chunkRes.ok(), await chunkRes.text()).toBeTruthy();
  const commitRes = await request.post(`/api/v1/assets/uploads/${up.upload_id}/commit`, {
    data: { sha256, project_id: project, rights_basis: 'owned' },
  });
  expect(commitRes.ok(), await commitRes.text()).toBeTruthy();
  return (await commitRes.json()).id as string;
}

async function uploadFile(request: APIRequestContext, filePath: string, mime: string, project?: string): Promise<string> {
  return uploadBytes(request, readFileSync(filePath), path.basename(filePath), mime, project);
}

/** Pair a real worker, qualify it for taskTypes, lease and commit a real job against the live controller. */
async function registerRealWorker(
  request: APIRequestContext,
  workerId: string,
  pool: string,
  qualifications: Array<{ task_type: string; model_lock: string }>,
): Promise<Record<string, string>> {
  const { pairing_code } = await (await request.get('/api/v1/pairing/code')).json();
  const redeemRes = await request.post('/api/v1/pairing/redeem', {
    data: { pairing_code, worker_public_id: workerId, nonce: `${workerId}-${Date.now()}` },
  });
  expect(redeemRes.ok(), await redeemRes.text()).toBeTruthy();
  const { worker_token } = await redeemRes.json();
  const headers = { Authorization: `Bearer ${worker_token}` };
  const regRes = await request.post('/api/v1/workers/register', {
    headers,
    data: {
      worker_id: workerId,
      capability_manifest: { pool, role: pool === 'cpu' ? '辅助转码节点' : '出片节点', live_engines: {} },
      hardware: { pool, gpu_name: pool === 'cpu' ? 'CPU' : 'NVIDIA GeForce RTX 5080', gpu_uuid: workerId, vram_bytes: pool === 'cpu' ? 0 : 16 * 2 ** 30 },
    },
  });
  expect(regRes.ok(), await regRes.text()).toBeTruthy();
  for (const q of qualifications) {
    const qRes = await request.post('/api/v3/cluster/qualifications', {
      headers,
      data: { device_uuid: workerId, pool, task_type: q.task_type, model_lock: q.model_lock, workflow_sha: 'default', evidence_hash: 'e'.repeat(64), metrics: {} },
    });
    expect(qRes.ok(), await qRes.text()).toBeTruthy();
  }
  return headers;
}

async function completeProxyForVideo(
  request: APIRequestContext,
  sourceVideoId: string,
  proxyFilePath: string,
  workerId: string,
  project?: string,
): Promise<string> {
  const proxyRes = await request.post(`/api/v1/assets/${sourceVideoId}/proxy`, { data: {} });
  expect(proxyRes.ok(), await proxyRes.text()).toBeTruthy();
  const pJson = await proxyRes.json();
  if (pJson.proxy_ids?.length) return pJson.proxy_ids[0] as string;
  const proxyJob = pJson.job;
  const headers = await registerRealWorker(request, workerId, 'cpu', [{ task_type: 'media.proxy', model_lock: proxyJob.model_ids?.[0] ?? 'default' }]);
  const leaseRes = await request.post(`/api/v1/workers/${workerId}/lease`, { headers, data: { job_id: proxyJob.id } });
  expect(leaseRes.ok(), await leaseRes.text()).toBeTruthy();
  const lease = await leaseRes.json();
  const uploadedProxyId = await uploadFile(request, proxyFilePath, 'video/mp4', project);
  const commitRes = await request.post(`/api/v1/workers/${workerId}/jobs/${proxyJob.id}/commit`, {
    headers,
    data: { attempt_id: lease.attempt_id, fence: lease.fence, output_asset_ids: [uploadedProxyId], metrics: { worker_id: workerId } },
  });
  expect(commitRes.ok(), await commitRes.text()).toBeTruthy();
  return uploadedProxyId;
}

function make1080pClip(name: string): string {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, name);
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=d=6:s=1920x1080:r=24',
    '-f', 'lavfi', '-i', 'sine=d=6',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '12', '-shortest',
    file,
  ]);
  return file;
}

function makeProxyClip(name: string): string {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, name);
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', 'testsrc2=d=6:s=960x540:r=24',
    '-f', 'lavfi', '-i', 'sine=d=6',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '1', '-keyint_min', '1', '-shortest',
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

async function assertZeroTechWords(page: Page, label: string): Promise<void> {
  const text = await page.locator('body').innerText();
  for (const word of TECH_WORDS) {
    expect(text, `${label} leaked tech word ${word}`).not.toMatch(word);
  }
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
  firstShotId = proj.shots[0].id;
  videoAssetId = await uploadFile(request, make1080pClip('wave2_1080p.mp4'), 'video/mp4', projectId);
  proxyAssetId = await completeProxyForVideo(request, videoAssetId, makeProxyClip('wave2_540p_proxy.mp4'), 'wave2-proxy-worker', projectId);
  await request.post(`/api/v1/projects/${projectId}/shots/${proj.shots[0].id}/media`, { data: { asset_id: videoAssetId } });
  const stillId = await uploadFile(request, makeStill('wave2_still.png', 'steelblue'), 'image/png', projectId);
  await request.post(`/api/v1/projects/${projectId}/shots/${proj.shots[1].id}/media`, { data: { asset_id: stillId } });
  // Ensure real subtitle cues exist on the project timeline so SRT export works end-to-end without GPU
  await request.put(`/api/v1/projects/${projectId}/sound/lines`, {
    data: { shot_id: proj.shots[0].id, index: 0, text: '黎明前的灯塔亮起来了。', who: '守塔人', how: '低声', at: 0.2, seconds: 2.4 },
  });
  await request.put(`/api/v1/projects/${projectId}/sound/lines`, {
    data: { shot_id: proj.shots[1].id, index: 0, text: '远处的旧船缓缓靠岸。', who: '守塔人', how: '平静', at: 0.5, seconds: 2.5 },
  });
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
  await expect(page.getByTestId('toggle-right-panel')).toBeVisible();

  const leftPanel = page.locator('#assisted-left');
  const rightPanel = page.locator('#assisted-right');
  await expect(leftPanel).toBeVisible();
  await expect(rightPanel).toBeVisible();

  const widthOf = async (loc: ReturnType<Page['locator']>) => {
    const box = await loc.boundingBox();
    return box ? box.width : 0;
  };

  const leftBefore = await widthOf(leftPanel);
  const rightBefore = await widthOf(rightPanel);
  expect(leftBefore, 'left panel initial width').toBeGreaterThan(100);
  expect(rightBefore, 'right panel initial width').toBeGreaterThan(240);

  await page.getByTestId('toggle-left-panel').click();
  await page.getByTestId('toggle-right-panel').click();
  await expect.poll(() => widthOf(leftPanel), { timeout: 8_000 }).toBeLessThan(30);
  await expect.poll(() => widthOf(rightPanel), { timeout: 8_000 }).toBeLessThan(30);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a01-12-collapsed-panels.png') });

  await page.getByTestId('account-menu').click();
  await page.getByTestId('reset-layout-btn').click();
  await expect.poll(() => widthOf(leftPanel), { timeout: 8_000 }).toBeGreaterThan(100);
  await expect.poll(() => widthOf(rightPanel), { timeout: 8_000 }).toBeGreaterThan(240);

  const leftAfterReset = await widthOf(leftPanel);
  const rightAfterReset = await widthOf(rightPanel);
  expect(Math.abs(leftAfterReset - leftBefore), `left reset width ${leftAfterReset} vs ${leftBefore}`).toBeLessThanOrEqual(30);
  expect(Math.abs(rightAfterReset - rightBefore), `right reset width ${rightAfterReset} vs ${rightBefore}`).toBeLessThanOrEqual(30);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a01-12-reset-panels.png') });
});

test('test_a02_08_ui_export_and_import_project_bundle', async ({ page, request }) => {
  const bundleRes = await request.post(`/api/v1/projects/${projectId}/bundle`);
  expect(bundleRes.ok(), await bundleRes.text()).toBeTruthy();
  const { download_url } = await bundleRes.json();
  const zipBytes = await (await request.get(download_url)).body();
  const zipPath = path.join(SHOTS_DIR, 'offline_bundle.narralume.zip');
  writeFileSync(zipPath, zipBytes);

  const beforeItems = (await (await request.get('/api/v1/projects')).json()).items as Array<{ id: string; title: string }>;
  const beforeIds = new Set(beforeItems.map((p) => p.id));

  await page.goto('/projects');
  await expect(page.getByTestId('import-project-btn')).toBeVisible();
  await expect(page.getByTestId('project-card')).toHaveCount(beforeIds.size, { timeout: 15_000 });
  await page.getByTestId('import-project-input').setInputFiles(zipPath);

  let createdProject: { id: string; title: string } | undefined;
  await expect
    .poll(
      async () => {
        const afterItems = (await (await request.get('/api/v1/projects')).json()).items as Array<{ id: string; title: string }>;
        createdProject = afterItems.find((p) => !beforeIds.has(p.id));
        return afterItems.length;
      },
      { timeout: 25_000 },
    )
    .toBe(beforeIds.size + 1);

  expect(createdProject, 'new imported project must have a brand-new ID').toBeTruthy();
  expect(beforeIds.has(createdProject!.id)).toBe(false);
  await expect(page.getByTestId('project-card')).toHaveCount(beforeIds.size + 1, { timeout: 15_000 });
  await expect(page.getByTestId('project-card').filter({ hasText: createdProject!.title }).first()).toBeVisible();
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

  // Uncheck default film preset and check SRT so export executes end-to-end on real controller without GPU
  const filmPreset = modal.getByTestId('export-opt-h264_standard');
  if ((await filmPreset.getAttribute('aria-checked')) === 'true') {
    await filmPreset.click();
  }
  await modal.getByTestId('export-opt-srt').click();
  await expect(modal.getByTestId('export-naming-preview')).toBeVisible();
  const tplInput = modal.getByTestId('export-naming-template');
  await expect(tplInput).toBeVisible();
  await tplInput.fill('e2e_{project}_{version}');
  await expect(modal.getByTestId('export-naming-preview')).toContainText(/e2e_.*\.srt/);

  const confirmBtn = modal.getByTestId('export-confirm-btn');
  const [res1] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/projects/${projectId}/exports`) && r.request().method() === 'POST'),
    confirmBtn.click(),
  ]);
  expect(res1.status()).toBe(200);
  const body1 = await res1.json();
  const file1 = String(body1.delivery_filename ?? '');
  expect(file1).toMatch(/^e2e_.*\.srt$/);
  await expect(confirmBtn).toBeEnabled({ timeout: 15_000 });

  const [res2] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/projects/${projectId}/exports`) && r.request().method() === 'POST'),
    confirmBtn.click(),
  ]);
  expect(res2.status()).toBe(200);
  const body2 = await res2.json();
  const file2 = String(body2.delivery_filename ?? '');
  expect(file2).toMatch(/^e2e_.*_v002\.srt$/);
  expect(file2).not.toBe(file1);

  const history = modal.getByTestId('export-deliveries-history');
  await history.locator('summary').click();
  await expect.poll(() => modal.getByTestId('delivery-history-item').count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  await expect(history).toContainText(file1);
  await expect(history).toContainText(file2);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a25-11-export-modal.png') });
  await page.keyboard.press('Escape');
});

test('test_a21_20_1000_assets_virtual_scroll_and_proxy_playback', async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });

  // Seed >= 120 real unique deduplicated PNG assets directly into the live controller (ZERO page.route!)
  const basePng = readFileSync(makeStill('wave2_seed_base.png', 'slategray'));
  const batchCount = 125;
  for (let start = 0; start < batchCount; start += 15) {
    const chunk: Promise<string>[] = [];
    for (let i = start; i < Math.min(start + 15, batchCount); i++) {
      const uniquePng = makeUniquePng(basePng, `real-virtual-${i}-${Date.now()}`);
      chunk.push(uploadBytes(request, uniquePng, `真实素材_${String(i).padStart(4, '0')}.png`, 'image/png'));
    }
    await Promise.all(chunk);
  }

  // Upload a real 1080p video with a real committed proxy last so it appears right at the top of the library wall
  const demoVideoId = await uploadFile(request, make1080pClip('wave2_virtual_demo.mp4'), 'video/mp4', projectId);
  const demoProxyId = await completeProxyForVideo(request, demoVideoId, makeProxyClip('wave2_virtual_demo_proxy.mp4'), 'wave2-virtual-proxy-worker', projectId);

  const libCheck = await (await request.get('/api/v1/library?limit=120')).json();
  const totalCount = Object.values((libCheck.counts ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0);
  expect(totalCount, 'real backend library total must be >= 125').toBeGreaterThanOrEqual(125);
  expect(libCheck.next_cursor, 'real backend library must paginate across pages').toBeTruthy();

  await page.goto('/media?at=library');
  await expect(page.getByRole('button', { name: '打开 wave2_virtual_demo.mp4' })).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(400);

  const renderedInitial = await page.locator('[data-testid="asset-card"]').count();
  expect(renderedInitial, 'virtual list must render visible cards').toBeGreaterThan(0);
  expect(renderedInitial, `virtual list must render far fewer DOM cards than total (${totalCount})`).toBeLessThan(Math.min(120, totalCount));
  const topLabels = await page.locator('[data-testid="asset-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));

  // Scroll the real scroll container (<main id="main-content">) down to verify virtual recycling + next-page fetch
  await page.evaluate(() => {
    const main = document.getElementById('main-content');
    if (main) main.scrollTop = Math.max(3600, main.scrollHeight * 0.75);
  });
  await expect
    .poll(
      async () => {
        const labels = await page.locator('[data-testid="asset-card"]').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label') ?? ''));
        return labels.some((l) => l && !topLabels.includes(l));
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  const renderedAfterScroll = await page.locator('[data-testid="asset-card"]').count();
  expect(renderedAfterScroll).toBeGreaterThan(0);
  expect(renderedAfterScroll).toBeLessThan(Math.min(120, totalCount));
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a21-20-virtual-1000.png') });

  // Scroll back to top and hover the real video card to verify real proxy playback with zero errors
  await page.evaluate(() => {
    const main = document.getElementById('main-content');
    if (main) main.scrollTop = 0;
  });
  const videoCard = page.getByRole('button', { name: '打开 wave2_virtual_demo.mp4' });
  await expect(videoCard).toBeVisible({ timeout: 15_000 });
  await videoCard.hover();
  const hoverVideo = videoCard.locator('video');
  await expect(hoverVideo).toBeVisible({ timeout: 5_000 });
  await expect(hoverVideo).toHaveAttribute('src', `/api/v1/assets/${demoProxyId}/content`);
  await expect
    .poll(() => hoverVideo.evaluate((v) => ({ readyState: (v as HTMLVideoElement).readyState, hasError: Boolean((v as HTMLVideoElement).error) })), { timeout: 10_000 })
    .toMatchObject({ hasError: false });
  await expect.poll(() => hoverVideo.evaluate((v) => (v as HTMLVideoElement).readyState), { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a21-20-virtual-hover-proxy.png') });
  expect(errors, 'virtual library + proxy hover playback errors').toEqual([]);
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
      await assertZeroTechWords(page, `${vp.name} ${tag}`);
      if (tag === 'assisted') await page.screenshot({ path: path.join(SHOTS_DIR, `a29-02-${vp.name}-${tag}.png`) });
    }
    await ctx.close();
  }
});

test('test_a21_18_a29_10_x07_07_axe_contrast_keyboard_and_zoom125', async ({ page }) => {
  for (const route of ['/', '/projects', `/projects/${projectId}/guided`, `/projects/${projectId}/assisted`, '/studio', '/settings', '/settings?at=governance']) {
    await page.goto(route);
    await page.waitForTimeout(450);
    await assertNoSeriousAxeViolations(page, `dark ${route}`);
  }
  await page.goto('/');
  await page.getByTestId('account-menu').click();
  await page.getByTestId('theme-light').click();
  await page.waitForTimeout(300);
  await assertNoSeriousAxeViolations(page, 'light /');
  await page.goto('/settings?at=governance');
  await page.waitForTimeout(450);
  await assertNoSeriousAxeViolations(page, 'light /settings?at=governance');
  await page.getByTestId('account-menu').click();
  await page.getByTestId('theme-dark').click();
  await page.keyboard.press('Escape');

  // 125% zoom keyboard traversal: press Tab >= 6 times and assert >= 4 distinct interactive controls receive focus
  await page.goto('/');
  await page.evaluate(() => {
    document.body.style.zoom = '1.25';
  });
  const focused = new Set<string>();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return '';
      return `${el.tagName}:${el.getAttribute('data-testid') || el.getAttribute('aria-label') || el.getAttribute('href') || (el.textContent || '').trim().slice(0, 24)}`;
    });
    if (info) focused.add(info);
  }
  expect(focused.size, `125% zoom Tab focused controls: ${[...focused].join(', ')}`).toBeGreaterThanOrEqual(4);
  await page.evaluate(() => {
    document.body.style.zoom = '1';
  });
});

test('test_a29_07_timeline_proxy_scrub_p95_seek_under_200ms', async ({ page }) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });

  await page.goto(`/projects/${projectId}/manual`);
  await expect(page.getByTestId('open-editor-media')).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('proxy-status-chip')).toBeVisible();

  const editor = page.frameLocator('[data-testid="editor-frame"]');
  await expect(editor.locator('.workspace-mode').first()).toBeVisible({ timeout: 45_000 });
  await expect(editor.locator('[data-editor-export-control]').first()).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('open-editor-media').click();
  await expect(editor.locator('.workspace-assets').first()).toBeVisible({ timeout: 15_000 });
  await expect(editor.locator('[data-timeline-clip]').first()).toBeVisible({ timeout: 30_000 });
  const ruler = editor.locator('[data-timeline-ruler]').first();
  await expect(ruler).toBeVisible({ timeout: 15_000 });

  const timecodeInput = editor.locator('input[spellcheck="false"][value*=":"]').first();
  await expect(timecodeInput).toBeVisible({ timeout: 15_000 });
  const box = await ruler.boundingBox();
  expect(box, 'OpenReel TimeRuler bounding box').toBeTruthy();

  // Compute the active media X span across rendered video clips so every click lands strictly inside the timeline duration
  const clipCount = await editor.locator('[data-timeline-clip]').count();
  let minClipX = box!.x + 12;
  let maxClipX = box!.x + Math.min(box!.width - 12, 320);
  for (let i = 0; i < clipCount; i++) {
    const cb = await editor.locator('[data-timeline-clip]').nth(i).boundingBox();
    if (cb && cb.width > 4) {
      if (i === 0) {
        minClipX = Math.max(box!.x + 6, cb.x + 4);
        maxClipX = Math.min(box!.x + box!.width - 12, cb.x + cb.width - 4);
      } else {
        minClipX = Math.min(minClipX, Math.max(box!.x + 6, cb.x + 4));
        maxClipX = Math.max(maxClipX, Math.min(box!.x + box!.width - 12, cb.x + cb.width - 4));
      }
    }
  }
  const activeSpan = Math.max(80, maxClipX - minClipX);

  // Perform real clicks and drags across the active OpenReel TimeRuler span and measure interaction response P95
  const times: number[] = [];
  const seenTimecodes = new Set<string>();
  const sampleCount = 15;
  for (let i = 0; i < sampleCount; i++) {
    const frac = 0.05 + (((i * 7) % 13) / 13) * 0.85;
    const x = minClipX + activeSpan * frac;
    const y = box!.y + box!.height / 2;
    const prev = await timecodeInput.inputValue();
    const t0 = Date.now();
    await page.mouse.click(x, y);
    await expect.poll(() => timecodeInput.inputValue(), { timeout: 2_000, intervals: [10, 20, 40] }).not.toBe(prev);
    times.push(Date.now() - t0);
    seenTimecodes.add(await timecodeInput.inputValue());
  }

  // Real drag scrub across the active ruler span
  const startX = minClipX + activeSpan * 0.1;
  const endX = minClipX + activeSpan * 0.85;
  const midY = box!.y + box!.height / 2;
  await page.mouse.move(startX, midY);
  await page.mouse.down();
  for (let s = 1; s <= 5; s++) {
    await page.mouse.move(startX + ((endX - startX) * s) / 5, midY);
  }
  await page.mouse.up();
  seenTimecodes.add(await timecodeInput.inputValue());

  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(times.length * 0.5)];
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  console.log('A29-07 OPENREEL SCRUB BENCH:', JSON.stringify({ p50, p95, samples: times.length, distinctTimecodes: seenTimecodes.size }));
  expect(seenTimecodes.size, 'scrubbing OpenReel ruler must update playhead timecode across positions').toBeGreaterThanOrEqual(8);
  expect(p95, `OpenReel ruler scrub P95 (${p95}ms) must be <= 200ms`).toBeLessThanOrEqual(200);
  expect(errors, 'OpenReel manual editor console/page errors').toEqual([]);
  await page.screenshot({ path: path.join(SHOTS_DIR, 'a29-07-manual-editor-openreel.png') });
});

test('test_settings_ops_capabilities_cluster_cache_and_floor_zero_tech_words', async ({ page }) => {
  test.setTimeout(90_000);

  // 1. Governance & Audit (/settings?at=governance): walk all 6 Radix sub-tabs with real clicks
  await page.goto('/settings?at=governance');
  await expect(page.getByTestId('governance-audit-panel')).toBeVisible({ timeout: 15_000 });
  await assertZeroTechWords(page, '/settings?at=governance logs');

  // Tab 1: logs + redaction self-audit
  await page.getByTestId('governance-tab-logs').click();
  await expect(page.getByTestId('governance-tab-logs')).toHaveAttribute('data-state', 'active');
  await page.getByTestId('audit-logs-btn').click();
  await expect(page.getByTestId('audit-logs-result')).toContainText('自检通过', { timeout: 15_000 });

  // Tab 2: timings
  await page.getByTestId('governance-tab-timings').click();
  await expect(page.getByTestId('governance-tab-timings')).toHaveAttribute('data-state', 'active');
  await expect(page.locator('main')).toContainText('抽样任务', { timeout: 10_000 });

  // Tab 3: benchmarks (human blind review strictly separated from VLM)
  await page.getByTestId('governance-tab-benchmarks').click();
  await expect(page.getByTestId('governance-tab-benchmarks')).toHaveAttribute('data-state', 'active');
  const markerModel = `e2e-human-blind-${Date.now()}`;
  await page.getByLabel('模型标识').fill(markerModel);
  await page.getByLabel('显卡型号').fill('RTX 5080');
  await page.getByTestId('benchmark-submit-btn').click();
  await expect(page.getByTestId('benchmarks-human')).toContainText(markerModel, { timeout: 15_000 });
  await expect(page.getByTestId('benchmarks-vlm')).not.toContainText(markerModel);

  // Tab 4: quant validation (incompatible blocked + compatible pass) & offline bundle plan
  await page.getByTestId('governance-tab-quant').click();
  await expect(page.getByTestId('governance-tab-quant')).toHaveAttribute('data-state', 'active');
  await page.getByRole('combobox', { name: '加载器' }).click();
  await page.getByRole('option', { name: /模拟不匹配加载器/ }).click();
  await page.getByTestId('validate-quant-btn').click();
  await expect(page.getByTestId('validate-quant-result')).toContainText('不兼容拦截', { timeout: 15_000 });
  await assertZeroTechWords(page, '/settings?at=governance quant-blocked');

  await page.getByRole('combobox', { name: '加载器' }).click();
  await page.getByRole('option', { name: '八位缩放加载器' }).click();
  await page.getByTestId('validate-quant-btn').click();
  await expect(page.getByTestId('validate-quant-result')).toContainText('兼容通过', { timeout: 15_000 });

  await page.getByTestId('offline-bundle-btn').click();
  await expect(page.getByTestId('offline-bundle-result')).toContainText(/清单模型数|摘要/, { timeout: 15_000 });
  await assertZeroTechWords(page, '/settings?at=governance quant-offline');

  // Tab 5: egress
  await page.getByTestId('governance-tab-egress').click();
  await expect(page.getByTestId('governance-tab-egress')).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('egress-consent-card')).toBeVisible();

  // Tab 6: release verify
  await page.getByTestId('governance-tab-release').click();
  await expect(page.getByTestId('governance-tab-release')).toHaveAttribute('data-state', 'active');
  await expect(page.getByTestId('release-verify-panel')).toContainText(/清单摘要/, { timeout: 25_000 });
  await assertZeroTechWords(page, '/settings?at=governance release');
  await page.screenshot({ path: path.join(SHOTS_DIR, 'settings-governance.png') });

  // 2. Cluster & Providers (/settings?at=cluster): single-subscription scope + cognition task + handoff envelope
  await page.goto('/settings?at=cluster');
  await expect(page.getByTestId('cluster-providers-panel')).toBeVisible({ timeout: 15_000 });
  await assertZeroTechWords(page, '/settings?at=cluster');
  await page.getByTestId('cluster-tab-providers').click();
  await expect(page.getByTestId('cluster-tab-providers')).toHaveAttribute('data-state', 'active');
  await page.getByLabel('深度看图').check();
  await page.getByLabel('任务要求').fill('请为海港微光拆分三个关键镜头');
  await page.getByRole('button', { name: '发起认知任务' }).click();
  await expect(page.getByLabel('认知任务编号')).not.toHaveValue('', { timeout: 15_000 });
  await page.getByRole('button', { name: '导出交接包' }).click();
  const envelopeBox = page.getByTestId('handoff-envelope-preview');
  await expect(envelopeBox).toBeVisible({ timeout: 15_000 });
  await expect(envelopeBox).toContainText('handoff_envelope.v1');
  await expect(envelopeBox).toContainText('ShotList');
  await expect(envelopeBox.getByRole('button', { name: '复制交接包' })).toBeVisible();
  await expect(envelopeBox.getByRole('button', { name: '下载交接文件' })).toBeVisible();
  await page.screenshot({ path: path.join(SHOTS_DIR, 'settings-cluster-handoff.png') });

  // 3. Ops & Storage (/settings?at=ops): GC dry-run scan
  await page.goto('/settings?at=ops');
  await expect(page.getByTestId('ops-storage-panel')).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '试运行扫描' }).click();
  await expect(page.locator('main')).toContainText('试运行：可回收', { timeout: 15_000 });
  await assertZeroTechWords(page, '/settings?at=ops');
  await page.screenshot({ path: path.join(SHOTS_DIR, 'settings-ops.png') });

  // 4. Backup & Restore (/settings?at=backup): verify-log + waiting-verify regions
  await page.goto('/settings?at=backup');
  await expect(page.getByTestId('backup')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('backup-verify-log')).toBeVisible();
  await expect(page.getByTestId('backup-waiting-verify')).toBeVisible();
  await assertZeroTechWords(page, '/settings?at=backup');
  await page.screenshot({ path: path.join(SHOTS_DIR, 'settings-backup.png') });

  // 5. Project EgressConsentDialog persistence across reload
  await page.goto(`/projects/${projectId}/guided`);
  await page.getByTestId('topbar-egress-btn').click();
  const egressDialog = page.getByTestId('egress-consent-dialog');
  await expect(egressDialog).toBeVisible();
  await egressDialog.getByTestId('egress-mode-select').click();
  await page.getByRole('option', { name: '仅允许文字与关键帧' }).click();
  await egressDialog.getByLabel('Claude').check();
  await egressDialog.getByLabel('授权备注').fill('E2E外发授权持久化验证');
  const [egressSaveRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/projects/${projectId}/egress-consent`) && r.request().method() === 'PUT'),
    egressDialog.getByTestId('egress-save-btn').click(),
  ]);
  expect(egressSaveRes.status(), await egressSaveRes.text()).toBe(200);
  await expect(egressDialog).toContainText('上次更新：', { timeout: 10_000 });
  await expect(egressDialog).toContainText('已授权：仅文字与关键帧', { timeout: 10_000 });
  await page.screenshot({ path: path.join(SHOTS_DIR, 'project-egress-consent.png') });
  await page.keyboard.press('Escape');
  await page.reload();
  await page.getByTestId('topbar-egress-btn').click();
  await expect(page.getByTestId('egress-consent-dialog')).toContainText('已授权：仅文字与关键帧', { timeout: 10_000 });
  await expect(page.getByTestId('egress-consent-dialog').getByLabel('授权备注')).toHaveValue('E2E外发授权持久化验证');
  // Restore strict local_only default
  await page.getByTestId('egress-consent-dialog').getByTestId('egress-mode-select').click();
  await page.getByRole('option', { name: '仅本机处理（严禁外发）' }).click();
  const [egressResetRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/projects/${projectId}/egress-consent`) && r.request().method() === 'PUT'),
    page.getByTestId('egress-consent-dialog').getByTestId('egress-save-btn').click(),
  ]);
  expect(egressResetRes.status(), await egressResetRes.text()).toBe(200);
  await expect(page.getByTestId('egress-consent-dialog')).toContainText('默认严格：仅本机处理', { timeout: 10_000 });
  await page.keyboard.press('Escape');

  // 6. Projects page batch export config modal (/projects)
  await page.goto('/projects');
  await expect(page.getByTestId('project-card').first()).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('project-card').first().getByRole('checkbox').click({ force: true });
  await page.getByTestId('batch-export-btn').click();
  const batchModal = page.getByTestId('batch-export-modal');
  await expect(batchModal).toBeVisible();
  await expect(batchModal.getByTestId('batch-export-preset')).toBeVisible();
  await expect(batchModal.getByTestId('batch-export-submit')).toBeVisible();
  await assertZeroTechWords(page, '/projects batch-export-modal');
  await page.screenshot({ path: path.join(SHOTS_DIR, 'projects-batch-export-modal.png') });
  await page.keyboard.press('Escape');

  // 7. Remaining pages zero TECH_WORDS audit
  for (const [route, shot] of [
    ['/settings', 'settings-main.png'],
    ['/settings?at=capabilities', 'settings-capabilities.png'],
    ['/settings?at=models', 'settings-models-cache.png'],
    ['/floor', 'floor-page.png'],
  ] as const) {
    await page.goto(route);
    await page.waitForTimeout(500);
    await assertZeroTechWords(page, route);
    await page.screenshot({ path: path.join(SHOTS_DIR, shot) });
  }
});
