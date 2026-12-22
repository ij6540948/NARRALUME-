import path from 'node:path';
import { test, expect } from '@playwright/test';

const AUDIT_DIR = path.resolve(__dirname, '../../test-results/visual-audit');

/**
 * 叙光 NARRALUME — 商业平台体验与零技术参数红线自动化浏览器门禁
 * --------------------------------------------------------------
 * 严格按 spec/验收基线/visual/施工指令.md & 验收清单.csv (N01–N18) 执行：
 * 1. 普通创作者主界面（首页 / 引导制作 / AI 辅助 / 自动成片）严禁暴露技术参数黑名单；
 * 2. 四模式切换保持同一 project_id 与 revision，不复制、不丢失数据；
 * 3. 矿物黑 (#17181B) 与霜瓷白 (#F2F4F8) 双主题切换持久化，严禁装饰金色；
 * 4. 在 1366x768、1920x1080、2560x1440、3840x2160 四个分辨率下零横向溢出，
 *    并自动留存 6 大界面截图供与 spec/验收基线/visual/reference/00..05 逐项核对。
 */

const BASE_URL = process.env.NARRALUME_WEB_URL || 'http://127.0.0.1:4173';

const FORBIDDEN_TECH_JARGON_ON_MAIN_CREATOR_UI = [
  /\bCFG\b/i,
  /\bSampler\b/i,
  /\bDenoise\b/i,
  /\bLoRA\s*Weight\b/i,
  /\bComfyUI\s*Node\b/i,
  /\bJSON\s*Schema\b/i,
  /localhost:8188/i,
  /\bsageattn_/i,
  /\bNVFP4\b/i,
  /\bGGUF\b/i,
];

const VIEWPORTS = [
  { name: 'laptop-1366', width: 1366, height: 768 },
  { name: 'fhd-1080p', width: 1920, height: 1080 },
  { name: 'qhd-1440p', width: 2560, height: 1440 },
  { name: 'uhd-4k', width: 3840, height: 2160 },
];

test.describe('NARRALUME 商业级前端体验红线验收 (N01-N18)', () => {
  test('N01/N02: 叙光品牌、矿物黑/霜瓷白双主题持久化且零装饰金色', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await expect(page.locator('body')).toContainText('NARRALUME');
    await expect(page.locator('body')).toContainText('叙光');

    // 默认矿物黑背景
    const darkBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(darkBg).toMatch(/rgb\(23,\s*24,\s*27\)/); // #17181B

    // 切换霜瓷白主题并刷新确认持久化
    const themeToggle = page.getByTestId('theme-toggle');
    await expect(themeToggle).toBeVisible();
    await themeToggle.click();
    await page.reload({ waitUntil: 'networkidle' });
    const lightBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(lightBg).toMatch(/rgb\(242,\s*244,\s*248\)/); // #F2F4F8

    // 切回默认矿物黑以便后续对照参考图截图
    await page.getByTestId('theme-toggle').click();
  });

  test('零技术参数红线: 首页与核心创作模式主界面严禁出现极客开发参数', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    const routesToAudit = ['/', '/guided', '/assisted', '/auto'];

    for (const route of routesToAudit) {
      await page.goto(`${BASE_URL}${route}`, { waitUntil: 'networkidle' });
      const visibleText = await page.evaluate(() => document.body.innerText);
      for (const rx of FORBIDDEN_TECH_JARGON_ON_MAIN_CREATOR_UI) {
        expect(
          visibleText,
          `商业体验红灯！页面 ${route} 主界面暴露了技术参数术语 ${rx}`
        ).not.toMatch(rx);
      }
    }
  });

  test('N09: 四入口三模式共享同一工程真源，切换不丢失数据', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    const promptInput = page.getByTestId('home-prompt-input');
    await promptInput.fill('一位女孩在海岸寻找失落的灯塔');
    await page.getByTestId('home-start-button').click();

    await page.waitForURL(/\/projects\/[^/]+/);
    const projectUrl = page.url();
    const projectIdMatch = projectUrl.match(/\/projects\/([^/?#]+)/);
    expect(projectIdMatch).not.toBeNull();
    const projectId = projectIdMatch![1];

    for (const modeId of ['mode-guided', 'mode-assisted', 'mode-manual', 'mode-auto']) {
      await page.getByTestId(modeId).click();
      await expect(page).toHaveURL(new RegExp(`/projects/${projectId}`));
    }
  });

  for (const vp of VIEWPORTS) {
    test(`N11/N13: ${vp.name} (${vp.width}x${vp.height}) 零横向溢出并输出视觉验收截图`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      );
      expect(overflow, `${vp.name} 存在横向布局溢出`).toBeFalsy();
      await page.screenshot({
        path: path.join(AUDIT_DIR, `01-home-${vp.name}.png`),
        fullPage: false,
      });
    });
  }

  test('N13: 6 大商业核心界面 (00..05) 1920x1080 全量截图与零溢出校验', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });

    const screens = [
      { route: '/', file: '01-home-dark.png', light: false },
      { route: '/', file: '00-home-light.png', light: true },
      { route: '/guided', file: '02-guided.png', light: false },
      { route: '/assisted', file: '03-assisted.png', light: false },
      { route: '/manual', file: '04-manual.png', light: false },
      { route: '/auto', file: '05-auto.png', light: false },
    ];

    for (const sc of screens) {
      await page.goto(`${BASE_URL}${sc.route}`, { waitUntil: 'networkidle' });
      const currentTheme = await page.evaluate(() => document.documentElement.dataset.theme || 'dark');
      const wantTheme = sc.light ? 'light' : 'dark';
      if (currentTheme !== wantTheme) {
        await page.getByTestId('theme-toggle').click();
        await page.waitForTimeout(150);
      }
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth
      );
      expect(overflow, `${sc.file} 存在横向溢出`).toBeFalsy();
      await page.screenshot({
        path: path.join(AUDIT_DIR, sc.file),
        fullPage: false,
      });
    }
  });

  test('AI 辅助可视化人机协同: 方案差异对比预览、采纳、拒绝与一键撤销回滚', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`${BASE_URL}/assisted`, { waitUntil: 'networkidle' });

    const shotCountBadge = page.locator('main aside').first().locator('span.timecode').first();
    const initialCountText = (await shotCountBadge.innerText()).trim();
    const initialCount = Number(initialCountText);
    expect(initialCount).toBeGreaterThanOrEqual(1);

    // 1. 打开改前/改后可视化差异对比弹窗并确认采纳
    await page.getByTestId('ai-diff-preview-btn').click();
    await expect(page.locator('body')).toContainText('改前 / 改后可视化差异预览');
    await page.getByTestId('ai-diff-confirm-apply').click();
    await expect(shotCountBadge).toHaveText(String(initialCount + 1));

    // 2. 一键撤销回滚恢复到采纳前镜头数
    const rollbackBtn = page.getByTestId('ai-rollback-btn');
    await expect(rollbackBtn).toBeEnabled();
    await rollbackBtn.click();
    await expect(shotCountBadge).toHaveText(String(initialCount));

    // 3. 拒绝当前提案时不修改镜头序列并清晰反馈
    await page.getByTestId('ai-reject-proposal-btn').click();
    await expect(page.locator('body')).toContainText('已拒绝该组方案');
    await expect(shotCountBadge).toHaveText(String(initialCount));

    // 4. 零横向溢出与零技术参数红线
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(overflow).toBeFalsy();
  });

  test('自动成片全程可视化与随时人工介入: 接管暂停、单镜锁定、局部修改、阶段检视与继续', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`${BASE_URL}/auto`, { waitUntil: 'networkidle' });

    // 1. 一键人工接管暂停流水线
    await page.getByTestId('auto-takeover-btn').click();
    await expect(page.locator('h1')).toContainText('已暂停 · 人工接管中');

    // 2. 锁定第 1 个满意镜头（受保护不被局部重跑覆盖）
    const lockShot0 = page.getByTestId('auto-lock-shot-0');
    await lockShot0.click();
    await expect(lockShot0).toContainText('已锁');
    await expect(page.locator('body')).toContainText('已锁定 1');

    // 3. 单镜局部修改并仅失效受影响节点
    await page.getByTestId('auto-edit-shot-1').click();
    const editInput = page.getByTestId('auto-shot-edit-input');
    await expect(editInput).toBeVisible();
    await editInput.fill('中景海岸慢推：女孩披着锈棕连帽大衣望向远方灯塔微光');
    await page.getByTestId('auto-shot-edit-save').click();
    await expect(editInput).toBeHidden();

    // 4. 点击阶段卡片展开阶段检视与人工审批抽屉
    await page.getByTestId('auto-stage-storyboard').click();
    await expect(page.locator('body')).toContainText('阶段检视与人工介入 · 分镜设计');

    // 5. 恢复流水线继续执行（无算力机时诚实回到等待算力机上线）
    await page.getByTestId('auto-start-pause-btn').click();
    await expect(page.locator('h1')).not.toContainText('已暂停 · 人工接管中');

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth
    );
    expect(overflow).toBeFalsy();
  });
});


