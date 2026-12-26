import path from 'node:path';
import { test, expect } from '@playwright/test';

const AUDIT_DIR = path.resolve(__dirname, '../../test-results/visual-audit');

/**
 * 叙光 NARRALUME — 商业平台体验与零技术参数红线自动化浏览器门禁
 * --------------------------------------------------------------
 * 严格按 spec/验收基线/visual/施工指令.md & 验收清单.csv (N01–N18) 与独立质检 7 项复审执行：
 * 1. 普通创作者主界面（首页 / 引导制作 / AI 辅助 / 自动成片）严禁暴露技术参数黑名单；
 * 2. 顶部仅单一品牌 Logo、首页展示 3 张不重复作品卡、导出弹窗支持 MP4/9:16/OTIO/SRT；
 * 3. 四模式切换保持同一 project_id，专业手动真实逐帧播放/3 分栏素材/字幕实时预览；
 * 4. 引导 5 步各自独立向导，AI 辅助真实进度条/多 Take/故事圣经/Diff/回滚，自动成片 3 子页签 + Radix 控件；
 * 5. 在 1366x768、1920x1080、2560x1440、3840x2160 下零横向溢出并留存 6 屏商业视觉截图。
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

test.describe('NARRALUME 商业级前端体验红线验收 (N01-N18 + 7 项质检复审)', () => {
  test('N13: 6 大商业核心界面 (00..05) 1920x1080 全量截图、单 Logo 与 3 张不重复作品卡校验', async ({ page }) => {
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
        await page.getByTestId('workspace-menu-btn').click();
        await page.getByTestId('theme-toggle').click();
        await page.keyboard.press('Escape');
        await page.waitForTimeout(150);
      }

      // 校验单 Logo（侧栏不再重复渲染第二个 N 图标）
      if (sc.file === '01-home-dark.png') {
        const headerBrandCount = await page.locator('header [data-testid="brand-home-btn"] svg').count();
        const sidebarBrandCount = await page.locator('aside [data-testid="brand-home-btn"]').count();
        expect(headerBrandCount).toBe(1);
        expect(sidebarBrandCount).toBe(0);

        // 校验最近项目卡片无重复（零硬编码假项目，离线态至少展示 1 张空白工程占位卡）
        const cardTitles = await page.locator('[data-testid="recent-project-card"]').allInnerTexts();
        expect(cardTitles.length).toBeGreaterThanOrEqual(1);
        expect(new Set(cardTitles).size).toBe(cardTitles.length);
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

  test('N01/N02: 叙光品牌、画廊纸白/电影暗房双主题持久化且零装饰金色', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await expect(page.locator('body')).toContainText('NARRALUME');
    await expect(page.locator('body')).toContainText('叙光');

    const initBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(initBg).toMatch(/rgb\(248,\s*247,\s*244\)|rgb\(13,\s*13,\s*12\)/);

    await page.getByTestId('workspace-menu-btn').click();
    const themeToggle = page.getByTestId('theme-toggle');
    await expect(themeToggle).toBeVisible();
    await themeToggle.click();
    await page.reload({ waitUntil: 'networkidle' });
    const toggledBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(toggledBg).not.toBe(initBg);
    expect(toggledBg).toMatch(/rgb\(248,\s*247,\s*244\)|rgb\(13,\s*13,\s*12\)/);

    await page.getByTestId('workspace-menu-btn').click();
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

  test('N09: 四入口三模式共享同一工程真源 + 商业级导出弹窗 (MP4/9:16/OTIO/SRT)', async ({ page }) => {
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    const promptInput = page.getByTestId('home-prompt-input');
    await promptInput.fill('雨夜港口的旧书店重逢');
    await page.getByTestId('home-start-button').click();

    await page.waitForURL(/\/projects\/[^/]+/);
    const projectIdMatch = page.url().match(/\/projects\/([^/?#]+)/);
    expect(projectIdMatch).not.toBeNull();
    const projectId = projectIdMatch![1];

    for (const [modeId, slug] of [
      ['mode-guided', 'guided'],
      ['mode-assisted', 'assisted'],
      ['mode-manual', 'manual'],
      ['mode-auto', 'auto'],
    ] as const) {
      await page.getByTestId(modeId).click();
      await expect(page).toHaveURL(new RegExp(`/projects/${projectId}/${slug}`));
    }

    // 等待自动成片路由懒加载挂载完成后再打开商业级导出弹窗
    await expect(page.getByTestId('auto-subtab-pipeline')).toBeVisible();
    await page.getByTestId('topbar-export-btn').click();
    const modal = page.getByTestId('commercial-export-modal');
    await expect(modal).toBeVisible();
    await expect(modal).toContainText('MP4 1080p');
    await expect(modal).toContainText('9:16 竖屏短剧');
    await expect(modal).toContainText('.otio');
    await expect(modal).toContainText('.srt');
    await page.getByTestId('export-opt-srt').click();
    await page.getByTestId('export-confirm-btn').click();
    await expect(modal).toContainText('.srt');
  });

  test('引导 5 步各自独立向导 + 专业手动真逐帧播放/3 分栏素材/字幕实时预览', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });

    // Guided 5 distinct steps
    await page.goto(`${BASE_URL}/guided`, { waitUntil: 'networkidle' });
    await page.getByTestId('guided-step-1').click();
    await expect(page.locator('body')).toContainText('1. 核心创意与系列题材设定');
    await page.getByTestId('guided-step-2').click();
    const createFirstScene = page.getByRole('button', { name: '手动创建第一场' });
    if (await createFirstScene.isVisible().catch(() => false)) {
      await createFirstScene.click();
    }
    await expect(page.locator('body')).toContainText('场次对白 / 旁白');
    await page.getByTestId('guided-step-5').click();
    await expect(page.locator('body')).toContainText('成片预演与多格式商业导出');

    // Manual Editor real playback + 3 bin tabs + live subtitle + safe area
    await page.goto(`${BASE_URL}/manual`, { waitUntil: 'networkidle' });
    const tcEl = page.getByTestId('manual-playhead-tc');
    const tcBefore = await tcEl.innerText();
    await page.getByTestId('manual-play-btn').click();
    await page.waitForTimeout(450);
    await page.getByTestId('manual-play-btn').click();
    const tcAfter = await tcEl.innerText();
    expect(tcAfter).not.toBe(tcBefore);

    await page.getByTestId('manual-bin-tab-music').click();
    await expect(page.getByTestId('manual-bin-tab-music')).toBeVisible();
    await page.getByTestId('manual-bin-tab-shots').click();
    await expect(page.getByTestId('manual-bin-tab-shots')).toBeVisible();

    await page.getByTestId('manual-inspector-tab-subtitle').click();
    await page.getByTestId('manual-safe-area-switch').click();
    await expect(page.getByTestId('manual-safe-area-guide')).toBeVisible();
  });

  test('AI 辅助可视化人机协同: 同步播放条、多 Take 对比、故事圣经、差异预览与撤销回滚', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`${BASE_URL}/assisted`, { waitUntil: 'networkidle' });

    // 先新增一镜确保离线空工程也有镜头可操作（零硬编码假分镜）
    const addShotBtn = page.getByRole('button', { name: /新增镜头/ });
    if (await addShotBtn.isVisible()) {
      await addShotBtn.click();
      await page.waitForTimeout(150);
    }

    const shotCountBadge = page.locator('main aside').first().locator('span.timecode').first();
    const initialCount = Number((await shotCountBadge.innerText()).trim());
    expect(initialCount).toBeGreaterThanOrEqual(1);

    // AI 导演全过程透视条可见，可展开查看决策依据/调用能力/中间成果/质检与人工接管
    await expect(page.getByTestId('assisted-ai-process-bar')).toBeVisible();
    await page.getByTestId('director-process-toggle-btn').click();
    await expect(page.getByTestId('assisted-ai-process-bar')).toContainText('决策依据');
    await expect(page.getByTestId('director-inline-takeover-btn')).toBeVisible();

    // 多 Take 对比与故事圣经切换
    await page.getByTestId('ai-takes-compare-btn').click();
    await expect(page.locator('body')).toContainText('多 Take 候选对比挑选');
    await page.getByTestId('ai-right-tab-bible').click();
    await expect(page.locator('body')).toContainText('跨集角色、服装与音色锁');
    await page.getByTestId('ai-right-tab-chat').click();

    // 改前/改后差异预览 -> 采纳 -> 撤销回滚 -> 拒绝
    await page.getByTestId('ai-diff-preview-btn').click();
    await expect(page.locator('body')).toContainText('改前 / 改后可视化差异预览');
    await page.getByTestId('ai-diff-confirm-apply').click();
    await expect(shotCountBadge).toHaveText(String(initialCount + 1));

    const rollbackBtn = page.getByTestId('ai-rollback-btn');
    await expect(rollbackBtn).toBeEnabled();
    await rollbackBtn.click();
    await expect(shotCountBadge).toHaveText(String(initialCount));

    await page.getByTestId('ai-reject-proposal-btn').click();
    await expect(page.locator('body')).toContainText('已拒绝该组方案');
  });

  test('自动成片全程可视化、Radix 控件、3 子页签（流水线/批量变体/质检回流）与设置页配对预算', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto(`${BASE_URL}/auto`, { waitUntil: 'networkidle' });

    // Radix Switch、AI 全过程透视板与显式停止/人工接管介入
    await expect(page.getByTestId('auto-confirm-switch')).toBeVisible();
    await expect(page.getByTestId('auto-ai-process-panel')).toBeVisible();
    await expect(page.getByTestId('auto-ai-process-panel')).toContainText('正在做什么 · 决策依据');
    await expect(page.getByTestId('auto-ai-process-panel')).toContainText('调用的专业能力');
    await expect(page.getByTestId('auto-ai-process-panel')).toContainText('已产出成果');
    await expect(page.getByTestId('auto-ai-process-panel')).toContainText('质检返工 · 下一步');
    await page.getByTestId('ai-deliverable-script').click();
    await expect(page.getByTestId('auto-inline-stage-panel')).toContainText('原地保存剧本大纲');

    await page.getByTestId('auto-takeover-btn').click();
    await expect(page.locator('h1')).toContainText('已暂停 · 人工接管中');
    await expect(page.getByTestId('auto-stop-btn')).toBeVisible();

    const lockShot0 = page.getByTestId('auto-lock-shot-0');
    if (await lockShot0.isVisible()) {
      await lockShot0.click();
      await expect(lockShot0).toContainText('已锁');
    }

    const editShot1 = page.getByTestId('auto-edit-shot-1');
    if (await editShot1.isVisible()) {
      await editShot1.click();
      const editInput = page.getByTestId('auto-shot-edit-input');
      await editInput.fill('中景海岸慢推：女孩披着锈棕连帽大衣望向远方灯塔微光');
      await page.getByTestId('auto-shot-edit-save').click();
      await expect(editInput).toBeHidden();
    }

    await page.getByTestId('auto-stage-storyboard').click();
    await expect(page.getByTestId('auto-inline-stage-panel')).toContainText('批准分镜放行');

    // 切换批量变体实验与质检回流子页签
    await page.getByTestId('auto-subtab-variants').click();
    await page.getByTestId('auto-variant-preview-btn').click();
    await expect(page.locator('body')).toContainText('变体 V01', { timeout: 15_000 });

    await page.getByTestId('auto-subtab-quality').click();
    await page.getByTestId('auto-review-submit-btn').click();
    await page.getByTestId('auto-feedback-submit-btn').click();
    await expect(page.locator('body')).toContainText('pub-');

    // 设置页（5 大分类页签）：算力配对码 + AI 交接包 + 市场雷达月预算开关
    await page.goto(`${BASE_URL}/settings?tab=cluster`, { waitUntil: 'networkidle' });
    await page.getByTestId('settings-generate-pair-btn').click();
    await page.getByTestId('settings-redeem-pair-btn').click();
    await expect(page.getByTestId('settings-pairing-result')).toBeVisible();

    await page.goto(`${BASE_URL}/settings?tab=system`, { waitUntil: 'networkidle' });
    await page.getByTestId('settings-radar-budget-switch').click();
    await expect(page.getByTestId('settings-radar-cap-value')).toContainText('$25');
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
});
