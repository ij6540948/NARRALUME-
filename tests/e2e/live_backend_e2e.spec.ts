import { test, expect } from '@playwright/test';

/**
 * Full-Stack Live-Backend E2E Gate (runs against REAL running FastAPI Controller + SQLite DB).
 * Prevents static-preview-only green CI from masking real API/UI mismatches.
 */
const LIVE_URL = process.env.NARRALUME_LIVE_URL || 'http://127.0.0.1:18099';

test.describe('NARRALUME Real Live-Backend Full-Stack E2E', () => {
  test('Live Controller health, zero console/HTTP>=400 errors, real project persistence & zero fake viral data', async ({ page, request }) => {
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
    expect(health.version).toBe('3.0.0');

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

    // 3. Navigate all 4 creator modes + Viral Factory + Settings on live backend
    for (const modeId of ['mode-guided', 'mode-assisted', 'mode-manual', 'mode-auto']) {
      await page.getByTestId(modeId).click();
      await page.waitForLoadState('networkidle');
    }

    // 4. Verify real API returns honest NOT_RUN when reference has no local video (zero fabricated 0-3s / 0.96)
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

    // 5. Verify zero console errors and zero unexpected HTTP >= 400 across full live session
    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(failedHttp, `Failed HTTP responses: ${failedHttp.join('; ')}`).toEqual([]);
  });
});
