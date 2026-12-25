import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * S4B 全栈真浏览器 E2E 验收套件（V4 S1–S3 商业闭环）：
 * 直连真实 FastAPI + 真实 PostgreSQL + 真实 Temporal + 真实 apps/web/dist + 真 Chrome。
 * 零 page.route 假数据，每个用例验证真实页面交互、真实数据库/接口持久化、
 * 零 TECH_WORDS、零横向溢出、零 console/pageerror，并产出 Dark/Light 双皮肤截图。
 */
const ROOT = path.resolve(__dirname, '../..');
const SHOTS_DIR = path.join(ROOT, 'test-results/visual-audit/s4');
const TECH_WORDS = [
  /\bCFG\b/i,
  /\bSampler\b/i,
  /\bDenoise\b/i,
  /LoRA/i,
  /ComfyUI/i,
  /JSON/i,
  /localhost/i,
  /sageattn/i,
  /NVFP4/i,
  /GGUF/i,
  /undefined|NaN|\[object/,
];

const ALL_VIRAL_TABS = ['launch', 'series-ref', 'overseas', 'recipes', 'monitor', 'compare', 'radar'] as const;

const ALL_SCOPES = [
  'single_specialty',
  'single_shot',
  'single_clip',
  'single_video',
  'single_episode',
  'selected_episodes',
  'full_series',
  'multi_series_queue',
  'batch_variants',
] as const;

const ALL_SOURCES = [
  'original',
  'existing_script',
  'unfinished_script',
  'novel_split',
  'single_reference',
  'reference_series',
  'viral_structure',
  'multi_reference',
  'overseas_localize',
  'existing_project_recipe',
] as const;

const ALL_STRATEGIES = [
  'script_first',
  'progressive_creation',
  'low_cost_validation',
  'partial_trial',
  'pilot_then_scale',
  'rolling_writing',
  'rolling_production',
  'efficiency_first',
  'quality_first',
  'multi_variant',
  'verified_recipe_direct',
] as const;

function makeVideoClip(name: string, hue: string, durationSec = 4): string {
  mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, name);
  execFileSync('ffmpeg', [
    '-v', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=d=${durationSec}:s=640x360:r=24,hue=h=${hue}`,
    '-f', 'lavfi', '-i', `sine=frequency=${440 + (Number(hue) || 0)}:d=${durationSec}`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '12',
    '-c:a', 'aac', '-shortest',
    file,
  ]);
  return file;
}

async function uploadVideo(
  request: APIRequestContext,
  filePath: string,
  options: { projectId?: string; rightsBasis?: string } = {},
): Promise<{ id: string; sha256: string }> {
  const raw = readFileSync(filePath);
  const sha256 = createHash('sha256').update(raw).digest('hex');
  const initRes = await request.post('/api/v1/assets/uploads', {
    data: { sha256, size: raw.length, media_type: 'video/mp4', filename: path.basename(filePath) },
  });
  expect(initRes.ok(), await initRes.text()).toBeTruthy();
  const up = await initRes.json();
  const chunkRes = await request.put(`/api/v1/assets/uploads/${up.upload_id}/chunks/0`, { data: raw });
  expect(chunkRes.ok(), await chunkRes.text()).toBeTruthy();
  const commitRes = await request.post(`/api/v1/assets/uploads/${up.upload_id}/commit`, {
    data: {
      sha256,
      ...(options.projectId ? { project_id: options.projectId } : {}),
      rights_basis: options.rightsBasis ?? 'owned',
    },
  });
  expect(commitRes.ok(), await commitRes.text()).toBeTruthy();
  const committed = await commitRes.json();
  return { id: String(committed.id), sha256: String(committed.sha256 || sha256) };
}

async function registerCpuWorker(
  request: APIRequestContext,
  workerId: string,
  taskTypes: string[],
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
      capability_manifest: { pool: 'cpu', role: '辅助发布节点', live_engines: {} },
      hardware: { pool: 'cpu', gpu_name: 'CPU', gpu_uuid: workerId, vram_bytes: 0 },
    },
  });
  expect(regRes.ok(), await regRes.text()).toBeTruthy();
  for (const task_type of taskTypes) {
    const qRes = await request.post('/api/v3/cluster/qualifications', {
      headers,
      data: {
        device_uuid: workerId,
        pool: 'cpu',
        task_type,
        model_lock: 'default',
        workflow_sha: 'default',
        evidence_hash: 'c'.repeat(64),
        metrics: {},
      },
    });
    expect(qRes.ok(), await qRes.text()).toBeTruthy();
  }
  return headers;
}

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });
  return errors;
}

async function assertCleanPage(page: Page, label: string): Promise<void> {
  await expect(page.locator('header').first()).toContainText('叙光');
  await expect(page.locator('main')).not.toBeEmpty();
  expect(await page.locator('header a[href="/"] svg').count(), `${label} single brand logo`).toBe(1);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${label} horizontal overflow (${overflow}px)`).toBeLessThanOrEqual(0);
  const text = await page.locator('body').innerText();
  for (const word of TECH_WORDS) {
    expect(text, `${label} leaked tech word ${word}`).not.toMatch(word);
  }
}

async function switchTheme(page: Page, theme: 'dark' | 'light'): Promise<void> {
  const expectedBg = theme === 'dark' ? 'rgb(23, 24, 27)' : 'rgb(242, 244, 248)';
  const currentBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  if (currentBg === expectedBg) return;
  await page.getByTestId('account-menu').click();
  await page.getByTestId(theme === 'dark' ? 'theme-dark' : 'theme-light').click();
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe(expectedBg);
  await page.keyboard.press('Escape');
}

async function selectRadixOption(page: Page, triggerTestId: string, optionLabel: string | RegExp): Promise<void> {
  const trigger = page.getByTestId(triggerTestId);
  await expect(trigger).toBeVisible({ timeout: 15_000 });
  const currentText = (await trigger.innerText()).trim();
  const alreadySelected =
    typeof optionLabel === 'string' ? currentText.includes(optionLabel) : optionLabel.test(currentText);
  if (alreadySelected) return;
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const option = page.getByRole('option', { name: optionLabel }).first();
  await expect(option).toBeVisible({ timeout: 10_000 });
  await option.click();
}

let regressionProjectId = '';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('narralume.tour.seen', 'yes');
    window.localStorage.setItem('narralume-locale', 'zh-CN');
  });
});

test.beforeAll(async ({ request }) => {
  mkdirSync(SHOTS_DIR, { recursive: true });
  await expect
    .poll(async () => (await (await request.get('/api/v1/health')).json()).orchestrator.connected, { timeout: 45_000 })
    .toBe(true);
  const projRes = await request.post('/api/v1/projects', {
    data: { title: 'S4B回归基线项目', prompt: '黎明雨巷里的咖啡馆重逢' },
  });
  expect(projRes.ok(), await projRes.text()).toBeTruthy();
  regressionProjectId = (await projRes.json()).id;
});

test('1. 独立一级 /viral 爆款商业专区 7 页签 + Dark/Light 双皮肤 + 1366/1600 无溢出 + 原有入口零回归', async ({ page }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);

  await page.goto('/');
  await expect(page.getByTestId('nav-viral')).toBeVisible();
  await page.getByTestId('nav-viral').click();
  await expect(page).toHaveURL(/\/viral/);
  await switchTheme(page, 'dark');

  // 1600px Dark: iterate all 7 tabs
  await page.setViewportSize({ width: 1600, height: 1000 });
  for (const tab of ALL_VIRAL_TABS) {
    const trigger = page.getByTestId(`viral-tab-${tab}`);
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(trigger).toHaveAttribute('data-state', 'active');
    await expect(page).toHaveURL(new RegExp(`/viral\\?tab=${tab}`));
    await page.waitForTimeout(350);
    await assertCleanPage(page, `dark 1600 /viral?tab=${tab}`);
  }
  await page.getByTestId('viral-tab-launch').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-viral-launch-dark.png') });
  await page.getByTestId('viral-tab-radar').click();
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-viral-radar-dark.png') });

  // 1366px Dark: verify all 7 tabs have zero horizontal overflow
  await page.setViewportSize({ width: 1366, height: 768 });
  for (const tab of ALL_VIRAL_TABS) {
    await page.getByTestId(`viral-tab-${tab}`).click();
    await page.waitForTimeout(250);
    await assertCleanPage(page, `dark 1366 /viral?tab=${tab}`);
  }
  await page.setViewportSize({ width: 1600, height: 1000 });

  // Light theme (#F2F4F8) visual audit on /viral tabs
  await switchTheme(page, 'light');
  for (const [tab, shot] of [
    ['launch', '01-viral-launch-light.png'],
    ['overseas', '01-viral-overseas-light.png'],
    ['recipes', '01-viral-recipes-light.png'],
    ['monitor', '01-viral-monitor-light.png'],
    ['compare', '01-viral-compare-light.png'],
  ] as const) {
    await page.getByTestId(`viral-tab-${tab}`).click();
    await page.waitForTimeout(300);
    await assertCleanPage(page, `light 1600 /viral?tab=${tab}`);
    await page.screenshot({ path: path.join(SHOTS_DIR, shot) });
  }
  await switchTheme(page, 'dark');

  // Verify existing top-level routes and 4 creation modes have zero regression
  for (const route of ['/media', '/projects', '/flows', '/studio']) {
    await page.goto(route);
    await page.waitForTimeout(350);
    await assertCleanPage(page, `regression ${route}`);
  }
  await page.goto(`/projects/${regressionProjectId}/guided`);
  for (const [modeId, pathPart] of [
    ['mode-guided', 'guided'],
    ['mode-assisted', 'assisted'],
    ['mode-manual', 'manual'],
    ['mode-auto', 'auto'],
  ] as const) {
    await page.getByTestId(modeId).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${regressionProjectId}/${pathPart}`));
    await page.waitForTimeout(300);
    if (pathPart !== 'manual') {
      await assertCleanPage(page, `regression mode ${pathPart}`);
    }
  }
  expect(errors, 'Test 1 console/page errors').toEqual([]);
});

test('2. 统一渐进开工台 9x10x11 全矩阵 + 黄金配方闭环 + overseas_localize 导流', async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);

  // Seed real series + 2 episodes + real golden recipe in PostgreSQL
  const seriesRes = await request.post('/api/v1/series', {
    data: { title: 'S4B矩阵连拍短剧', logline: '双时空渡口悬疑连载' },
  });
  expect(seriesRes.ok(), await seriesRes.text()).toBeTruthy();
  const seriesId = (await seriesRes.json()).id as string;

  for (const epNum of [1, 2]) {
    const epRes = await request.post('/api/v1/projects', {
      data: {
        title: `S4B矩阵连拍第${epNum}集`,
        prompt: `第${epNum}集：雨夜渡口反转开场`,
        series_id: seriesId,
        episode_number: epNum,
      },
    });
    expect(epRes.ok(), await epRes.text()).toBeTruthy();
  }

  const recipeCreate = await request.post('/api/v3/recipes', {
    data: { editable_features: [{ trait: '三秒高反转黄金出海钩子', kind: 'hook' }] },
  });
  expect(recipeCreate.ok(), await recipeCreate.text()).toBeTruthy();
  const recipeId = (await recipeCreate.json()).recipe_id as string;

  const promoRes = await request.post(`/api/v3/recipes/${recipeId}/lifecycle`, {
    data: { action: 'promote_golden', reason: 'S4B自动化闭环晋升' },
  });
  expect(promoRes.ok(), await promoRes.text()).toBeTruthy();

  // Search golden recipe on /viral?tab=recipes and click "用此配方开工"
  await page.goto('/viral?tab=recipes');
  await page.getByTestId('recipe-search-input').fill('三秒高反转黄金出海钩子');
  const recipeRow = page.getByTestId(`recipe-item-${recipeId}`);
  await expect(recipeRow).toBeVisible({ timeout: 15_000 });
  await expect(recipeRow).toContainText('黄金配方');
  await page.getByTestId(`recipe-use-${recipeId}`).click();

  // Confirm navigation to /viral?tab=launch with golden recipe & preset synced
  await expect(page).toHaveURL(/\/viral\?tab=launch/);
  await expect(page.getByTestId('unified-workbench')).toBeVisible();
  await expect(page.getByTestId('preset-golden_direct')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('scope-single_episode')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('source-existing_project_recipe')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('strategy-verified_recipe_direct')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('unified-workbench')).toContainText('已绑定黄金配方：三秒高反转黄金出海钩子');

  // Expand full 9x10x11 matrix and verify every single scope, source & strategy button exists and is enabled
  const toggleBtn = page.getByTestId('workbench-matrix-toggle');
  await toggleBtn.click();
  await expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
  for (const id of ALL_SCOPES) {
    await expect(page.getByTestId(`scope-${id}`), `scope-${id}`).toBeVisible();
    await expect(page.getByTestId(`scope-${id}`), `scope-${id} enabled`).toBeEnabled();
  }
  for (const id of ALL_SOURCES) {
    await expect(page.getByTestId(`source-${id}`), `source-${id}`).toBeVisible();
    await expect(page.getByTestId(`source-${id}`), `source-${id} enabled`).toBeEnabled();
  }
  for (const id of ALL_STRATEGIES) {
    await expect(page.getByTestId(`strategy-${id}`), `strategy-${id}`).toBeVisible();
    await expect(page.getByTestId(`strategy-${id}`), `strategy-${id} enabled`).toBeEnabled();
  }
  await assertCleanPage(page, 'workbench expanded 9x10x11');
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-workbench-9x10x11-dark.png') });

  // Choose full_series + existing_project_recipe + verified_recipe_direct + our seeded series, then launch!
  await page.getByTestId('scope-full_series').click();
  await selectRadixOption(page, 'workbench-series-select', 'S4B矩阵连拍短剧');
  await expect(page.getByTestId('workbench-launch-btn')).toContainText('启动整剧连拍并实时监控');

  const [produceRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/series/${seriesId}/produce`) && r.request().method() === 'POST'),
    page.getByTestId('workbench-launch-btn').click(),
  ]);
  expect(produceRes.status(), await produceRes.text()).toBe(200);

  // Confirm switch to monitor and verify production_policy persisted in PostgreSQL
  await expect(page).toHaveURL(new RegExp(`/viral\\?tab=monitor&series=${seriesId}`));
  const statusRes = await request.get(`/api/v1/series/${seriesId}/production-status`);
  expect(statusRes.ok(), await statusRes.text()).toBeTruthy();
  const statusJson = await statusRes.json();
  expect(statusJson.production_policy).toMatchObject({
    scope: 'full_series',
    source: 'existing_project_recipe',
    strategy: 'verified_recipe_direct',
    recipe_id: recipeId,
  });
  expect(statusJson.production_run?.workflow_id).toBeTruthy();

  // Gracefully stop the test series workflow run so background Temporal jobs stay clean
  await request.post(`/api/v1/series/${seriesId}/control`, { data: { action: 'stop', reason: 'S4B测试结束清理' } });

  // Verify overseas_dub preset & overseas_localize source auto-route to /viral?tab=overseas
  await page.goto('/viral?tab=launch');
  await page.getByTestId('preset-overseas_dub').click();
  await expect(page.getByTestId('source-overseas_localize')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('workbench-launch-btn')).toContainText('前往海外批量译制台');
  await page.getByTestId('workbench-launch-btn').click();
  await expect(page).toHaveURL(/\/viral\?tab=overseas/);
  await expect(page.getByTestId('overseas-dubbing-panel')).toBeVisible();

  await assertCleanPage(page, 'overseas redirect target');
  expect(errors, 'Test 2 console/page errors').toEqual([]);
});

test('3. 整剧实时监控 + 静态圣经真删除防复活（P0-3）+ 动态账本乐观锁 409', async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = trackErrors(page);

  const sRes = await request.post('/api/v1/series', {
    data: { title: 'S4B圣经与账本测试剧', logline: '检验静态圣经词条删除不复活与乐观锁' },
  });
  expect(sRes.ok(), await sRes.text()).toBeTruthy();
  const seriesId = (await sRes.json()).id as string;

  for (const epNum of [1, 2]) {
    await request.post('/api/v1/projects', {
      data: { title: `圣经测试第${epNum}集`, prompt: `第${epNum}集测试`, series_id: seriesId, episode_number: epNum },
    });
  }

  await page.goto(`/viral?tab=monitor&series=${seriesId}`);
  await expect(page.getByTestId('series-live-monitor')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('monitor-episode-1')).toBeVisible();
  await expect(page.getByTestId('monitor-episode-2')).toBeVisible();
  await assertCleanPage(page, 'series monitor dark');
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-series-monitor-dark.png') });

  // Open SeriesBibleDialog -> add 2 glossary terms -> save -> verify DB
  await page.getByTestId('series-bible-toolbar-btn').click();
  const dialog = page.getByTestId('series-bible-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('bible-world-rules').fill('架空江南雨夜水乡，严禁现代电子设备。');
  await dialog.getByLabel('原词条').first().fill('渡口老陈');
  await dialog.getByLabel('标准译法或统一称呼').first().fill('Old Chen');
  await dialog.getByTestId('bible-add-term').click();
  await dialog.getByLabel('原词条').nth(1).fill('待删除临时词条');
  await dialog.getByLabel('标准译法或统一称呼').nth(1).fill('Temp Term Delete');

  const [save1] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/series/${seriesId}`) && r.request().method() === 'PATCH'),
    dialog.getByTestId('bible-save-btn').click(),
  ]);
  expect(save1.status(), await save1.text()).toBe(200);
  await expect(dialog).toBeHidden();

  const ledgerAfterAdd = await (await request.get(`/api/v1/series/${seriesId}/ledger`)).json();
  expect(ledgerAfterAdd.static_bible.glossary).toMatchObject({
    渡口老陈: 'Old Chen',
    待删除临时词条: 'Temp Term Delete',
  });

  // Reopen SeriesBibleDialog -> delete '待删除临时词条' -> save -> reload -> confirm zero resurrection
  await page.getByTestId('series-bible-toolbar-btn').click();
  await expect(dialog).toBeVisible();
  const termItems = dialog.locator('ul li');
  await expect(termItems).toHaveCount(2);
  let deletedRow = false;
  for (let i = 0; i < 2; i++) {
    const val = await termItems.nth(i).getByLabel('原词条').inputValue();
    if (val === '待删除临时词条') {
      await termItems.nth(i).getByRole('button', { name: '删除词条' }).click();
      deletedRow = true;
      break;
    }
  }
  expect(deletedRow, 'located temp glossary row to delete').toBe(true);
  await expect(termItems).toHaveCount(1);

  const [save2] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/series/${seriesId}`) && r.request().method() === 'PATCH'),
    dialog.getByTestId('bible-save-btn').click(),
  ]);
  expect(save2.status(), await save2.text()).toBe(200);
  await expect(dialog).toBeHidden();

  // Reload page & reopen dialog + query real PostgreSQL
  await page.reload();
  await expect(page.getByTestId('series-live-monitor')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('series-bible-toolbar-btn').click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('ul li')).toHaveCount(1);
  await expect(dialog.getByLabel('原词条').first()).toHaveValue('渡口老陈');
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-series-bible-dialog-dark.png') });
  await page.keyboard.press('Escape');

  const ledgerAfterDelete = await (await request.get(`/api/v1/series/${seriesId}/ledger`)).json();
  expect(ledgerAfterDelete.static_bible.glossary).toEqual({ 渡口老陈: 'Old Chen' });
  expect('待删除临时词条' in ledgerAfterDelete.static_bible.glossary).toBe(false);

  // Dynamic ledger optimistic locking: increment rev & reject stale revision with 409
  const rev0 = Number(ledgerAfterDelete.ledger_revision ?? 0);
  const commitOk = await request.post(`/api/v1/series/${seriesId}/ledger/commit`, {
    data: {
      expected_ledger_revision: rev0,
      episode_number: 1,
      episode_ending: '老陈将青铜密匣藏入旧木船暗格',
      character_states: { 渡口老陈: '警惕戒备' },
      author: '总编剧',
    },
  });
  expect(commitOk.status(), await commitOk.text()).toBe(200);
  const committed = await commitOk.json();
  expect(committed.ledger_revision).toBe(rev0 + 1);

  const commitStale = await request.post(`/api/v1/series/${seriesId}/ledger/commit`, {
    data: {
      expected_ledger_revision: rev0,
      episode_number: 2,
      episode_ending: '旧版本号冲突写入',
      author: '分集编剧',
    },
  });
  expect(commitStale.status(), 'stale ledger commit must return 409').toBe(409);

  await page.reload();
  await expect(page.getByTestId('monitor-ledger-panel')).toContainText(`第 ${rev0 + 1} 版`, { timeout: 15_000 });
  expect(errors, 'Test 3 console/page errors').toEqual([]);
});

test('4. 整剧多集参考导入 + 权属分层 403 拦截 + 4 态徽标（P1-4）', async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = trackErrors(page);

  const sRes = await request.post('/api/v1/series', {
    data: { title: 'S4B参考剧权属测试', logline: '验证四态徽标与无权403拦截' },
  });
  expect(sRes.ok(), await sRes.text()).toBeTruthy();
  const seriesId = (await sRes.json()).id as string;

  const ownedAsset = await uploadVideo(request, makeVideoClip('s4_ref_owned.mp4', '60', 3), { rightsBasis: 'owned' });
  const unverifiedAsset = await uploadVideo(request, makeVideoClip('s4_ref_unverified.mp4', '140', 3), { rightsBasis: 'unverified_local' });

  // 1) owned + auto_analyze=true -> analyzing ("拆解中")
  const imp1 = await request.post('/api/v3/references/series-import', {
    data: {
      series_id: seriesId,
      permission: 'owned',
      analysis_depth: 'full_deep',
      auto_analyze: true,
      episodes: [{ episode_number: 1, title: '自有首集参考', asset_id: ownedAsset.id }],
    },
  });
  expect(imp1.ok(), await imp1.text()).toBeTruthy();

  // 2) public_reference_abstract_only: ep2 text ("已拆解" + pacing_notes) & ep3 url ("仅登记（授权限制）")
  const imp2 = await request.post('/api/v3/references/series-import', {
    data: {
      series_id: seriesId,
      permission: 'public_reference_abstract_only',
      analysis_depth: 'full_deep',
      auto_analyze: true,
      episodes: [
        { episode_number: 2, title: '公开剧本节奏参考', text: '三秒强反转：雨夜码头当众亮出身份令牌，全场瞬间寂静。' },
        { episode_number: 3, title: '公开链接受限参考', url: 'https://example.com/public-short-drama/ep3' },
      ],
    },
  });
  expect(imp2.ok(), await imp2.text()).toBeTruthy();
  const imp2Json = await imp2.json();
  expect(imp2Json.skipped_analysis_count).toBe(2);
  const restrictedRefId = imp2Json.references.find((r: { episode_number: number }) => r.episode_number === 3).reference_id as string;

  // 3) owned + auto_analyze=false -> pending ("待拆解")
  const imp3 = await request.post('/api/v3/references/series-import', {
    data: {
      series_id: seriesId,
      permission: 'owned',
      analysis_depth: 'full_deep',
      auto_analyze: false,
      episodes: [{ episode_number: 4, title: '自有待拆解参考', asset_id: ownedAsset.id }],
    },
  });
  expect(imp3.ok(), await imp3.text()).toBeTruthy();

  // Verify UI renders all 4 status badges + episode coverage + pacing notes
  await page.goto('/viral?tab=series-ref');
  await expect(page.getByTestId('series-ref-import-panel')).toBeVisible({ timeout: 15_000 });
  await selectRadixOption(page, 'series-ref-series-select', 'S4B参考剧权属测试');

  await expect(page.getByTestId('series-ref-episode-count')).toContainText('已覆盖 4 集', { timeout: 15_000 });
  await expect(page.getByTestId('series-ref-pacing-notes')).toContainText('雨夜码头当众亮出身份令牌');
  const badges = page.getByTestId('series-ref-status-badge');
  await expect(badges).toHaveCount(4);
  const badgeTexts = await badges.allInnerTexts();
  expect(badgeTexts).toEqual(expect.arrayContaining(['拆解中', '已拆解', '仅登记（授权限制）', '待拆解']));

  await assertCleanPage(page, '/viral?tab=series-ref 4-state');
  await page.screenshot({ path: path.join(SHOTS_DIR, '04-series-ref-4states-dark.png') });

  // Verify unauthorized reference analyze & unverified local asset reuse are strictly blocked with 403
  const analyzeBlocked = await request.post(`/api/v3/references/${restrictedRefId}/analyze`, { data: {} });
  expect(analyzeBlocked.status(), 'public_reference_abstract_only analyze must return 403').toBe(403);

  const shotCreate = await request.post(`/api/v1/projects/${regressionProjectId}/commands`, {
    data: { command: 'add_shot', payload: { title: '权属拦截校验镜', prompt: '校验无权素材403拦截' } },
  });
  expect(shotCreate.ok(), await shotCreate.text()).toBeTruthy();
  const shotId = (await shotCreate.json()).project.shots.at(-1).id as string;
  const reuseBlocked = await request.post(`/api/v1/projects/${regressionProjectId}/shots/${shotId}/media`, {
    data: { asset_id: unverifiedAsset.id },
  });
  expect(reuseBlocked.status(), 'unverified_local pixel_reuse must return 403').toBe(403);
  expect(errors, 'Test 4 console/page errors').toEqual([]);
});

test('5. 海外批量译制 4 场景对齐 + 双工具盲测对 + 缺成片 422 校验（P0-1 / P1-1）', async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = trackErrors(page);

  const sRes = await request.post('/api/v1/series', {
    data: { title: 'S4B海外译制盲测剧', logline: '多语种出海配音与对口型验证' },
  });
  expect(sRes.ok(), await sRes.text()).toBeTruthy();
  const seriesId = (await sRes.json()).id as string;

  // Persist series glossary in static_bible
  const biblePatch = await request.patch(`/api/v1/series/${seriesId}`, {
    data: {
      glossary: { 渡口老陈: 'Old Chen', 青铜密匣: 'Bronze Casket' },
      replace_glossary: true,
    },
  });
  expect(biblePatch.ok(), await biblePatch.text()).toBeTruthy();

  // Ep1 with real FFmpeg film asset, Ep2 with NO film asset
  const ep1 = await (
    await request.post('/api/v1/projects', {
      data: { title: '出海第1集（有成片）', prompt: '渡口出海首集', series_id: seriesId, episode_number: 1 },
    })
  ).json();
  const ep2 = await (
    await request.post('/api/v1/projects', {
      data: { title: '出海第2集（无成片）', prompt: '渡口出海次集', series_id: seriesId, episode_number: 2 },
    })
  ).json();

  const film1 = await uploadVideo(request, makeVideoClip('s4_ep1_film.mp4', '180', 4), {
    projectId: ep1.id,
    rightsBasis: 'owned',
  });
  const attachFilm = await request.post(`/api/v1/projects/${ep1.id}/commands`, {
    data: {
      command: 'update_meta',
      payload: { settings: { film: { asset_id: film1.id, sha256: film1.sha256 } } },
    },
  });
  expect(attachFilm.ok(), await attachFilm.text()).toBeTruthy();

  // Direct API check: episode without film asset MUST fail with 422 missing_film_asset
  const rMissing = await request.post(`/api/v1/series/${seriesId}/localize`, {
    data: { target_languages: ['en'], episode_numbers: [2] },
  });
  expect(rMissing.status(), 'missing film asset must return 422').toBe(422);
  const missingBody = await rMissing.json();
  expect(missingBody.detail?.code).toBe('missing_film_asset');
  expect(missingBody.detail?.skipped_episodes?.[0]?.project_id).toBe(ep2.id);

  // Navigate to /viral?tab=overseas&series={seriesId} and verify all 4 scenario buttons & zero snake_case
  await page.goto(`/viral?tab=overseas&series=${seriesId}`);
  await expect(page.getByTestId('overseas-dubbing-panel')).toBeVisible({ timeout: 15_000 });

  const expectedScenarios: Array<[string, string]> = [
    ['single_speaker', '单人口播 / 旁白'],
    ['multi_speaker', '多人对话 / 群像戏'],
    ['emotional_drama', '强情绪戏剧冲突'],
    ['fast_short_drama', '竖屏快节奏短剧'],
  ];
  for (const [id, label] of expectedScenarios) {
    const btn = page.getByTestId(`overseas-scenario-${id}`);
    await expect(btn, `scenario button ${id}`).toBeVisible();
    await expect(btn).toHaveText(label);
  }
  const bodyBeforeSubmit = await page.locator('body').innerText();
  expect(bodyBeforeSubmit).not.toMatch(/single_speaker|multi_speaker|emotional_drama|fast_short_drama/);

  // Configure lip engine (MuseTalk), glossary ON, blind test pair ON, emotional_drama scenario
  await selectRadixOption(page, 'overseas-lip-engine', /实时唇形同步|MuseTalk/);
  await expect(page.getByTestId('overseas-glossary-switch')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('overseas-blind-switch').click();
  await expect(page.getByTestId('overseas-blind-switch')).toHaveAttribute('aria-checked', 'true');
  await page.getByTestId('overseas-scenario-emotional_drama').click();

  const [locRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/series/${seriesId}/localize`) && r.request().method() === 'POST'),
    page.getByTestId('overseas-submit').click(),
  ]);
  expect(locRes.status(), await locRes.text()).toBe(200);
  const locJson = await locRes.json();
  expect(locJson.glossary_terms_injected).toBe(2);
  expect(locJson.blind_test_pair).toBe(true);
  expect(locJson.lip_sync_pending_after_dub).toBe(true);
  expect(locJson.skipped_episodes).toHaveLength(1);

  // Verify UI renders blind-test A/B badges, lip-sync pending notice, glossary count & skipped ep2
  await expect(page.getByTestId('overseas-jobs-table')).toBeVisible();
  const slots = await page.getByTestId('overseas-blind-slot').allInnerTexts();
  expect(slots).toEqual(expect.arrayContaining(['盲测 A', '盲测 B']));
  await expect(page.getByTestId('overseas-blind-pair').first()).toContainText('对照组');
  await expect(page.getByTestId('overseas-lip-pending-notice')).toContainText('配音完成后自动衔接对口型');
  await expect(page.getByTestId('overseas-skipped-episodes')).toContainText('第 2 集');
  await expect(page.getByTestId('overseas-dubbing-panel')).toContainText('术语注入 2 条');

  await assertCleanPage(page, '/viral?tab=overseas blind-test');
  await page.screenshot({ path: path.join(SHOTS_DIR, '05-overseas-blind-test-dark.png') });
  expect(errors, 'Test 5 console/page errors').toEqual([]);
});

test('6. F09 经营数据 CSV 批量回流 + 黄金配方晋升/回滚 + 便携流程包空参导出（P0-4）+ 素材帧率规整（P0-5）', async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);

  // Seed a logged-in publish receipt so F09 CSV batch import proves real receipt matching
  const workerId = 's4b-publish-cpu';
  const headers = await registerCpuWorker(request, workerId, ['publish.video']);
  const pubFilm = await uploadVideo(request, makeVideoClip('s4_publish_receipt.mp4', '210', 3), {
    projectId: regressionProjectId,
    rightsBasis: 'owned',
  });
  const acc = await (
    await request.post('/api/v1/publish/accounts', { data: { platform: 'douyin', name: 'S4B归因官号' } })
  ).json();
  await request.post(`/api/v1/publish/accounts/${acc.id}/login`);
  const loginJob = (await (await request.get('/api/v1/jobs?project_id=desk')).json()).items.find(
    (j: { kind: string; params?: { account?: string } }) => j.kind === 'publish.video' && j.params?.account === acc.id,
  );
  expect(loginJob, 'login job for publish account').toBeTruthy();
  const lease = await (
    await request.post(`/api/v1/workers/${workerId}/lease`, { headers, data: { job_id: loginJob.id } })
  ).json();
  const commitLogin = await request.post(`/api/v1/workers/${workerId}/jobs/${loginJob.id}/commit`, {
    headers,
    data: { attempt_id: lease.attempt_id, fence: lease.fence, metrics: { worker_id: workerId } },
  });
  expect(commitLogin.ok(), await commitLogin.text()).toBeTruthy();

  const pubRes = await request.post('/api/v1/publish', {
    data: {
      asset_id: pubFilm.id,
      project_id: regressionProjectId,
      seen: true,
      posts: [{ account_id: acc.id, title: 'S4B归因首条成片' }],
    },
  });
  expect(pubRes.ok(), await pubRes.text()).toBeTruthy();
  const pubJobId = (await pubRes.json()).items[0].id as string;
  const receiptPatch = await request.patch(`/api/v1/publish/posts/${pubJobId}/receipt`, {
    data: { platform_post_id: 's4b_receipt_8801' },
  });
  expect(receiptPatch.ok(), await receiptPatch.text()).toBeTruthy();

  // Seed draft recipe for promote_golden -> rollback verification
  const recCreate = await request.post('/api/v3/recipes', {
    data: { editable_features: [{ trait: 'S4B黄金配方晋升与回滚样本', kind: 'hook' }] },
  });
  expect(recCreate.ok(), await recCreate.text()).toBeTruthy();
  const recipeId = (await recCreate.json()).recipe_id as string;

  await page.goto('/viral?tab=recipes');
  await expect(page.getByTestId('golden-recipe-feedback-panel')).toBeVisible({ timeout: 15_000 });
  await page.getByTestId('recipe-search-input').fill('S4B黄金配方晋升与回滚样本');
  const item = page.getByTestId(`recipe-item-${recipeId}`);
  await expect(item).toBeVisible({ timeout: 15_000 });
  await expect(item).toContainText('草稿');
  await expect(item).toContainText('v1');

  // Promote to golden (v1 -> v2)
  const [promoteRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v3/recipes/${recipeId}/lifecycle`) && r.request().method() === 'POST'),
    page.getByTestId(`recipe-promote-${recipeId}`).click(),
  ]);
  expect(promoteRes.status(), await promoteRes.text()).toBe(200);
  await expect(item).toContainText('黄金配方');
  await expect(item).toContainText('v2');

  // Rollback to draft snapshot (v2 -> v3)
  await page.getByTestId(`recipe-rollback-${recipeId}`).click();
  const [rollbackRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v3/recipes/${recipeId}/lifecycle`) && r.request().method() === 'POST'),
    page.getByTestId('confirm-ok').click(),
  ]);
  expect(rollbackRes.status(), await rollbackRes.text()).toBe(200);
  await expect(item).toContainText('草稿');
  await expect(item).toContainText('v3');

  const verifyRecipe = await (await request.get(`/api/v3/recipes?q=${encodeURIComponent('S4B黄金配方晋升与回滚样本')}`)).json();
  expect(verifyRecipe.items[0]).toMatchObject({ recipe_id: recipeId, status: 'draft', version: 3 });
  expect(verifyRecipe.items[0].history_count).toBeGreaterThanOrEqual(2);

  // F09 CSV batch feedback import via UI (1 matched receipt + 1 unmatched row)
  const csvContent = [
    'platform,post_id,views,likes,comments,shares,completion_rate,watch_time_s,revenue',
    'douyin,s4b_receipt_8801,132000,9200,480,710,0.66,29.1,420.5',
    'tiktok,s4b_unmatched_999,15000,820,40,55,0.41,18.2,35.0',
  ].join('\n');
  await page.getByTestId('feedback-import-textarea').fill(csvContent);
  const [fbRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/v3/production/feedback/import') && r.request().method() === 'POST'),
    page.getByTestId('feedback-import-submit').click(),
  ]);
  expect(fbRes.status(), await fbRes.text()).toBe(200);
  const fbJson = await fbRes.json();
  expect(fbJson.imported).toBe(2);
  expect(fbJson.matched_receipts).toBe(1);
  expect(fbJson.unmatched_rows).toBe(1);

  const fbResultCard = page.getByTestId('feedback-import-result');
  await expect(fbResultCard).toBeVisible();
  await expect(fbResultCard).toContainText('已导入记录');
  await expect(fbResultCard).toContainText('命中发布回执');
  await assertCleanPage(page, '/viral?tab=recipes f09 + lifecycle');
  await page.screenshot({ path: path.join(SHOTS_DIR, '06-recipes-f09-dark.png') });

  // P0-4: /flows empty workflow_id portable workflow export -> 200 & plain Chinese summary (zero raw JSON keys)
  await page.goto('/flows');
  const portableDetails = page.getByTestId('flows-portable-tools');
  await portableDetails.locator('summary').click();
  await expect(portableDetails.getByLabel('要导出的工作流编号')).toHaveValue('');
  const [exportRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/api/v1/workflows/portable/export') && r.request().method() === 'POST'),
    page.getByTestId('workflow-portable-export').click(),
  ]);
  expect(exportRes.status(), 'empty-param portable workflow export must not return 422').toBe(200);
  const statusEl = portableDetails.locator('p[role="status"]').first();
  await expect(statusEl).toContainText('已导出主流程便携包');
  await expect(statusEl).toContainText('已自动剔除密钥与本机路径');
  const statusText = await statusEl.innerText();
  expect(statusText).not.toMatch(/checksum_ok|"workflow"|workflow_id|sample_portable_flow/);
  await assertCleanPage(page, '/flows portable export');
  await page.screenshot({ path: path.join(SHOTS_DIR, '07-flows-portable-export-dark.png') });

  // P0-5: /media?at=library click asset-normalize-cfr -> POST /api/v1/assets/{id}/normalize returns 200
  await page.goto('/media?at=library');
  await page.getByTestId('assets-upload').setInputFiles(makeVideoClip('s4_cfr_normalize.mp4', '270', 3));
  await expect(page.getByRole('button', { name: '打开 s4_cfr_normalize.mp4' })).toBeVisible({ timeout: 20_000 });
  await page.getByRole('checkbox', { name: '选中 s4_cfr_normalize.mp4' }).click();
  await expect(page.getByTestId('asset-normalize-cfr')).toBeVisible();
  const [normRes] = await Promise.all([
    page.waitForResponse((r) => /\/api\/v1\/assets\/[^/]+\/normalize$/.test(r.url()) && r.request().method() === 'POST'),
    page.getByTestId('asset-normalize-cfr').click(),
  ]);
  expect(normRes.status(), await normRes.text()).toBe(200);
  const normJson = await normRes.json();
  expect(Boolean(normJson.already_cfr || normJson.normalized)).toBe(true);
  await assertCleanPage(page, '/media?at=library normalize-cfr');
  await page.screenshot({ path: path.join(SHOTS_DIR, '08-library-normalize-cfr-dark.png') });

  expect(errors, 'Test 6 console/page errors').toEqual([]);
});

test('7. Hypit 权威只读物化 + CoW OpenReel 分叉保护 + 原片对照与撤权联动', async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);

  // Upload real distinct FFmpeg videos for licensed reference, generated film, 2 shared/unique shots, and CoW replacement
  const refVideo = await uploadVideo(request, makeVideoClip('s4_hypit_ref.mp4', '30', 4), { rightsBasis: 'owned' });
  const genFilm = await uploadVideo(request, makeVideoClip('s4_hypit_film.mp4', '95', 4), { rightsBasis: 'owned' });
  const shot1Asset = await uploadVideo(request, makeVideoClip('s4_hypit_shot1.mp4', '155', 3), { rightsBasis: 'owned' });
  const shot2Asset = await uploadVideo(request, makeVideoClip('s4_hypit_shot2.mp4', '225', 3), { rightsBasis: 'owned' });
  const replaceAsset = await uploadVideo(request, makeVideoClip('s4_hypit_replace.mp4', '315', 3), { rightsBasis: 'owned' });
  expect(replaceAsset.sha256).not.toBe(shot1Asset.sha256);

  // Write real Hypit .svml / .svrun / build manifest on disk
  const svmlDir = path.join(SHOTS_DIR, 'hypit-s4-svml');
  const buildDir = path.join(svmlDir, '.hypit', 'runtimes', 'local', 'results', 'bld_s4_001');
  mkdirSync(buildDir, { recursive: true });
  const svmlPath = path.join(svmlDir, 'v001.svml');
  const svmlBody = '<?svml using="@hypit/html-video@1" using="@hypit/caption-fine@1"?>\n<film id="v001"><title>渡口原生脚本</title></film>\n';
  writeFileSync(svmlPath, svmlBody, 'utf-8');
  writeFileSync(path.join(svmlDir, 'v001.svrun'), '<svrun version="1"><author source="./v001.svml"/></svrun>\n', 'utf-8');
  writeFileSync(
    path.join(buildDir, 'result.json'),
    JSON.stringify({
      format: 'hypit.build-result@1',
      id: 'bld_s4_001',
      operations: [
        { operation: 'op-shared-1', asset_id: shot1Asset.id, shared: true },
        { operation: 'op-unique-2', asset_id: shot2Asset.id, shared: false },
      ],
    }),
    'utf-8',
  );

  // Create licensed reference so original pixels are initially authorized for side-by-side comparison
  const refCreate = await request.post('/api/v3/references', {
    data: {
      permission: 'licensed',
      source_asset_id_or_metadata: { asset_id: refVideo.id, title: '授权参考原片S4B' },
    },
  });
  expect(refCreate.ok(), await refCreate.text()).toBeTruthy();
  const refId = (await refCreate.json()).reference_id as string;

  // Create Hypit authoritative project linked to the SVML folder, licensed reference & rendered film
  const projCreate = await request.post('/api/v1/projects', {
    data: {
      title: 'S4B原生脚本权威工程',
      prompt: '测试 Hypit 只读物化与 CoW 派生保护',
      settings: {
        hypit: { svml_folder: svmlDir.replaceAll('\\', '/') },
        reference_ids: [refId],
        film: { asset_id: genFilm.id, sha256: genFilm.sha256 },
      },
    },
  });
  expect(projCreate.ok(), await projCreate.text()).toBeTruthy();
  const sourceProjectId = (await projCreate.json()).id as string;

  // Visit /viral?tab=compare and select our Hypit authoritative project
  await page.goto('/viral?tab=compare');
  await expect(page.getByTestId('reference-compare-panel')).toBeVisible({ timeout: 15_000 });
  await selectRadixOption(page, 'compare-project-select', 'S4B原生脚本权威工程');

  await expect(page.getByTestId('hypit-authority-badge')).toHaveText('原生脚本工程');
  await expect(page.getByTestId('hypit-authority-bar')).toContainText('原生动效 / 原生动态字幕');

  // 1) Read-only materialization via UI button
  const [matRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/projects/${sourceProjectId}/hypit/materialize`) && r.request().method() === 'POST'),
    page.getByTestId('hypit-materialize-btn').click(),
  ]);
  expect(matRes.status(), await matRes.text()).toBe(200);
  const matJson = await matRes.json();
  expect(matJson.materialized).toBe(true);
  expect(matJson.read_only).toBe(true);
  expect(matJson.materialized_shots).toBe(2);
  await expect(page.getByTestId('compare-shot-1')).toBeVisible();
  await expect(page.getByTestId('compare-shot-2')).toBeVisible();

  // Inspect read-only SVML modal
  await page.getByTestId('hypit-svml-btn').click();
  await expect(page.getByTestId('hypit-script-modal')).toBeVisible();
  await expect(page.getByTestId('hypit-script-modal')).toContainText('渡口原生脚本');
  await page.keyboard.press('Escape');

  // Verify authorized reference compare renders both original reference video & generated film + lock protection
  await expect(page.getByTestId('compare-rights-banner')).toHaveCount(0);
  await expect(page.getByText('授权参考原片：授权参考原片S4B')).toBeVisible();
  await expect(page.getByText('生成作品成片：S4B原生脚本权威工程')).toBeVisible();
  await expect(page.locator('video')).toHaveCount(2);

  const [lockRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes('/element-action') && r.request().method() === 'PATCH'),
    page.getByTestId('shot-action-1-lock').click(),
  ]);
  expect(lockRes.status(), await lockRes.text()).toBe(200);
  const lockedShotId = (await lockRes.json()).shot_id as string;
  await expect(page.getByTestId('compare-shot-1')).toContainText('镜头锁定');

  // Locked shot without force_unlock MUST return 409
  const lockedBlock = await request.patch(`/api/v1/projects/${sourceProjectId}/shots/${lockedShotId}/element-action`, {
    data: { action: 'swap' },
  });
  expect(lockedBlock.status(), 'locked shot action change without force_unlock must return 409').toBe(409);

  await assertCleanPage(page, '/viral?tab=compare hypit before fork');
  await page.screenshot({ path: path.join(SHOTS_DIR, '09-compare-hypit-before-revoke-dark.png') });

  // 2) CoW OpenReel fork via UI modal
  await page.getByTestId('hypit-fork-btn').click();
  await expect(page.getByTestId('hypit-fork-modal')).toBeVisible();
  await page.getByTestId('hypit-fork-title-input').fill('S4B派生精剪工程');
  const [forkRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v1/projects/${sourceProjectId}/hypit/fork-openreel`) && r.request().method() === 'POST'),
    page.getByTestId('hypit-fork-confirm').click(),
  ]);
  expect(forkRes.status(), await forkRes.text()).toBe(200);
  const forkJson = await forkRes.json();
  const derivedProjectId = forkJson.derived_project_id as string;
  expect(derivedProjectId).toBeTruthy();
  expect(derivedProjectId).not.toBe(sourceProjectId);
  expect(forkJson.editing_authority).toBe('openreel_timeline');
  expect(forkJson.authority).toBe('derived_openreel');
  expect(forkJson.copy_on_write).toBe(true);
  expect(forkJson.preserved_source).toBe(true);

  const cowShot1 = (forkJson.copied_assets as Array<{ old_asset_id: string; new_asset_id: string; sha256: string }>).find(
    (c) => c.old_asset_id === shot1Asset.id,
  );
  expect(cowShot1, 'CoW cloned asset record for shot 1').toBeTruthy();
  expect(cowShot1!.new_asset_id).not.toBe(shot1Asset.id);
  expect(cowShot1!.sha256).toBe(shot1Asset.sha256);

  // Verify AssetDependencyModel lineage edge (hypit_cow_fork) persisted in PostgreSQL
  const depsRes = await request.get(`/api/v1/assets/${shot1Asset.id}/dependencies`);
  expect(depsRes.ok(), await depsRes.text()).toBeTruthy();
  const depsJson = await depsRes.json();
  expect(
    (depsJson.downstreams as Array<{ relation: string; asset?: { id?: string } }>).some(
      (e) => e.relation === 'hypit_cow_fork' && e.asset?.id === cowShot1!.new_asset_id,
    ),
    'AssetDependencyModel must record hypit_cow_fork edge',
  ).toBe(true);

  // Derived OpenReel rejects /hypit/materialize with 409, and mutating derived shot media gives distinct SHA-256 while source SVML stays untouched
  const derivedMatBlocked = await request.post(`/api/v1/projects/${derivedProjectId}/hypit/materialize`, { data: { read_only: true } });
  expect(derivedMatBlocked.status()).toBe(409);

  const derivedProj = await (await request.get(`/api/v1/projects/${derivedProjectId}`)).json();
  const derivedShot1Id = derivedProj.shots[0].id as string;
  const replaceMediaRes = await request.post(`/api/v1/projects/${derivedProjectId}/shots/${derivedShot1Id}/media`, {
    data: { asset_id: replaceAsset.id },
  });
  expect(replaceMediaRes.ok(), await replaceMediaRes.text()).toBeTruthy();
  const updatedDerived = await (await request.get(`/api/v1/projects/${derivedProjectId}`)).json();
  expect(updatedDerived.shots[0].preview_url).toContain(replaceAsset.id);

  // Source .svml on disk & source project authority must remain 100% untouched
  expect(readFileSync(svmlPath, 'utf-8')).toBe(svmlBody);
  const srcAuthAfter = await (await request.get(`/api/v1/projects/${sourceProjectId}/hypit-authority`)).json();
  expect(srcAuthAfter.editing_authority).toBe('hypit_program');
  expect(srcAuthAfter.is_hypit_native).toBe(true);

  // 3) Return to /viral?tab=compare and revoke reference rights -> original pixels immediately hidden
  await page.goto('/viral?tab=compare');
  await expect(page.getByTestId('reference-compare-panel')).toBeVisible({ timeout: 15_000 });
  await selectRadixOption(page, 'compare-project-select', 'S4B原生脚本权威工程');
  await expect(page.getByTestId('revoke-reference-btn')).toBeVisible();
  await page.getByTestId('revoke-reference-btn').click();
  const [revokeRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v3/references/${refId}/revoke`) && r.request().method() === 'POST'),
    page.getByTestId('confirm-ok').click(),
  ]);
  expect(revokeRes.status(), await revokeRes.text()).toBe(200);

  await expect(page.getByTestId('compare-rights-banner')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('compare-rights-banner')).toContainText('原片像素权属保护生效中');
  await expect(page.getByText('授权参考原片：授权参考原片S4B')).toHaveCount(0);
  await expect(page.getByText('生成作品成片：S4B原生脚本权威工程')).toBeVisible();

  const cmpAfterRevoke = await (await request.get(`/api/v1/projects/${sourceProjectId}/reference-compare`)).json();
  expect(cmpAfterRevoke.can_display_original_pixels).toBe(false);
  expect(cmpAfterRevoke.revoked).toBe(true);
  expect(cmpAfterRevoke.reference_video_url).toBeNull();

  await assertCleanPage(page, '/viral?tab=compare after revoke');
  await page.screenshot({ path: path.join(SHOTS_DIR, '10-compare-after-revoke-dark.png') });
  expect(errors, 'Test 7 console/page errors').toEqual([]);
});
