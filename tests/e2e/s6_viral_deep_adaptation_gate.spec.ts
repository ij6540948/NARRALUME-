import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

/**
 * S6F Full-Stack Real-Browser E2E Gate (ZERO page.route mocks):
 * Real FastAPI + Real PostgreSQL 18.7 + Real Temporal + Real apps/web/dist + Real Chrome.
 * Verifies:
 * 1. Public URL -> public-study-prep (no 403) -> study -> viral-dna-card + 3-step MakeStudio
 *    deep adaptation -> 4 plain-Chinese blueprint cards + 8-dim originality traffic light ->
 *    real HTTP 409 shallow_reskin_blocked -> 1-click deep rewrite -> green pass;
 * 2. Cross-episode series adaptation plan (/viral?tab=series-ref) in Dark & Light themes;
 * 3. /floor Chinese names for variant.subtitle / variant.build + /viral?tab=monitor AMD pool label.
 */
const ROOT = path.resolve(__dirname, '../..');
const SHOTS_DIR = path.join(ROOT, 'test-results/visual-audit/s6-final');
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

function trackErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
  });
  return errors;
}

async function assertCleanPage(page: Page, label: string, { checkHeader = true } = {}): Promise<void> {
  if (checkHeader) {
    await expect(page.locator('header').first()).toContainText('叙光');
    await expect(page.locator('main')).not.toBeEmpty();
    expect(await page.locator('header a[href="/"] svg').count(), `${label} single brand logo`).toBe(1);
  }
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
  const alreadySelected = typeof optionLabel === 'string' ? currentText.includes(optionLabel) : optionLabel.test(currentText);
  if (alreadySelected) return;
  await trigger.scrollIntoViewIfNeeded();
  await trigger.click();
  const option = page.getByRole('option', { name: optionLabel }).first();
  await expect(option).toBeVisible({ timeout: 10_000 });
  await option.click();
}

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
});

test('1. 公开链接合法深拆(0报错403) + 爆款基因卡 + 3步深度改编蓝图 + 409洗稿拦截与一键推倒深改', async ({ page, request }) => {
  test.setTimeout(120_000);
  const errors = trackErrors(page);

  await page.goto('/viral?tab=radar');
  await switchTheme(page, 'dark');
  await expect(page.getByTestId('radar-public-abstract-badge')).toContainText('公开爆款仅学结构与节奏，不下载原片像素');

  const publicUrl = `https://example.com/viral/s6-public-ref-${Date.now()}`;
  await page.getByTestId('radar-input').fill(publicUrl);
  const [createRefRes, prepRes] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/v3/references') && r.request().method() === 'POST'),
    page.waitForResponse((r) => r.url().includes('/public-study-prep') && r.request().method() === 'POST'),
    page.getByTestId('radar-go').click(),
  ]);
  expect(createRefRes.status(), await createRefRes.text()).toBe(200);
  expect(prepRes.status(), await prepRes.text()).toBe(200);
  const { reference_id: refId } = await createRefRes.json();
  const prepJson = await prepRes.json();
  expect(prepJson.status).toBe('ready_for_study');
  expect(prepJson.source_kind).toBe('public_metadata');

  // Verify raw /analyze on an unprepared public URL reference STILL returns HTTP 403 media_ingest_unauthorized
  const rawRefRes = await request.post('/api/v3/references', {
    data: {
      permission: 'public_reference_abstract_only',
      source_asset_id_or_metadata: { url: `https://example.com/viral/s6-raw-403-${Date.now()}`, title: '未准备公开样本' },
    },
  });
  expect(rawRefRes.ok(), await rawRefRes.text()).toBeTruthy();
  const rawRefId = String((await rawRefRes.json()).reference_id);
  const rawAnalyze = await request.post(`/api/v3/references/${rawRefId}/analyze`, { data: {} });
  expect(rawAnalyze.status()).toBe(403);
  expect((await rawAnalyze.json()).detail.code).toBe('media_ingest_unauthorized');
  expect(refId).toBeTruthy();

  // MakeStudio opens automatically on the prepared public reference -> click study-script
  const studio = page.getByTestId('make-studio');
  await expect(studio).toBeVisible({ timeout: 15_000 });
  await studio.getByTestId('study-script').click();

  const dnaCard = studio.getByTestId('viral-dna-card');
  await expect(dnaCard).toBeVisible({ timeout: 25_000 });
  await expect(dnaCard).toContainText('爆款基因拆解卡');
  await expect(dnaCard).toContainText('前 3 秒怎么抓人');
  await expect(dnaCard).toContainText('值得借的节奏「骨」');
  await expect(dnaCard).toContainText('必须彻底丢掉的原片「皮」');
  await assertCleanPage(page, 'S6 viral-dna-card dark', { checkHeader: false });
  await dnaCard.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '01-s6-viral-dna-dark.png') });

  // 3-Step Deep Adaptation: pick mode + target genre + expand Keep/Reinvent rules + trigger shallow-reskin test
  await studio.getByRole('button', { name: /跨题材移植/ }).click();
  await selectRadixOption(page, 'adapt-target-genre', /古装权谋/);
  const boneSkinDetails = studio.getByTestId('adapt-bone-skin-details');
  await boneSkinDetails.locator('summary').click();
  await expect(boneSkinDetails).toContainText('留「骨」');
  await expect(boneSkinDetails).toContainText('换「肉」');

  await studio.getByTestId('make-request').fill('换皮测试：把这条公开参考跨题材移植为古装权谋反转短剧');
  const [adaptRes] = await Promise.all([
    page.waitForResponse((r) => /\/api\/v3\/recipes\/[^/]+\/adapt$/.test(r.url()) && r.request().method() === 'POST'),
    studio.getByTestId('make-write').click(),
  ]);
  expect(adaptRes.status(), await adaptRes.text()).toBe(200);
  const adaptJson = await adaptRes.json();
  const adaptationId = String(adaptJson.adaptation_id);

  // Wait for both variants, 4-card blueprints & 8-dim originality traffic lights
  await expect(studio.getByTestId('variant')).toHaveCount(2, { timeout: 30_000 });
  await expect(studio.getByTestId('blueprint-originality')).toHaveCount(2, { timeout: 30_000 });

  const firstVar = studio.getByTestId('variant').first();
  await expect(firstVar.getByTestId('blueprint-world')).toContainText('1. 故事换了什么天');
  await expect(firstVar.getByTestId('blueprint-characters')).toContainText('2. 人物为何绝不是换名');
  await expect(firstVar.getByTestId('blueprint-beats')).toContainText('3. 前 3 秒钩子与逐拍反转对照');
  await expect(firstVar.getByTestId('blueprint-originality')).toContainText('4. 8 维防洗稿体检：疑似浅层换名洗稿，已拦截开拍');

  // Verify UI red banner + disabled start buttons
  const blockBanner = studio.getByTestId('shallow-reskin-block-banner');
  await expect(blockBanner).toBeVisible();
  await expect(blockBanner).toContainText('疑似浅层换名洗稿，已拦截开拍');
  await expect(studio.getByTestId('make-start')).toBeDisabled();
  await expect(studio.getByTestId('make-together')).toBeDisabled();

  // Verify REAL backend HTTP 409 shallow_reskin_blocked gate
  const blockedApprove = await request.post(`/api/v3/adaptations/${adaptationId}/approve`, {
    data: { revision: Number(adaptJson.revision || 1) },
  });
  expect(blockedApprove.status(), await blockedApprove.text()).toBe(409);
  const blockedDetail = (await blockedApprove.json()).detail;
  expect(blockedDetail.code).toBe('shallow_reskin_blocked');
  expect(blockedDetail.variant_ids).toContain('v001');
  expect(blockedDetail.rewrite_directives.length).toBeGreaterThanOrEqual(1);

  await assertCleanPage(page, 'S6 shallow-reskin-blocked dark', { checkHeader: false });
  await firstVar.getByTestId('blueprint-originality').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '03-s6-reskin-blocked-dark.png') });

  // 1-click deep rewrite -> re-runs /improve + /original -> turns green & unblocks approve!
  await firstVar.getByTestId('deep-rewrite-btn').click();
  await expect(firstVar.getByTestId('blueprint-originality')).toContainText('原创度达标，可放心开拍', { timeout: 30_000 });
  await expect(firstVar.getByTestId('blueprint-originality')).toContainText('结构独立度 5 / 5');
  await expect(blockBanner).toHaveCount(0);
  await expect(firstVar.getByTestId('blueprint-world')).toContainText('明代景德镇官窑');
  await expect(studio.getByTestId('make-start')).toBeEnabled();
  await expect(studio.getByTestId('make-together')).toBeEnabled();

  // Confirm REAL backend /approve now passes 200
  const latestDraft = await (await request.get(`/api/v3/adaptations/${adaptationId}`)).json();
  const okApprove = await request.post(`/api/v3/adaptations/${adaptationId}/approve`, {
    data: { revision: Number(latestDraft.revision || 1) },
  });
  expect(okApprove.status(), await okApprove.text()).toBe(200);

  await assertCleanPage(page, 'S6 makestudio-blueprint green dark', { checkHeader: false });
  await firstVar.getByTestId('adaptation-blueprint').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '02-s6-makestudio-blueprint-dark.png') });

  await page.keyboard.press('Escape');
  expect(errors, 'Test 1 console/page errors').toEqual([]);
});

test('2. 整剧跨集改编蓝图 (/viral?tab=series-ref) 深浅双皮肤对比度与零技术词验证', async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = trackErrors(page);

  const seriesTitle = `S6跨集总纲剧_${Date.now().toString().slice(-4)}`;
  const created = await request.post('/api/v1/series', {
    data: { title: seriesTitle, logline: '明代江南官船造船坊冤案反击' },
  });
  expect(created.ok(), await created.text()).toBeTruthy();
  const seriesId = String((await created.json()).id);

  const imported = await request.post('/api/v3/references/series-import', {
    data: {
      series_id: seriesId,
      permission: 'public_reference_abstract_only',
      analysis_depth: 'full_deep',
      episodes: [
        { episode_number: 1, title: '第 1 集参考', text: '第一集：新人当众被退稿，暗查旧合同漏洞准备反杀。' },
        { episode_number: 2, title: '第 2 集参考', text: '第二集：会上当众亮出漏洞翻盘，结尾发现幕后签名来自高层。' },
      ],
    },
  });
  expect(imported.ok(), await imported.text()).toBeTruthy();

  await page.goto('/viral?tab=series-ref');
  await switchTheme(page, 'dark');
  await expect(page.getByTestId('series-ref-import-panel')).toBeVisible({ timeout: 15_000 });
  await selectRadixOption(page, 'series-ref-series-select', seriesTitle);
  await selectRadixOption(page, 'series-ref-adapt-genre', /古装权谋/);
  await page.getByTestId('series-ref-adapt-premise').fill('明代江南官船造船坊冤案商战');

  const [planRes] = await Promise.all([
    page.waitForResponse((r) => r.url().includes(`/api/v3/references/series/${seriesId}/adapt-plan`) && r.request().method() === 'POST'),
    page.getByTestId('series-ref-adapt-plan-btn').click(),
  ]);
  expect(planRes.status(), await planRes.text()).toBe(200);

  const resultBox = page.getByTestId('series-ref-adapt-plan-result');
  await expect(resultBox).toBeVisible({ timeout: 25_000 });
  await expect(resultBox).toContainText('重造全剧新世界观');
  await expect(resultBox).toContainText('明代江南官船造船坊');
  await expect(resultBox).toContainText('核心主角团（3 人）');
  await expect(resultBox).toContainText('沈砚');
  await expect(resultBox).toContainText('分集改编卡（3 集）');
  await expect(resultBox).toContainText('验船惊变');

  await assertCleanPage(page, 'dark /viral?tab=series-ref adapt-plan');
  await page.getByTestId('series-ref-adapt-plan-card').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '04-s6-series-adapt-plan-dark.png') });

  // Switch to Light theme (#F2F4F8) and confirm clean contrast & zero TECH_WORDS
  await switchTheme(page, 'light');
  await expect(resultBox).toBeVisible();
  await assertCleanPage(page, 'light /viral?tab=series-ref adapt-plan');
  await page.getByTestId('series-ref-adapt-plan-card').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '05-s6-series-adapt-plan-light.png') });

  await switchTheme(page, 'dark');
  expect(errors, 'Test 2 console/page errors').toEqual([]);
});

test('3. 制作现场中文任务名 (variant.subtitle / variant.build) 与整剧监控 AMD 辅助池中文展示', async ({ page, request }) => {
  test.setTimeout(90_000);
  const errors = trackErrors(page);

  // 1) Seed real project with real variant.subtitle & variant.build jobs
  const projTitle = `S6中文任务名片_${Date.now().toString().slice(-4)}`;
  const projRes = await request.post('/api/v1/projects', { data: { title: projTitle, prompt: '变体中文任务名验收' } });
  expect(projRes.ok(), await projRes.text()).toBeTruthy();
  const projectId = String((await projRes.json()).id);

  const subJobRes = await request.post('/api/v1/jobs', {
    data: { project_id: projectId, capability: 'variant.subtitle', params: { title: '英文字幕 9:16', aspect: '9:16', language: '英文' } },
  });
  expect(subJobRes.ok(), await subJobRes.text()).toBeTruthy();
  const buildJobRes = await request.post('/api/v1/jobs', {
    data: { project_id: projectId, capability: 'variant.build', params: { variant: 'v001', folder: 's6-demo' } },
  });
  expect(buildJobRes.ok(), await buildJobRes.text()).toBeTruthy();

  await page.goto('/floor');
  await switchTheme(page, 'dark');
  const filmCard = page.getByTestId('floor-film').filter({ hasText: projTitle }).first();
  await expect(filmCard).toBeVisible({ timeout: 15_000 });
  await expect(filmCard).toContainText('变体字幕压制');
  await expect(filmCard).toContainText('多版本变体组装');
  const floorBody = await page.locator('body').innerText();
  expect(floorBody).not.toContain('variant.subtitle');
  expect(floorBody).not.toContain('variant.build');
  await assertCleanPage(page, '/floor chinese job names');
  await filmCard.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '06-s6-floor-chinese-jobs.png') });

  // 2) Register real aux_amd worker & verify /viral?tab=monitor renders 可选辅助池（AMD）
  const seriesRes = await request.post('/api/v1/series', {
    data: { title: `S6算力监控剧_${Date.now().toString().slice(-4)}`, logline: '验证 AMD 辅助池中文标识' },
  });
  expect(seriesRes.ok(), await seriesRes.text()).toBeTruthy();
  const seriesId = String((await seriesRes.json()).id);

  const workerId = `s6-amd-aux-${Date.now().toString().slice(-4)}`;
  const { pairing_code } = await (await request.get('/api/v1/pairing/code')).json();
  const redeemRes = await request.post('/api/v1/pairing/redeem', {
    data: { pairing_code, worker_public_id: workerId, nonce: `${workerId}-nonce` },
  });
  expect(redeemRes.ok(), await redeemRes.text()).toBeTruthy();
  const { worker_token } = await redeemRes.json();
  const headers = { Authorization: `Bearer ${worker_token}` };
  const regRes = await request.post('/api/v1/workers/register', {
    headers,
    data: {
      worker_id: workerId,
      capability_manifest: { pool: 'aux_amd', role: '可选 AMD 辅助节点', live_engines: {} },
      hardware: { pool: 'aux_amd', gpu_name: 'AMD Radeon RX 6700', gpu_uuid: workerId, vram_bytes: 10 * 2 ** 30 },
    },
  });
  expect(regRes.ok(), await regRes.text()).toBeTruthy();
  await request.post(`/api/v1/workers/${workerId}/heartbeat`, {
    headers,
    data: { metrics: { cpu: 8, ram: 34, disk_free: 250 * 2 ** 30 } },
  });

  await page.goto(`/viral?tab=monitor&series=${encodeURIComponent(seriesId)}`);
  const devicesPanel = page.getByTestId('monitor-devices-panel');
  await expect(devicesPanel).toBeVisible({ timeout: 15_000 });
  await expect(devicesPanel).toContainText('AMD Radeon RX 6700', { timeout: 15_000 });
  await expect(devicesPanel).toContainText('可选辅助池（AMD）');
  const monitorBody = await page.locator('body').innerText();
  expect(monitorBody).not.toContain('aux_amd');
  await assertCleanPage(page, '/viral?tab=monitor amd pool');
  await devicesPanel.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS_DIR, '07-s6-monitor-amd-pool.png') });

  expect(errors, 'Test 3 console/page errors').toEqual([]);
});
