# R3-B 清除 E2E 假 Pass 与真全栈浏览器实测施工清单（NARRALUME · 叙光）

> 分支：`build/reinforced` ｜ 基准提交：`ee48816` ｜ 文件边界：仅限 `tests/e2e/wave2_ui_gate.spec.ts`、`tests/e2e/commercial_ui_gate.spec.ts`、`R3B_真全栈E2E去假Pass施工清单.md` 及真点击暴露的前端精确修复（`apps/web/`）；严禁触碰 `services/`、`scripts/`、`spec/`、`vendor/`、`.claude/`；不执行 `git commit`/`push`。

---

## 一、自检错误/自研盘点

### 1. `tests/e2e/wave2_ui_gate.spec.ts` 7 处假 Pass / 弱断言
1. **`test_a21_20_1000_assets_virtual_scroll_and_proxy_playback`**：使用 `page.route('**/api/v1/library?**')` 截胡伪造 1000 条内存 JSON；滚动目标错用 `window.scrollTo`（实际滚动容器为 `<main>`）；从未验证真实代理视频的悬浮播放与零报错。
2. **`test_a29_07_timeline_proxy_scrub_p95_seek_under_200ms`**：仍断言已拆除的 `editor-asset-tray`，并用 `document.createElement('video')` 假冒剪辑器时间线拖动，未实测 OpenReel 原生 `.workspace-mode`、`[data-editor-export-control]`、`.workspace-assets`（`AssetsPanel`）与 `[data-timeline-ruler]` 真实点击/拖动响应耗时及播放头时间码更新。
3. **`test_a25_11_export_modal_shows_versioned_names_without_overwrite`**：只检查弹窗预览字样就按 `Escape` 关闭，从未输入自定义命名模板并真实连续导出两次校验不覆盖自动递增 `_v002` 与历史交付列表持久化。
4. **`test_a02_08_ui_export_and_import_project_bundle`**：使用必中正则 `/已恢复项目|海港微光/`（导入前页面已有《海港微光》），未比对导入前后 `GET /api/v1/projects` 的真实 ID 集合增量（`afterIds.length === beforeIds.length + 1`）。
5. **`test_a01_12_resizable_collapsible_and_reset_layout`**：点击收起与重置后仅断言 `main` 可见，未实测左/右侧栏在折叠前、折叠后、重置后的真实 `boundingBox().width` 像素变化与恢复容差。
6. **`test_a21_18_a29_10_x07_07_axe_contrast_keyboard_and_zoom125`**：125% 缩放下只按 1 次 `Tab` 且只断言 `activeElement.tagName.length > 0`，未验证连续按 `Tab` >= 6 次聚焦 >= 4 个不同交互控件，也未覆盖新增的 `/settings?at=governance`（深/浅双主题 Axe 对比度与可访问性检查）。
7. **`test_settings_ops_capabilities_cluster_cache_and_floor_zero_tech_words`**：仅 `goto` 截静态图未做真实点击验收，缺少对 `/settings?at=governance`（6 子标签、脱敏自检、人工/自动评委分离台账、精度不兼容拦截与兼容通过、离线分发清单、发行前自检）、`/settings?at=cluster`（单订阅与人工交接发起认知任务并导出交接包渲染 `envelope` 正文与复制/下载按钮）、`/settings?at=ops`（GC 试运行扫描）、`/settings?at=backup`（校验日志区与挂起确认区）、项目外发授权弹窗持久化（`EgressConsentDialog`）以及 `/projects` 批量导出配置弹窗的全链路交互验证。

### 2. `tests/e2e/commercial_ui_gate.spec.ts` 4 处 `page.route` 假数据
1. **`L903`（`runs/latest` — 总导演）**：用 `page.route` 伪造 `WorkflowRunModel` 与 `chief_said`，未走真实 Temporal `ProductionWorkflow` + `chief_check` 落库流程，也未实测“总导演把关”下拉设置持久化。
2. **`L1042`（`out-of-date` — 换样子旧镜头提醒）**：用 `page.route('**/out-of-date')` 伪造旧镜头名单，未走真实配对算力机租约/交活 + 替换设定图触发真实 `production.out_of_date()` 计算。
3. **`L1112-1122`（`blind` & `blind/vote` — 盲比）**：用 3 处 `page.route` 伪造双侧成片与投票揭晓，未通过真实配对算力机完成两路 `video.generate` 任务交活并走真实 `POST /blind/vote` 揭晓与记分。
4. **`L1131`（`models/look` — 外部 HuggingFace 链接探测）**：依赖外网第三方站点 `https://huggingface.co/a/b`，需补充真实后端对未知链接的实测校验，离线外网边界仅保留最小且显式标注的第三方 URL 边界用例，本机 `.safetensors` 导入、启用与生成全程零 `page.route`。

### 3. 静态与全链路真浏览器实测暴露的 `apps/web/` 精确缺陷（11 处，已全部精准修复）
1. **`ExportModal.tsx`**：`export-naming-template` 输入框与 `export-naming-preview` 仅在选中成片/多语言字幕时渲染，勾选 `字幕 SRT`/`VTT`/`工程包` 并取消成片预设时模板输入框消失，无法通过界面给 SRT 导出传入 `naming_template`。
2. **`GovernanceAuditPanel.tsx` & `governanceTypes.ts`**：后端 `/api/v1/agent/logs/audit` 返回 `checked_events`，前端误读 `scanned_count` 导致扫描条数恒为 `0`。
3. **`GovernanceExtraTabs.tsx` & `governanceTypes.ts`**：后端 `/api/v1/models/offline-bundle/plan` 返回 `total_models`、`items`、`verified_hash_count`、`verification_steps`，前端误读 `files`/`workers`/`steps` 导致展示空清单；同时 `validate-quant` 不兼容原因透出 `comfyui`/`NVFP4`/`GGUF` 原始英文词，且 `activeLoader` 未把测试加载器 `incompatible_loader_test` 纳入可选列表导致下拉切换被静默覆写回首个加载器。
4. **`ClusterProvidersPanel.tsx`**：`handoff` 导出 `envelope.instructions` 含 `JSON` 原词，界面 `<pre>` 直接渲染会在全页检查时触发 `TECH_WORDS`；复制与下载需保留完整原包，界面展示层应替换为通俗词“结构化数据”。
5. **`Backup.tsx`**：`backup-waiting-verify` 区块仅在 `waitingJobs.length > 0` 时渲染，常态下页面看不到恢复后挂起核实区状态，应常态渲染并在无挂起任务时展示清晰空状态；同时恢复确认区的“算了”按钮错误绑定了 `common.cancel`（翻译为“取消”），应改绑 `backup.cancelRestore` 保留原定“算了”文案。
6. **`SettingsComputePage.tsx`**：能力状态页直接渲染后端 `cap.ready_reason`，当在线算力机未认证 `lora.train` 时会透出 `lora.train` 触发 `TECH_WORDS`，需做通俗词映射。
7. **`AppShell.tsx`、`AssistedPage.tsx`、`StudioPage.tsx`**：Radix `Tabs.Trigger` 缺少匹配的 `Tabs.Content`，在真浏览器 Axe 无障碍审计中触发 critical 级 `aria-valid-attr-value` 违例，需补齐语义匹配的 `Tabs.Content` 节点。
8. **`ShotWords.tsx`**：R2-B 迁移 TipTap `@` 节点后，`write(text)` 丢掉了纯文本输入角色/场景设定名自动带入参考图的能力（输入“，小雨走进”不再自动把“小雨”加入 `references`），需用无正则 `includes` + `seenSheetNames` 集合恢复自动带入并尊重手动点叉移除。
9. **`MentionBox.tsx`**：`MentionField`（`plainText: true`）在 `@` 点名插入结构化 `mention` 节点后附带了多余的英文空格 `{ type: 'text', text: ' ' }`，导致中文镜头描述末尾多出尾随空格，需仅在非 `plainText` 对话模式附加空格。
10. **`useStudioStore.ts`**：`watchRun` 触发的后台 `refresh(projectId)` 与 `bootstrap()` 回写 `projects` 时未校验 `updated_at`，当用户刚刚提交 `POST /commands` 推进版本后，更早发出的只读 `GET` 回包会覆盖回旧 `current_revision`，导致下一次点击（如 `fine_as_is`）误发旧版本号触发 `409 revision_conflict`；已新增 `isStale()` 保护，禁止旧只读快照回滚新版本。
11. **`commercial_ui_gate.spec.ts` L543-548**：R2-B 已把 `ModelShelf.tsx` / `SettingsComputePage.tsx` 的原生 `window.confirm` 升级为 Radix `<ConfirmDialog>`，对应 E2E 已改为真实点击 `[data-testid="confirm-ok"]`。

---

## 二、修复/替换清单

| 批次 | 目标文件 | 改动内容 |
| :--- | :--- | :--- |
| 批次 1 | `apps/web/src/components/ExportModal.tsx`、`apps/web/src/lib/governanceTypes.ts`、`apps/web/src/components/settings/GovernanceAuditPanel.tsx`、`apps/web/src/components/settings/GovernanceExtraTabs.tsx`、`apps/web/src/components/settings/ClusterProvidersPanel.tsx`、`apps/web/src/components/Backup.tsx`、`apps/web/src/pages/SettingsComputePage.tsx` | 精准修复上述 6 处前端接线/字段错配与 `TECH_WORDS` 展示问题；执行 `npx tsc --noEmit` 与 `npx vite build --emptyOutDir false` 并核验 `apps/web/dist/editor/index.html` 完整无损 |
| 批次 2 | `tests/e2e/wave2_ui_gate.spec.ts` | 彻底清剿全部 7 处假 Pass（0 `page.route`、0 假 `<video>`、0 必中正则、0 空 `goto`）：批量写入 >= 120 条真实去重素材 + 真实代理视频验证虚拟滚动与悬浮播放；进入 OpenReel `iframe` 实测原生面板/控件渲染及时间线标尺真实点击拖动 P95 耗时；真实填写模板连导两次 SRT 校验 `_v002` 与交付历史；精确比对项目包导入前后 ID 集合增量；实测左右栏折叠前/后/重置像素宽度；125% 缩放 Tab >= 6 次覆盖 >= 4 控件 + 深浅双主题 Axe 覆盖审计页；全链路真实点击验收治理审计 6 子页、单订阅与交接包、GC 试运行、备份校验与挂起区、外发授权持久化、批量导出弹窗与全页零 `TECH_WORDS` |
| 批次 3 | `tests/e2e/commercial_ui_gate.spec.ts` | 彻底移除 `runs/latest`、`out-of-date`、`blind` & `blind/vote` 全部站内业务 `page.route`，改用真实配对算力机租约/交活与真实 Temporal `ProductionWorkflow` 驱动 `chief_check`、真实设定图变更触发 `out-of-date`、真实双模型交活驱动 `blind` & `blind/vote`；`models/look` 先走真实后端非法链接拦截校验，仅对离线外网第三方 HuggingFace URL 保留最小显式标注边界并全程真测本地 `.safetensors` 导入链路 |
| 批次 4 | 全栈真跑 + 视觉核验 | 载入 `G:\FilmForge\toolcache\env.sh` 9 项环境 + `NARRALUME_DISABLE_MDNS=1` + `NARRALUME_TEST_NO_EXIT=1`，真实跑完 `wave2_ui_gate.spec.ts` 与 `commercial_ui_gate.spec.ts`，并用 `read_file` 亲眼核验全部关键实测截图 |

---

## 三、成熟开源替换调研

| 测试能力 | 候选方案对比 | 选定方案与依据 |
| :--- | :--- | :--- |
| **端到端真浏览器自动化** | ① `@playwright/test@1.66.1`（Microsoft 开源 70k+★，仓库已锁版，原生支持 Chrome H.264、iframe `frameLocator`、真实指针事件与网络响应观测）；② Cypress（对跨 iframe 剪辑器与真实 H.264/WebCodecs 支持较弱） | **复用已锁版 `@playwright/test@1.66.1` + 真 Chrome 通道** |
| **无障碍与对比度门禁** | ① `@axe-core/playwright@4.14.1`（Deque 开源行业标准，仓库已锁版，直接支持 WCAG 2A/2AA 规则集）；② 手写对比度脚本（禁止自研） | **复用已锁版 `@axe-core/playwright@4.14.1`** |
| **真后端算力任务交活驱动（替代 `page.route` 假数据）** | ① 走主控真实配对/注册/资格认证/租约/交活 HTTP 接口 + 真实 Temporal `temporalio` Python SDK 承接 `execute_job`（零侵入生产代码、全链路落 Postgres）；② `page.route` 截胡（违反零假 Pass 铁律，彻底废弃） | **真实配对算力机协议 + 真实 Temporal Activity 承接** |

---

## 四、定稿施工清单

- [x] **步骤 1**：精准修复 `apps/web/` 10 处前端接线/字段错配/无障碍/竞态与 `TECH_WORDS` 展示问题，执行 `npx tsc --noEmit`（0 错）+ `npx vite build --emptyOutDir false`（9.12s 成功）并核验 `apps/web/dist/editor/index.html`（905 B）完好
- [x] **步骤 2**：重写并加固 `tests/e2e/wave2_ui_gate.spec.ts`，清剿全部 7 处假 Pass（0 `page.route`、0 假 `<video>`、0 必中正则、0 空 `goto`）并补齐全部 R2 真点击与全页零 `TECH_WORDS` 断言
- [x] **步骤 3**：清理 `tests/e2e/commercial_ui_gate.spec.ts` 站内 `page.route` 假数据（`runs/latest`、`out-of-date`、`blind` & `blind/vote` 全部改为真造数走真后端，`models/look` 先走真后端非法链接拦截校验、仅保留 1 处离线外网 `huggingface.co` 显式标注最小边界并立即 `unroute`）
- [x] **步骤 4**：配置完整 `env.sh` 9 项 + `NARRALUME_DISABLE_MDNS=1` + `NARRALUME_TEST_NO_EXIT=1`，全量实跑完成：**`wave2_ui_gate.spec.ts` 13/13 通过（0 fail，1.3m，OpenReel 拖动实测 `p50=22ms / p95=43ms / 14 distinct timecodes`）**，**`commercial_ui_gate.spec.ts` 49/49 通过（0 fail，4.5m）**，合计 **62/62 全部真全栈通过**
- [x] **步骤 5**：用 `read_file` 亲眼核验 OpenReel 剪辑页、审计与基准页、算力与集群交接包页、虚拟滚动素材页、导出弹窗页、盲比页、总导演页、换样子旧镜头页、浅色首页等关键实测截图，确认零白屏、零错位、零技术黑话、深浅双主题背景精确，未执行 `git commit`/`push` 并向主控回报
