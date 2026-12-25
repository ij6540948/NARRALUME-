# NARRALUME 叙光｜Wave 2 + Wave 3 总装集成与第 8 步视觉升级施工清单

> 编制日期：2026-12-25｜目标仓库：`G:\FilmForge\NARRALUME-`｜分支：`build/reinforced`

## 一、自检错误/自研盘点
1. **双语词典分散待合流**：W2-C1 与 W2-C2 各自并行在页面中通过 `defaultValue` 新增了中文键，需统一合入 `apps/web/src/i18n/zh-CN.json` 与 `apps/web/src/i18n/en.json`，防止英文模式下局部文案回退中文。
2. **既有 E2E 选择器与 `A21-08` 对齐核查**：`A21-08` 将默认顶层 `StageKit` 专业按钮收拢至 `<details data-testid="advanced-settings">`，需核查 `tests/e2e/commercial_ui_gate.spec.ts` 中测试高级设置弹窗的 3 处前置展开动作（严禁弱化断言，只补展开前置点击）。
3. **新增 Wave 2 端到端与无障碍门禁缺口**：需在 `tests/e2e/wave2_ui_gate.spec.ts` 补齐 `A01-04`、`A01-09`、`A01-10`、`A01-11`、`A01-12`、`A02-08`、`A21-08`、`A21-12`、`A21-18`、`A21-20`（1000 素材虚拟滚动）、`A21-22`、`A25-11`、`A29-02`（1366/1920/2K/4K 高 DPI）、`A29-07`（1080p 代理 scrub P95 ≤ 200ms）、`A29-10`（125% 缩放全键盘）、`A29-12`（3 条典型流程截图）、`A29-14`、`X07-06`、`X07-07`、`提12` 全量实测。
4. **第 8 步整体布局与高质感皮肤（`提07`、`提08`）**：在全部功能 E2E 闭环并推 Checkpoint 3 后，激活 `hallmark` 技能以统一设计变量完成深浅双主题高质感皮肤与信息层次升级，并在 1366–4K 截图看图验收。

## 二、修复/替换清单
1. 合并 W2-C1 / W2-C2 全部 i18n 键到 `apps/web/src/i18n/zh-CN.json` 与 `apps/web/src/i18n/en.json`（零技术黑话 `TECH_WORDS`）。
2. 全量重编 `apps/web` + `apps/editor`，跑通既有 `tests/e2e/commercial_ui_gate.spec.ts` + 新增 `tests/e2e/wave2_ui_gate.spec.ts`（含 `@axe-core/playwright` WCAG 2.1 AA 对比度/焦点扫描与多分辨率截图看图）。
3. 运行 `gates/anti_reinvent_gate.py --mode full`、`scripts/verify_release.py`、全量主控与 Worker pytest，用 `mark.py` 实事求是更新 `spec/施工清单.csv` 与 `接着干.md`，提交推送 Checkpoint 3。
4. 执行第 8 步 `提07` / `提08`（激活 `hallmark` 技能、`sloplint` 检查、设计 Token 统一升级深浅双皮肤、双构建 + 全量 Playwright + 逐张看图验收），提交推送 Checkpoint 4。

## 三、成熟开源替换调研
- 全部采用已锁高星开源依赖与测试框架，零新增自研库：
  - 国际化：`i18next@27.2.16` + `react-i18next@18.0.4`（已锁）
  - 快捷键：`react-hotkeys-hook@5.4.0`（已锁）
  - 面板布局：`react-resizable-panels@4.28.1`（已锁）
  - 无障碍自动化：`@axe-core/playwright@4.14.1`（已锁）
  - 端到端测试：`@playwright/test@^1.52.0`（已锁）
  - 虚拟滚动：`@tanstack/react-virtual@3.15.4`（已锁）
  - 拖放：`@atlaskit/pragmatic-drag-and-drop@1.7.7`（已锁）

## 四、定稿施工清单
1. 合入 W2-C1 + W2-C2 全部双语词典键至 `zh-CN.json` / `en.json`；
2. 统一构建 `apps/web` 与 `apps/editor` 并验证 `tsc --noEmit` 0 错误；
3. 编写并实测 `tests/e2e/wave2_ui_gate.spec.ts` + 回归 `tests/e2e/commercial_ui_gate.spec.ts`，逐张用 `read_file` 看图验收；
4. 运行 `gates/anti_reinvent_gate.py --mode full`、`scripts/verify_release.py`、更新 `spec/施工清单.csv` 与 `接着干.md`，提交推送 Checkpoint 3；
5. 执行第 8 步 `提07` / `提08` 整体布局与皮肤升级（遵循 `hallmark` Floor 底线，保持全功能与全部 E2E 全绿），再次双构建 + 真浏览器看图验收，提交推送 Checkpoint 4；
6. 输出诚实完整的最终闭环汇总与第 9 步真机/外部联调交接清单。
