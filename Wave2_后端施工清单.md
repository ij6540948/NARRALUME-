# NARRALUME 叙光｜Wave 2 后端与配置施工清单（W2-A）

> 编制日期：2026-12-25｜仓库：`G:\FilmForge\NARRALUME-`｜分支：`build/reinforced`  
> 归属范围：`A02-08`、`A21-08`、`A21-12`、`A21-22`、`A25-11`（配置与 options 对齐）、`A29-07`、`提12`。  
> 严守文件边界：仅改动指定 8 个后端/配置/测试文件，不触碰 `apps/`、`vendor/`、`spec/`、`services/worker/`、`production.py`。

---

## 一、自检错误/自研盘点

对照仓库 `config/`、`services/controller/` 实查代码，归属本波次后端与配置侧的主要缺口如下：

1. **单项目离线导入导出缺失（`A02-08`）**：`adapters/timeline_exchange.py` 仅有时间线打包半成品（`timeline.otio` + `subtitles.srt` + 已用媒体），缺项目元数据、分镜、镜头版本（`takes`）、角色设定、完整 `RevisionModel` 历史链、导演目录文件、逐文件 SHA-256 校验清单与 Zip-Slip 防护，也完全没有离线导入接口。
2. **可选随机种子透传缺失（`A21-08`）**：`routers/desk.py` 的 `MakeReq` 写死随机 `seed`（无法由高级用户指定）；`routers/core_v1.py` 的 `TakeCreateReq` 缺少显式校验的顶层可选 `seed` 字段。
3. **全局搜索覆盖不全（`A21-12`）**：`routers/desk.py` 的 `GET /api/v1/search` 仅按 `AssetModel.original_name` 模糊匹配，未检索 `AssetModel.source.tags`；且未动态聚合 `config/tools.json`、`config/quick.json`、`config/touchup.json` 中的工具项。
4. **创作模板与最近设置缺失（`A21-22`）**：尚无外置 `config/templates.json`（广告、短剧、音乐视频三套模板，且不绑定模型）；`POST /api/v1/projects` 建项后未持久化 `defaults.recent_setup`；`GET /api/v1/platform/options` 未下发 `templates`、`recent_setup`、`default_shortcuts`、`delivery`、`setting_hints`。
5. **交付命名配置与平常话说明缺口（`A25-11`、`提12`）**：Wave 1 已在 `production.py` 与 `core_v1.py` 实现防覆盖版本命名与交付历史，但 `config/render.json` 尚缺外置 `delivery` 命名配置段；`config/platform.json` 与 `config/render.json` 各选项缺少外置平常话 `why` 与 `recommended` 说明。
6. **代理预览元数据缺少便捷地址（`A29-07`）**：`core_v1.py` 的 `asset_row`（资产序列化）已返回 `proxy_ids`，但未同步返回 `proxy_url`（同时确保原片 ID 与原片 `/content` 路径及母版导出不变）。

---

## 二、修复/替换清单

| 编号 | 改动目标文件 | 处置方案 |
|---|---|---|
| **A21-22 / 提12** | `[新增] config/templates.json` | 新增 `ad`、`short_drama`、`music_video` 3 套标准创作模板，对齐 `config/director.json` 合法 `production_type`（`cinematic` / `drama`），严禁出现 `model` 字段或模型名。 |
| **A21-22 / 提12 / A01-10** | `[修改] config/platform.json` | 保留全部 Wave 1 字段；新增 `default_shortcuts`、`aspect_hints`、`setting_hints`，并为 `shot_sizes` 与 `fps_options` 补齐 `why` 与 `recommended`。 |
| **A25-11 / 提12** | `[修改] config/render.json` | 保留全部 Wave 1 字段（含 `edited_encoder`、`subtitle_wrap_scale`）；新增 `delivery` 配置段，为 `presets` 与 `loudness_targets` 补齐 `why` 与 `recommended`。 |
| **A02-08** | `[新增] services/controller/adapters/project_bundle.py` | 严格控制在 260 有效行以内（门禁上限 300 行），无 `lru_cache`、无自研压缩/加密，基于 Python `zipfile`/`hashlib` + `pydantic` + `timeline_exchange.build_otio_timeline` + `AssetVault` + `probe_media` + SQLAlchemy 事务实现离线打包、Zip-Slip/SHA-256 校验与事务导入。 |
| **A02-08 / A21-08 / A21-12** | `[修改] services/controller/src/narralume_controller/routers/desk.py` | 暴露 `POST /projects/{id}/bundle`、`GET /projects/{id}/bundle/{bundle_id}`、`POST /projects/import`；`MakeReq` 支持可选 `seed`；`/search` 支持素材 `tags` 匹配与动态配置 `tools` 检索。 |
| **A21-08 / A21-22 / A25-11 / A29-07 / 提12** | `[修改] services/controller/src/narralume_controller/routers/core_v1.py` | `/platform/options` 下发模板、最近设置、默认快捷键、交付命名与平常话提示；`create_project` 持久化 `defaults.recent_setup`；`create_shot_take` 透传可选 `seed`；`asset_row`（及 `_serialize_asset` 别名）补 `proxy_url`。 |
| **验证闭环** | `[新增] services/controller/tests/test_project_bundle.py` | 覆盖 `A02-08` 正负向往返/篡改/Zip-Slip、`A21-08` seed、`A21-12` tags+tools 搜索、`A21-22` 无模型绑定模板+最近设置、`A29-07` 代理字段与原片保护；严格遵守 `ast-grep` 规则从 `config/tests.json` 取值。 |

---

## 三、成熟开源替换调研

本波次后端与配置项全部复用仓库已锁定的高星开源依赖与 Python 标准库，零新增第三方未锁依赖、零自研算法：

| 场景 | 选定成熟方案（已锁版本） | 淘汰候选与原因 |
|---|---|---|
| 离线项目包打包与完整性校验（`A02-08`） | Python 3.12 stdlib `zipfile` + `hashlib` + `pydantic>=2.11.0` + `opentimelineio>=0.17.0` + `sqlalchemy>=2.0.40` + `av>=14.3.0` (`probe_media`) | `rocrate`（面向学术 JSON-LD 数据集，不匹配影视分镜/revision 模型）；`frictionless`（面向表格数据校验，非二进制媒体工程包）。 |
| 文件上传与下载路由（`A02-08`） | `fastapi>=0.135.0` (`UploadFile`, `FileResponse`) + `python-multipart>=0.0.20` | 拒绝自写 HTTP/multipart 解析器。 |
| 模板与选项配置驱动（`A21-22`、`提12`） | 外置 JSON 配置（`config/templates.json`、`platform.json`、`render.json`）对接 `OpenMontage` / `shuohao-skills` 已有 `production_types` | 严禁在代码中硬编码模型名、画幅或提示词。 |

---

## 四、定稿施工清单

1. **配置落地**：创建 `config/templates.json`；更新 `config/platform.json` 与 `config/render.json`（保留全部既有键与 Wave 1 字段）。
2. **离线包适配器**：新增 `services/controller/adapters/project_bundle.py`（≤ 260 有效行），导出 `.narralume.zip`（含 `manifest.json`、`project.json`、`revisions.json`、`timeline.otio`、`timeline.json`、`media/<sha256>_<safe_name>`），导入时严格拦截 Zip-Slip 与 SHA-256 篡改并在单个 SQLAlchemy 事务内重映射全新 ID 与去重写入 `AssetVault`。
3. **路由升级**：修改 `desk.py` 与 `core_v1.py` 补齐离线包路由、可选 `seed`、搜索 `tags` 与动态 `tools`、`platform/options` 扩展字段、`recent_setup` 持久化与 `proxy_url`。
4. **测试与门禁实测**：新增 `services/controller/tests/test_project_bundle.py`，执行 `anti_reinvent_gate.py --mode full`、`ruff check --select F,E9`、`ast-grep` 与 `pytest`（覆盖 `test_project_bundle.py` 与 `test_editing_post.py`），全部实测通过后汇报主控。
