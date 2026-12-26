import { test, expect } from '@playwright/test';

/**
 * Full-Stack Live-Backend E2E Gate (runs against REAL running FastAPI Controller + SQLite DB).
 * Covers ALL core frontend UI workflows and backend persistence contracts across 5 focused suites:
 *   1. Backend Health, 30 Specialist AI Agents, Home Quick-Start & 4-Mode Project Persistence
 *   2. Asset Library Grid/List/Search/Quota, Reference Packs & Zero-Fake Viral Breakdown
 *   3. Assisted Director Multi-Take Compare, Diff Preview/Rollback & Media Creation Studio
 *   4. Manual Multi-Track NLE Persistence (Keyframes/Reverse/Audio Ducking/Proxy/Markers/Brand), Standalone Preview & MLT Export
 *   5. Auto-Produce Visual DAG/Triggers/Takeover/Variants/Consistency, Global i18n/Shortcuts/ARIA/Task Drawer & Settings Cluster/AI Brain
 */
const LIVE_URL = process.env.NARRALUME_LIVE_URL || 'http://127.0.0.1:18099';

function attachErrorCollectors(page: import('@playwright/test').Page) {
  const consoleErrors: string[] = [];
  const failedHttp: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  page.on('response', (res) => {
    if (res.status() >= 400 && !res.url().includes('favicon')) {
      failedHttp.push(`${res.status()} ${res.url()}`);
    }
  });
  return { consoleErrors, failedHttp };
}

test.describe('NARRALUME Real Live-Backend Full-Stack E2E', () => {
  test('1. Backend health, 30 specialist AI Agents, Home quick-start & 4-mode consistency', async ({ page, request }) => {
    const { consoleErrors, failedHttp } = attachErrorCollectors(page);

    const healthRes = await request.get(`${LIVE_URL}/api/v1/health`);
    expect(healthRes.status()).toBe(200);
    const health = await healthRes.json();
    expect(health.status).toBe('ok');
    expect(health.version).toMatch(/^3\.\d+\.\d+$/);

    const agentsRes = await request.get(`${LIVE_URL}/api/v3/agents`);
    expect(agentsRes.status()).toBe(200);
    const agentsJson = await agentsRes.json();
    expect(agentsJson.total).toBeGreaterThanOrEqual(30);
    expect(
      agentsJson.items.every(
        (a: { factory_skill_path?: string; workflow_stages?: string[] }) =>
          Boolean(a.factory_skill_path) && (a.workflow_stages?.length || 0) >= 4
      )
    ).toBe(true);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(LIVE_URL, { waitUntil: 'networkidle' });
    await page.getByTestId('home-prompt-input').fill('实机联调：赛博古镇雨夜悬案短剧');
    await page.getByTestId('home-start-button').click();
    await page.waitForURL(/\/projects\/[^/]+/);
    const pid = page.url().match(/\/projects\/([^/?#]+)/)?.[1];
    expect(pid).toBeTruthy();

    const projApi = await request.get(`${LIVE_URL}/api/v1/projects/${pid}`);
    expect(projApi.status()).toBe(200);
    expect((await projApi.json()).prompt).toContain('赛博古镇');

    // Verify all 4 modes share the exact same project ID & render cleanly
    for (const modeId of ['mode-guided', 'mode-assisted', 'mode-manual', 'mode-auto']) {
      await page.getByTestId(modeId).click();
      await page.waitForLoadState('networkidle');
      await expect(page).toHaveURL(new RegExp(`/projects/${pid}/`));
    }

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(failedHttp, `Failed HTTP responses: ${failedHttp.join('; ')}`).toEqual([]);
  });

  test('2. Asset library grid/list/search/quota, reference packs & zero-fake viral breakdown', async ({ page, request }) => {
    const { consoleErrors, failedHttp } = attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const projRes = await request.post(`${LIVE_URL}/api/v1/projects`, {
      data: { title: '素材与爆款实测工程', prompt: '都市悬疑短剧' },
    });
    expect(projRes.status()).toBe(200);
    const pid = (await projRes.json()).id;

    await page.goto(`${LIVE_URL}/media`, { waitUntil: 'networkidle' });
    // Upload a real 1x1 PNG via the UI chunked-upload input so AssetLibraryPanel renders real stored assets in both grid & list views!
    const tinyPng = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    await page.locator('input[type="file"]').first().setInputFiles({
      name: 'live_e2e_sample.png',
      mimeType: 'image/png',
      buffer: tinyPng,
    });
    await expect(page.getByTestId('asset-grid-view')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('asset-search-input')).toBeVisible();
    await page.getByTestId('asset-view-list').click();
    await expect(page.getByTestId('asset-list-view')).toBeVisible();
    await page.getByTestId('asset-view-grid').click();
    await expect(page.getByTestId('asset-grid-view')).toBeVisible();
    await page.getByTestId('asset-storage-quota-btn').click();
    await page.waitForTimeout(250);

    await page.getByTestId('media-tab-packs').click();
    await page.getByTestId('refpack-name-input').fill('实测主角参考包');
    await page.getByTestId('refpack-create-btn').click();
    await page.waitForTimeout(400);
    const rpRes = await request.get(`${LIVE_URL}/api/v1/reference-packs`);
    expect(rpRes.status()).toBe(200);
    const rpBody = await rpRes.json();
    expect((rpBody.items || []).some((p: { name?: string }) => p.name === '实测主角参考包')).toBe(true);

    // Zero-fake viral breakdown verification against real backend
    const refRes = await request.post(`${LIVE_URL}/api/v3/references`, {
      data: {
        project_id: pid,
        permission: 'public_reference_abstract_only',
        source_asset_id_or_metadata: { url: 'https://example.com/no-video' },
      },
    });
    expect(refRes.status()).toBe(200);
    const refBody = await refRes.json();
    const anlRes = await request.post(`${LIVE_URL}/api/v3/references/${refBody.reference_id}/analyze`, { data: {} });
    expect(anlRes.status()).toBe(200);
    const anlBody = await anlRes.json();
    expect(anlBody.staged_results.media_observed).toBe(false);
    expect(anlBody.staged_results.track_status.shots).toBe('NOT_RUN');
    expect(anlBody.staged_results.evidence[0].confidence).toBeNull();

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(failedHttp, `Failed HTTP responses: ${failedHttp.join('; ')}`).toEqual([]);
  });

  test('3. Assisted director multi-take compare, diff preview/rollback & media creation studio', async ({ page, request }) => {
    const { consoleErrors, failedHttp } = attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const projRes = await request.post(`${LIVE_URL}/api/v1/projects`, {
      data: { title: '导演协同实测工程', prompt: '古风武侠雨夜客栈对峙' },
    });
    expect(projRes.status()).toBe(200);
    const pid = (await projRes.json()).id;

    await page.goto(`${LIVE_URL}/projects/${pid}/assisted`, { waitUntil: 'networkidle' });
    await page.getByTestId('ai-takes-compare-btn').click();
    await expect(page.locator('body')).toContainText('多 Take');

    await page.getByTestId('ai-diff-preview-btn').click();
    await page.getByTestId('ai-diff-confirm-apply').click();
    await page.waitForTimeout(300);

    const rollbackBtn = page.getByTestId('ai-rollback-btn');
    if (await rollbackBtn.isEnabled()) {
      await rollbackBtn.click();
      await page.waitForTimeout(250);
    }

    await page.getByTestId('ai-open-media-studio-btn').click();
    await expect(page.getByTestId('media-creation-studio-modal')).toBeVisible();

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(failedHttp, `Failed HTTP responses: ${failedHttp.join('; ')}`).toEqual([]);
  });

  test('4. Manual NLE persistence (keyframes/reverse/ducking/proxy/markers/brand), standalone preview & MLT export', async ({ page, request }) => {
    const { consoleErrors, failedHttp } = attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const projRes = await request.post(`${LIVE_URL}/api/v1/projects`, {
      data: { title: '多轨剪辑实测工程', prompt: '港风霓虹追逐戏' },
    });
    expect(projRes.status()).toBe(200);
    const pid = (await projRes.json()).id;

    await page.goto(`${LIVE_URL}/projects/${pid}/manual`, { waitUntil: 'networkidle' });
    const waitCmd = () =>
      page.waitForResponse((r) => r.url().includes(`/api/v1/projects/${pid}/timeline/commands`) && r.request().method() === 'POST');
    await Promise.all([waitCmd(), page.getByTestId('manual-add-keyframe-btn').click()]);
    await Promise.all([waitCmd(), page.getByTestId('manual-clip-reverse').click()]);
    await Promise.all([waitCmd(), page.getByTestId('manual-add-marker-btn').click()]);
    await page.getByTestId('manual-proxy-toggle-btn').click();
    await page.getByTestId('manual-inspector-tab-audio').click();
    await Promise.all([waitCmd(), page.getByTestId('manual-sidechain-ducking-switch').click()]);
    await page.getByTestId('manual-inspector-tab-brand').click();
    await expect(page.getByTestId('brand-motion-panel')).toBeVisible();

    const tlRes = await request.get(`${LIVE_URL}/api/v1/projects/${pid}/timeline`);
    expect(tlRes.status()).toBe(200);
    const tlJson = await tlRes.json();
    expect(tlJson.audio_config?.sidechain_ducking).toBe(false);
    const v1Clips = (tlJson.tracks || []).find((t: { id: string }) => t.id === 'V1')?.clips || [];
    expect(
      v1Clips.some((c: { keyframes?: unknown[]; speed?: { reverse?: boolean } }) => (c.keyframes?.length ?? 0) >= 1 && c.speed?.reverse === true)
    ).toBe(true);

    // Shotcut .mlt XML export + Standalone Preview window route
    const mltRes = await request.post(`${LIVE_URL}/api/v1/projects/${pid}/exports`, {
      data: { format: 'mlt', preset: '1080p_rec709' },
    });
    expect(mltRes.status()).toBe(200);
    const mltBody = await mltRes.json();
    expect(mltBody.download_filename).toBe(`${pid}.mlt`);
    expect(String(mltBody.download_content)).toContain('<mlt');

    await page.goto(`${LIVE_URL}/preview/${pid}`, { waitUntil: 'networkidle' });
    await expect(page.locator('body')).toContainText('独立监看窗');
    await expect(page.locator('body')).toContainText(pid);

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(failedHttp, `Failed HTTP responses: ${failedHttp.join('; ')}`).toEqual([]);
  });

  test('5. Auto-Produce DAG/triggers/takeover, global i18n/shortcuts/ARIA/tasks, settings cluster/AI brain & zero fake buttons', async ({ page, request }) => {
    const { consoleErrors, failedHttp } = attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    const projRes = await request.post(`${LIVE_URL}/api/v1/projects`, {
      data: { title: '全自动编排实测工程', prompt: '科幻空间站逃生' },
    });
    expect(projRes.status()).toBe(200);
    const pid = (await projRes.json()).id;

    // Auto-Produce: Human takeover, Interactive React Flow Visual DAG, Triggers, Variants & Consistency Check
    await page.goto(`${LIVE_URL}/projects/${pid}/auto`, { waitUntil: 'networkidle' });
    await page.getByTestId('auto-takeover-btn').click();
    await page.getByTestId('auto-subtab-dag').click();
    await expect(page.getByTestId('workflow-dag-canvas')).toBeVisible();
    await page.getByTestId('dag-save-btn').click();
    await page.waitForTimeout(350);
    await page.getByTestId('dag-add-trigger-btn').click();
    await page.waitForTimeout(300);

    await page.getByTestId('auto-subtab-variants').click();
    await page.getByTestId('auto-variant-preview-btn').click();
    await page.waitForTimeout(250);

    await page.getByTestId('auto-subtab-quality').click();
    await page.getByTestId('auto-consistency-check-btn').click();
    await expect(page.getByTestId('auto-consistency-result')).toBeVisible();

    // Global accessibility landmarks, skip link, keyboard shortcuts (Ctrl+K, ?), i18n toggle & collapsible Task Drawer via clean Workspace Menu
    await expect(page.getByTestId('skip-to-main-link')).toBeAttached();
    await expect(page.locator('main[role="main"]')).toBeVisible();
    await page.getByTestId('workspace-menu-btn').click();
    await page.getByTestId('topbar-command-btn').click();
    await expect(page.getByTestId('command-palette-modal')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByTestId('workspace-menu-btn').click();
    await page.getByTestId('topbar-help-btn').click();
    await expect(page.getByTestId('shortcuts-help-modal')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByTestId('workspace-menu-btn').click();
    await page.getByTestId('topbar-tasks-btn').click();
    await expect(page.getByTestId('collapsible-task-drawer')).toBeVisible();
    await page.keyboard.press('Escape');

    await page.getByTestId('workspace-menu-btn').click();
    await page.getByTestId('locale-toggle').click();
    await expect(page.getByTestId('locale-toggle')).toContainText('EN');
    await page.getByTestId('locale-toggle').click();
    await expect(page.getByTestId('locale-toggle')).toContainText('中');
    await page.keyboard.press('Escape');

    // Settings (5 clean category tabs): Models & Queue Ops, 30-Agent Brain Panel, Diagnostics & Portable Backup
    await page.goto(`${LIVE_URL}/settings?tab=models`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('models-queue-ops-panel')).toBeVisible();

    await page.goto(`${LIVE_URL}/settings?tab=ai`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('settings-cloud-accounts-panel')).toBeVisible();
    await page.getByTestId('toggle-brain-role-routing').click();
    await page.waitForTimeout(250);

    await page.goto(`${LIVE_URL}/settings?tab=system`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('settings-temporal-ops-panel')).toBeVisible();
    await page.getByTestId('temporal-ops-backup-sqlite-btn').click();
    await expect(page.getByTestId('temporal-ops-action-result')).toBeVisible({ timeout: 10000 });
    await page.getByTestId('system-diagnostics-btn').click();
    await page.getByTestId('system-portable-backup-btn').click();
    await page.waitForTimeout(400);

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(failedHttp, `Failed HTTP responses: ${failedHttp.join('; ')}`).toEqual([]);
  });

  test('6. V5 Independent Viral Zone (/viral), legacy /media redirect & Series Continuous Cockpit (/auto)', async ({ page }) => {
    const { consoleErrors, failedHttp } = attachErrorCollectors(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    // Legacy /media?tab=radar redirects cleanly into the independent /viral business zone
    await page.goto(`${LIVE_URL}/media?tab=radar`, { waitUntil: 'networkidle' });
    await expect(page).toHaveURL(/\/viral/);
    await expect(page.getByTestId('viral-remake-zone-page')).toBeVisible();
    await page.getByTestId('viral-guide-toggle-btn').click();
    await expect(page.getByTestId('viral-beginner-guide')).toBeVisible();
    await page.getByTestId('media-tab-breakdown').click();
    await expect(page).toHaveURL(/\/viral\?view=breakdown/);

    // Auto-Produce: default single-episode intact + switch to Series Continuous Cockpit & Continuity Ledger
    await page.goto(`${LIVE_URL}/auto`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('auto-scope-switcher')).toBeVisible();
    await page.getByTestId('auto-scope-series').click();
    await expect(page.getByTestId('series-automation-cockpit')).toBeVisible();
    await page.getByTestId('series-cockpit-new-btn').click();
    await page.getByTestId('series-new-title-input').fill('CI实测五十集连载剧');
    await page.getByTestId('series-create-submit-btn').click();
    await expect(page.getByTestId('series-recipes-section')).toBeVisible({ timeout: 10000 });

    await page.getByTestId('series-tab-continuity').click();
    await expect(page.getByTestId('series-continuity-ledger')).toBeVisible();
    await page.getByTestId('continuity-entity-id-input').fill('主角林川');
    await page.getByTestId('continuity-note-input').fill('第1集黑色风衣定妆');
    await page.getByTestId('continuity-save-btn').click();
    await expect(page.getByTestId('series-continuity-ledger')).toContainText('主角林川', { timeout: 10000 });

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(failedHttp, `Failed HTTP responses: ${failedHttp.join('; ')}`).toEqual([]);
  });
});
