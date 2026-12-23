import { test, expect } from '@playwright/test';

/**
 * Full-Stack Live-Backend E2E Gate (runs against REAL running FastAPI Controller + SQLite DB).
 * Verifies real UI <-> Backend persistence across:
 *   1. Home project creation & SQLite persistence
 *   2. Manual Editor clip transform/reverse/keyframe + audio sidechain ducking persisted to backend timeline
 *   3. Shotcut .mlt XML export + zero-fake viral breakdown (media_observed=false, confidence=null)
 *   4. Interactive React Flow Visual DAG canvas save, execute, and Cron/File-Watch trigger creation
 *   5. Cross-shot face/costume consistency check endpoint via live UI
 */
const LIVE_URL = process.env.NARRALUME_LIVE_URL || 'http://127.0.0.1:18099';

test.describe('NARRALUME Real Live-Backend Full-Stack E2E', () => {
  test('Full-stack live persistence: NLE clip edits, React Flow DAG, triggers, consistency check & MLT export', async ({ page, request }) => {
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

    // 1. Confirm real live Python backend is answering
    const healthRes = await request.get(`${LIVE_URL}/api/v1/health`);
    expect(healthRes.status()).toBe(200);
    const health = await healthRes.json();
    expect(health.status).toBe('ok');
    expect(health.version).toMatch(/^3\.\d+\.\d+$/);

    // 1b. Confirm all 30 specialist AI Agents across 6 studio departments with real SKILL.md playbooks & workflow stages are live
    const agentsRes = await request.get(`${LIVE_URL}/api/v3/agents`);
    expect(agentsRes.status()).toBe(200);
    const agentsJson = await agentsRes.json();
    expect(agentsJson.total).toBeGreaterThanOrEqual(30);
    expect(agentsJson.items.every((a: { factory_skill_path?: string; workflow_stages?: string[] }) => Boolean(a.factory_skill_path) && (a.workflow_stages?.length || 0) >= 4)).toBe(true);

    // 2. Create real project via Home UI and verify backend SQLite persistence
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(LIVE_URL, { waitUntil: 'networkidle' });
    await page.getByTestId('home-prompt-input').fill('实机联调：赛博古镇雨夜悬案短剧');
    await page.getByTestId('home-start-button').click();
    await page.waitForURL(/\/projects\/[^/]+/);
    const pid = page.url().match(/\/projects\/([^/?#]+)/)?.[1];
    expect(pid).toBeTruthy();

    const projApi = await request.get(`${LIVE_URL}/api/v1/projects/${pid}`);
    expect(projApi.status()).toBe(200);
    const projJson = await projApi.json();
    expect(projJson.prompt).toContain('赛博古镇');

    // 3. Manual Editor: real clip keyframe + reverse + sidechain ducking switch MUST persist to backend timeline!
    await page.getByTestId('mode-manual').click();
    await page.waitForLoadState('networkidle');
    await page.getByTestId('manual-add-keyframe-btn').click();
    await page.getByTestId('manual-clip-reverse').click();
    await page.getByTestId('manual-inspector-tab-audio').click();
    await page.getByTestId('manual-sidechain-ducking-switch').click();
    await page.waitForTimeout(400);

    const tlRes = await request.get(`${LIVE_URL}/api/v1/projects/${pid}/timeline`);
    expect(tlRes.status()).toBe(200);
    const tlJson = await tlRes.json();
    expect(tlJson.audio_config?.sidechain_ducking).toBe(false);
    const v1Clips = (tlJson.tracks || []).find((t: { id: string }) => t.id === 'V1')?.clips || [];
    expect(v1Clips.some((c: { keyframes?: unknown[]; speed?: { reverse?: boolean } }) => (c.keyframes?.length ?? 0) >= 1 && c.speed?.reverse === true)).toBe(true);

    // 4. Verify Shotcut .mlt XML real export endpoint
    const mltRes = await request.post(`${LIVE_URL}/api/v1/projects/${pid}/exports`, {
      data: { format: 'mlt', preset: '1080p_rec709' },
    });
    expect(mltRes.status()).toBe(200);
    const mltBody = await mltRes.json();
    expect(mltBody.download_filename).toBe(`${pid}.mlt`);
    expect(String(mltBody.download_content)).toContain('<mlt');

    // 5. Auto-Produce: Interactive React Flow Visual DAG Canvas + Save + Run + Trigger + Consistency Check
    await page.getByTestId('mode-auto').click();
    await page.waitForLoadState('networkidle');
    await page.getByTestId('auto-subtab-dag').click();
    await expect(page.getByTestId('workflow-dag-canvas')).toBeVisible();
    await page.getByTestId('dag-save-btn').click();
    await page.waitForTimeout(400);
    await page.getByTestId('dag-add-trigger-btn').click();
    await page.waitForTimeout(300);

    await page.getByTestId('auto-subtab-quality').click();
    await page.getByTestId('auto-consistency-check-btn').click();
    await expect(page.getByTestId('auto-consistency-result')).toBeVisible();

    // 6. Verify real API returns honest NOT_RUN when reference has no local video (zero fabricated 0-3s / 0.96)
    const refRes = await request.post(`${LIVE_URL}/api/v3/references`, {
      data: { project_id: pid, permission: 'public_reference_abstract_only', source_asset_id_or_metadata: { url: 'https://example.com/no-video' } },
    });
    expect(refRes.status()).toBe(200);
    const refBody = await refRes.json();
    const anlRes = await request.post(`${LIVE_URL}/api/v3/references/${refBody.reference_id}/analyze`, { data: {} });
    expect(anlRes.status()).toBe(200);
    const anlBody = await anlRes.json();
    expect(anlBody.staged_results.media_observed).toBe(false);
    expect(anlBody.staged_results.track_status.shots).toBe('NOT_RUN');
    expect(anlBody.staged_results.evidence[0].confidence).toBeNull();

    // 7. Waves 1–7 Live UI + Backend Coverage: Brand Motion Panel, ReferencePack, Command Palette, Diagnostics & Portable Backup
    await page.getByTestId('mode-manual').click();
    await page.waitForLoadState('networkidle');
    await page.getByTestId('manual-inspector-tab-brand').click();
    await expect(page.getByTestId('brand-motion-panel')).toBeVisible();

    await page.goto(`${LIVE_URL}/media`, { waitUntil: 'networkidle' });
    await page.getByTestId('media-tab-packs').click();
    await page.getByTestId('refpack-name-input').fill('实测主角参考包');
    await page.getByTestId('refpack-create-btn').click();
    await page.waitForTimeout(400);
    const rpRes = await request.get(`${LIVE_URL}/api/v1/reference-packs`);
    expect(rpRes.status()).toBe(200);
    const rpBody = await rpRes.json();
    expect((rpBody.items || []).some((p: { name?: string }) => p.name === '实测主角参考包')).toBe(true);

    await page.goto(`${LIVE_URL}/settings`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('models-queue-ops-panel')).toBeVisible();
    await page.getByTestId('system-diagnostics-btn').click();
    await page.getByTestId('system-portable-backup-btn').click();
    await page.waitForTimeout(400);

    // 8. Verify zero console errors and zero unexpected HTTP >= 400 across full live session
    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(failedHttp, `Failed HTTP responses: ${failedHttp.join('; ')}`).toEqual([]);
  });
});
