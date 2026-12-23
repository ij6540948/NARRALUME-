import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from "react";
import { createRoot } from "react-dom/client";
import {
  Aperture,
  House,
  FolderOpen,
  Images,
  Settings2,
  Plus,
  ArrowUpRight,
  ChevronRight,
  ChevronLeft,
  ChevronDown,
  Sparkles,
  Film,
  Clapperboard,
  LayoutGrid,
  Search,
  Upload,
  Play,
  Pause,
  SkipBack,
  Volume2,
  VolumeX,
  Music,
  Type,
  SlidersHorizontal,
  Check,
  Download,
  X,
  Video,
  History,
  Layers,
  MoreHorizontal,
  Monitor,
  Smartphone,
  Square,
  PanelRightClose,
  GripVertical,
  Copy,
  Trash2,
  ArrowLeft,
  ArrowRight,
  HelpCircle,
  RefreshCw,
  CloudOff,
  Server,
  Image as ImageIcon,
  AudioLines,
  Command,
  CheckCircle2,
  AlertTriangle,
  Scissors,
  MousePointer2,
  Send,
  Undo2,
  Settings,
  Eye,
  MoveUp,
  MoveDown,
  FileVideo,
  Maximize,
  Expand,
  FolderPlus,
  WandSparkles,
} from "lucide-react";
import {
  uid,
  newShot,
  createProject,
  moveShot,
  totalSeconds,
  secondsLabel,
  shotAt,
  patchProject,
  ratios,
  styles,
  demoAssets,
  validateProject,
  assetKind,
  resolveDims,
  clamp,
} from "./model";
import {
  readWorkspace,
  writeWorkspace,
  writeBlob,
  readBlob,
  removeBlob,
  backupProject,
  restoreBackup, flushWrites, serverExport, getJob, cancelJob, listJobs,
} from "./storage";
import { ControllerClient, validateEndpoint } from "./api";
import {
  demoSheet,
  prepareMedia,
  paintFrame,
  renderMovie,
  syncVideos,
} from "./render";
import "./styles.css";

const NAV = [
  ["home", "创作首页", House],
  ["projects", "我的作品", FolderOpen],
  ["assets", "素材库", Images],
  ["jobs", "任务中心", Layers],
];
const ASPECT_ICON = {
  "16:9": Monitor,
  "9:16": Smartphone,
  "1:1": Square,
  "2.39:1": Film,
};
const motionLabels = {
  "slow-in": "缓慢推进",
  "slow-out": "缓慢拉远",
  "pan-right": "向右移动",
  "pan-left": "向左移动",
  none: "固定画面",
};
const initial = {
  projects: [],
  assets: [],
  settings: { endpoint: window.location.origin, quality: "720", fps: "24" },
};
const getErr = (e) => (e instanceof Error ? e.message : String(e));
const printable = (p) =>
  p.title.length > 35 ? p.title.slice(0, 34) + "…" : p.title;
function IconButton({ title, icon: Icon, onClick, disabled, ...rest }) {
  return (
    <button
      type="button"
      className="icon-btn"
      aria-label={title}
      title={title}
      onClick={onClick}
      disabled={disabled}
      {...rest}
    >
      <Icon size={18} />
    </button>
  );
}
function Thumb({ asset, urls, className = "", children }) {
  if (asset?.builtIn)
    return (
      <div
        className={"thumb built " + className}
        style={{
          backgroundImage: "url(" + demoSheet + ")",
          backgroundPosition:
            (asset.quadrant % 2 ? "100%" : "0%") +
            " " +
            (asset.quadrant >= 2 ? "100%" : "0%"),
        }}
      >
        {children}
      </div>
    );
  if (asset?.kind === "image" && urls[asset.id])
    return (
      <div className={"thumb " + className}>
        <img src={urls[asset.id]} alt={asset.name} />
        {children}
      </div>
    );
  if (asset?.kind === "video" && urls[asset.id])
    return (
      <div className={"thumb " + className}>
        <video src={urls[asset.id]} preload="metadata" muted playsInline />
        {children}
      </div>
    );
  return (
    <div className={"thumb empty " + className}>
      {asset?.kind === "audio" ? <Music size={28} /> : <ImageIcon size={28} />}{" "}
      {children}
    </div>
  );
}
function Dialog({ title, description, children, onClose, wide = false }) {
  const box = useRef(null),
    close = useRef(null);
  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus();
    const handler = (e) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && box.current) {
        const els = [
          ...box.current.querySelectorAll(
            "button:not([disabled]),input:not([disabled]),select,textarea,a[href]",
          ),
        ];
        if (!els.length) return;
        if (e.shiftKey && document.activeElement === els[0]) {
          e.preventDefault();
          els.at(-1).focus();
        } else if (!e.shiftKey && document.activeElement === els.at(-1)) {
          e.preventDefault();
          els[0].focus();
        }
      }
    };
    document.addEventListener("keydown", handler);
    return () => {
      document.removeEventListener("keydown", handler);
      previous?.focus();
    };
  }, []);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={box}
        className={"dialog " + (wide ? "wide" : "")}
      >
        <div className="dialog-head">
          <div>
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          <button
            ref={close}
            className="icon-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            <X size={20} />
          </button>
        </div>
        {children}
      </section>
    </div>
  );
}
function AspectSelect({ value, onChange }) {
  const I = ASPECT_ICON[value] || Monitor;
  return (
    <label className="select-shell">
      <I size={16} />
      <select
        aria-label="视频画幅"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {Object.keys(ratios).map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      <ChevronDown size={13} />
    </label>
  );
}
function Header({ page, project, connection, go, saveStatus }) {
  return (
    <header className="topbar">
      <div className="crumb">
        <span>工作室</span>
        <ChevronRight size={15} />
        <span className="crumb-current">
          {project
            ? printable(project)
            : {
                home: "创作首页",
                projects: "我的作品",
                assets: "素材库",
                jobs: "任务中心",
                settings: "本地设置",
              }[page]}
        </span>
      </div>
      <div className="header-right">
        {saveStatus==="error"&&<button className="secondary-btn" onClick={()=>{const d=localStorage.getItem("filmforge-conflict-draft");if(!d){alert("请打开作品并使用备份工程。");return}const u=URL.createObjectURL(new Blob([d],{type:"application/json"}));const a=document.createElement("a");a.href=u;a.download="未保存工作区草稿.json";a.click();setTimeout(()=>URL.revokeObjectURL(u),2000)}}>下载冲突草稿</button>}
        {project && (
          <span className="save-state">
            {saveStatus === "saved" ? (
              <Check size={15} />
            ) : (
              <RefreshCw size={15} />
            )}{" "}
            {saveStatus === "saved"
              ? "已自动保存"
              : saveStatus === "error"
                ? "保存失败，请备份"
                : "保存中"}
          </span>
        )}
        <button
          className={"engine-status " + (connection.ok ? "connected" : "")}
          onClick={() => go("settings")}
        >
          <span className="status-dot" />
          {connection.ok ? "控制服务已连接" : "控制服务未连接"}
          <ChevronRight size={14} />
        </button>
      </div>
    </header>
  );
}
function Sidebar({ page, go, projects, openProject, newProject }) {
  return (
    <aside className="sidebar">
      <button className="brand" onClick={() => go("home")}>
        <span className="brand-symbol">
          <Aperture size={29} strokeWidth={1.65} />
        </span>
        <span>
          <strong>FilmForge</strong>
          <small>影视工作室</small>
        </span>
      </button>
      <button className="new-work" onClick={newProject}>
        <Plus size={19} /> 新建作品
      </button>
      <nav className="main-nav">
        {NAV.map(([id, title, Icon]) => (
          <button
            key={id}
            className={"nav-item " + (page === id ? "active" : "")}
            onClick={() => go(id)}
          >
            <Icon size={19} strokeWidth={1.75} />
            <span>{title}</span>
          </button>
        ))}
      </nav>
      <div className="side-heading">
        <span>近期作品</span>
        <IconButton
          title="查看所有作品"
          icon={ChevronRight}
          onClick={() => go("projects")}
        />
      </div>
      <div className="side-projects">
        {projects.length ? (
          projects.slice(0, 5).map((p) => (
            <button
              className={
                "side-project " + (page === "studio" ? "studio-link" : "")
              }
              key={p.id}
              onClick={() => openProject(p.id)}
            >
              <Film size={16} />
              <span>{p.title}</span>
            </button>
          ))
        ) : (
          <span className="muted small side-empty">
            开始创作后，作品将在此显示。
          </span>
        )}
      </div>
      <div className="side-bottom">
        <button
          className={"nav-item " + (page === "settings" ? "active" : "")}
          onClick={() => go("settings")}
        >
          <Settings2 size={19} />
          <span>本地设置</span>
        </button>
        <div className="local-foot">
          <span className="local-mark">
            <Server size={16} />
          </span>
          <div>
            <strong>本地工作区</strong>
            <small>素材保存在此设备</small>
          </div>
        </div>
      </div>
    </aside>
  );
}
function StartForm({ onCreate, onSample, compact = false, initialIdea = "" }) {
  const [idea, setIdea] = useState(initialIdea),
    [ratio, setRatio] = useState("16:9"),
    [duration, setDuration] = useState("16"),
    [style, setStyle] = useState("电影质感");
  return (
    <div className={"start-form " + (compact ? "compact" : "")}>
      <label className="sr-only" htmlFor="idea-input">
        你想做什么样的视频
      </label>
      <textarea
        id="idea-input"
        value={idea}
        onChange={(e) => setIdea(e.target.value)}
        placeholder="例如：拍一段海边旅行短片，电影质感，日落光线，带温暖的旁白…"
        rows={3}
      />
      <div className="composer-footer">
        <div className="composer-options">
          <AspectSelect value={ratio} onChange={setRatio} />
          <label className="select-shell">
            <Film size={16} />
            <select
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
              aria-label="目标时长"
            >
              <option value="16">16 秒</option>
              <option value="30">30 秒</option>
              <option value="60">60 秒</option>
            </select>
            <ChevronDown size={13} />
          </label>
          <label className="select-shell style-choice">
            <Sparkles size={16} />
            <select
              value={style}
              onChange={(e) => setStyle(e.target.value)}
              aria-label="视觉风格"
            >
              {styles.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <ChevronDown size={13} />
          </label>
        </div>
        <button
          className="primary-btn"
          onClick={() =>
            onCreate({
              idea: idea.trim(),
              ratio,
              duration: Number(duration),
              style,
            })
          }
        >
          <span>开始创作</span>
          <ArrowRight size={18} />
        </button>
      </div>
    </div>
  );
}
const TEMPLATE_CARDS = [
  {
    title: "电影旅行短片",
    description: "从海岸线到人物情绪",
    quadrant: 0,
    idea: "创作一段以旅行为主题的电影短片，从辽阔环境到人物行动，最后以风景收束。",
    style: "电影质感",
  },
  {
    title: "人物故事",
    description: "用画面呈现人物情感",
    quadrant: 2,
    idea: "创作一段人物故事，包含环境、人物行动、情绪特写和结尾。",
    style: "自然纪实",
  },
  {
    title: "品牌展示",
    description: "用精致镜头讲述产品",
    quadrant: 3,
    idea: "创作一段品牌展示短片，建立氛围、展示产品细节、传达品牌信息并以标题结尾。",
    style: "产品广告",
  },
];
function HomePage({
  projects,
  urls,
  assets,
  onCreate,
  onSample,
  openProject,
  go,
}) {
  return (
    <div className="home-page content">
      <div className="home-intro">
        <div>
          <h1>今天，想创作什么？</h1>
          <p>从一个想法出发，把故事变成画面。</p>
        </div>
        <button className="ghost-btn guide-link" onClick={onSample}>
          <Play size={16} fill="currentColor" /> 体验示例工程
        </button>
      </div>
      <section className="hero-card">
        <div
          className="hero-image"
          style={{ backgroundImage: "url(" + demoSheet + ")" }}
        />
        <div className="hero-scrim" />
        <div className="hero-content">
          <div className="hero-copy">
            <span className="hero-kicker">
              <Sparkles size={16} /> 你的创作，从这里开始
            </span>
            <h2>
              让灵感
              <br />
              成为影像<span>.</span>
            </h2>
            <p>
              无需懂模型或节点。先描述你的故事，再挑选画面、剪辑并导出作品。
            </p>
          </div>
          <StartForm onCreate={onCreate} />
        </div>
      </section>
      <section className="section-block">
        <div className="section-title">
          <div>
            <h2>从灵感模板开始</h2>
            <p>挑一个适合的创作方向，也可以随意修改。</p>
          </div>
        </div>
        <div className="template-grid">
          {TEMPLATE_CARDS.map((t, i) => (
            <button
              className="inspire-card"
              key={t.title}
              onClick={() =>
                onCreate({
                  idea: t.idea,
                  style: t.style,
                  ratio: "16:9",
                  duration: 16,
                  title: t.title,
                })
              }
            >
              <Thumb asset={demoAssets[t.quadrant]} urls={urls} />
              <div className="inspire-info">
                <div>
                  <h3>{t.title}</h3>
                  <span>{t.description}</span>
                </div>
                <span className="circle-action">
                  <ArrowUpRight size={18} />
                </span>
              </div>
            </button>
          ))}
        </div>
      </section>
      <section className="section-block recent-block">
        <div className="section-title">
          <div>
            <h2>近期作品</h2>
            <p>继续上一次的创作。</p>
          </div>
          {projects.length > 0 && (
            <button className="ghost-btn" onClick={() => go("projects")}>
              查看全部 <ChevronRight size={16} />
            </button>
          )}
        </div>
        {projects.length ? (
          <div className="project-grid">
            {projects.slice(0, 4).map((p) => (
              <ProjectCard
                key={p.id}
                p={p}
                assets={assets}
                urls={urls}
                onOpen={() => openProject(p.id)}
              />
            ))}
          </div>
        ) : (
          <button className="empty-project" onClick={onSample}>
            <Thumb asset={demoAssets[1]} urls={urls} />
            <div>
              <h3>海岸尽头的光</h3>
              <p>示例工程 · 4 个镜头 · 可直接编辑并导出</p>
            </div>
            <ChevronRight size={22} />
          </button>
        )}
      </section>
    </div>
  );
}
function ProjectCard({ p, assets, urls, onOpen, children }) {
  const a = assets.find((a) => a.id === p.shots[0]?.assetId);
  return (
    <div className="project-card">
      <button onClick={onOpen} className="project-open">
        <Thumb asset={a} urls={urls}>
          <span className="thumb-tag">{p.ratio}</span>
        </Thumb>
        <div className="project-info">
          <h3>{p.title}</h3>
          <span>
            {p.shots.length} 个镜头 · {secondsLabel(totalSeconds(p))}
          </span>
        </div>
      </button>
      {children}
    </div>
  );
}
function ProjectsPage({
  projects,
  assets,
  urls,
  openProject,
  newProject,
  duplicate,
  deleteProject,
  importProject,
}) {
  const [query, setQuery] = useState("");
  return (
    <div className="content page-pad">
      <div className="page-heading">
        <div>
          <h1>我的作品</h1>
          <p>每个作品都是可继续编辑的独立工程。</p>
        </div>
        <div className="action-row">
          <button className="secondary-btn" onClick={importProject}>
            <Upload size={17} /> 导入工程
          </button>
          <button className="primary-btn" onClick={newProject}>
            <Plus size={18} /> 新建作品
          </button>
        </div>
      </div>
      <div className="search-row">
        <label className="search-input">
          <Search size={19} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索作品"
          />
        </label>
        <span className="muted">
          {projects.filter((p) => p.title.includes(query)).length} 个作品
        </span>
      </div>
      <div className="project-grid">
        {projects
          .filter((p) => p.title.toLowerCase().includes(query.toLowerCase()))
          .map((p) => (
            <ProjectCard
              key={p.id}
              p={p}
              assets={assets}
              urls={urls}
              onOpen={() => openProject(p.id)}
            >
              <div className="project-card-actions">
                <IconButton
                  title="复制作品"
                  icon={Copy}
                  onClick={() => duplicate(p.id)}
                />
                <IconButton
                  title="删除作品"
                  icon={Trash2}
                  onClick={() => deleteProject(p.id)}
                />
              </div>
            </ProjectCard>
          ))}
        <button className="add-card" onClick={newProject}>
          <div className="add-circle">
            <Plus size={24} />
          </div>
          <strong>创建新作品</strong>
          <span>从一个想法开始</span>
        </button>
      </div>
    </div>
  );
}
function AssetsPage({ assets, urls, onUpload, onDelete, onUse }) {
  const [filter, setFilter] = useState("all"),
    [query, setQuery] = useState("");
  const filtered = assets.filter(
    (a) =>
      (filter === "all" || a.kind === filter) &&
      a.name.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <div className="content page-pad">
      <div className="page-heading">
        <div>
          <h1>素材库</h1>
          <p>集中管理本地图片、视频和音频，跨作品重复使用。</p>
        </div>
        <button className="primary-btn" onClick={onUpload}>
          <Upload size={18} /> 导入素材
        </button>
      </div>
      <div className="asset-toolbar">
        <div className="tabs">
          {[
            ["all", "全部"],
            ["image", "图片"],
            ["video", "视频"],
            ["audio", "音频"],
          ].map(([v, t]) => (
            <button
              className={filter === v ? "active" : ""}
              key={v}
              onClick={() => setFilter(v)}
            >
              {t}
            </button>
          ))}
        </div>
        <label className="search-input">
          <Search size={18} />
          <input
            placeholder="搜索素材"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className="asset-grid">
        {filtered.map((a) => (
          <div className="asset-card" key={a.id}>
            <Thumb asset={a} urls={urls}>
              <span className="thumb-tag">
                {a.builtIn
                  ? "示例"
                  : { image: "图片", video: "视频", audio: "音频" }[a.kind]}
              </span>
            </Thumb>
            <div className="asset-info">
              <div>
                <strong>{a.name}</strong>
                <span>{a.builtIn ? "内置示例素材" : "本地素材"}</span>
              </div>
              <button
                className="icon-btn"
                onClick={() => onUse(a)}
                title="素材详情"
                aria-label="素材详情"
              >
                <Eye size={18} />
              </button>
              {!a.builtIn && (
                <IconButton
                  icon={Trash2}
                  title="删除素材"
                  onClick={() => onDelete(a)}
                />
              )}
            </div>
          </div>
        ))}
        <button className="add-card" onClick={onUpload}>
          <div className="add-circle">
            <Upload size={24} />
          </div>
          <strong>导入你的素材</strong>
          <span>图片、视频、音频</span>
        </button>
      </div>
    </div>
  );
}
function StageNav({ stage, setStage, project }) {
  return (
    <div className="stage-nav" aria-label="制作步骤">
      {[
        ["story", "画面与分镜", LayoutGrid],
        ["edit", "剪辑与声音", Scissors],
        ["export", "预览和导出", Download],
      ].map(([id, label, I], i) => (
        <React.Fragment key={id}>
          {i > 0 && <ChevronRight className="stage-separator" size={18} />}
          <button
            className={"stage-btn " + (stage === id ? "active" : "")}
            onClick={() => setStage(id)}
          >
            <I size={19} />
            <span>{label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  );
}
function StudioHeader({
  project,
  stage,
  setStage,
  update,
  go,
  undo,
  canUndo,
  backup,
  mode,
  setMode,
  openSettings,
  connection,
}) {
  return (
    <>
      <div className="studio-heading">
        <div className="project-title-row">
          <button
            className="icon-btn back-btn"
            title="返回作品"
            aria-label="返回作品"
            onClick={() => go("projects")}
          >
            <ArrowLeft size={20} />
          </button>
          <div>
            <div className="project-overline">正在制作</div>
            <input
              className="project-title-input"
              value={project.title}
              onChange={(e) => update({ title: e.target.value })}
              aria-label="作品名称"
            />
          </div>
        </div>
        <div className="action-row">
          <IconButton
            icon={Undo2}
            title="撤销上一次修改"
            onClick={undo}
            disabled={!canUndo}
          />
          <button className="secondary-btn" onClick={backup}>
            <Download size={16} /> 备份工程
          </button>
        </div>
      </div>
      <div className="studio-subnav">
        <StageNav stage={stage} setStage={setStage} />
        <div className="mode-picker">
          <button
            className={mode === "guided" ? "active" : ""}
            onClick={() => setMode("guided")}
          >
            引导制作
          </button>
          <button
            className={mode === "manual" ? "active" : ""}
            onClick={() => setMode("manual")}
          >
            自由制作
          </button>
          <button
            className={mode === "ai" ? "active" : ""}
            onClick={() => setMode("ai")}
          >
            <Sparkles size={14} /> AI 辅助
          </button>
          <button
            className={mode === "auto" ? "active" : ""}
            onClick={() => setMode("auto")}
          >
            全自动
          </button>
        </div>
      </div>
    </>
  );
}
function ShotInspector({
  shot,
  index,
  patch,
  assets,
  urls,
  pick,
  generate,
  connection,
  remove,
  duplicate,
  moveUp,
  moveDown,
  project,
  showAdvanced = false,
}) {
  const a = assets.find((x) => x.id === shot.assetId);
  return (
    <aside className="inspector">
      <div className="inspector-top">
        <div>
          <span className="eyebrow">
            镜头 {String(index + 1).padStart(2, "0")}
          </span>
          <h3>画面设置</h3>
        </div>
        <IconButton title="复制镜头" icon={Copy} onClick={duplicate} />
      </div>
      <label className="field">
        <span>镜头名称</span>
        <input
          value={shot.title}
          onChange={(e) => patch({ title: e.target.value })}
        />
      </label>
      <label className="field">
        <span>画面描述</span>
        <textarea
          rows={4}
          value={shot.description}
          placeholder="描述想要呈现的景别、动作、人物或环境"
          onChange={(e) => patch({ description: e.target.value })}
        />
      </label>
      <div className="field">
        <span>画面素材</span>
        <button className="choose-media" onClick={pick}>
          <Thumb asset={a} urls={urls} />
          <span>{a?.name || "选择图片或视频"}</span>
          <ChevronRight size={17} />
        </button>
      </div>
      <div className="field">
        <span>
          镜头时长 <strong>{shot.duration} 秒</strong>
        </span>
        <div className="duration-control">
          <button
            onClick={() => patch({ duration: Math.max(1, shot.duration - 1) })}
            aria-label="减一秒"
          >
            −
          </button>
          <input
            type="number"
            min="1"
            max="60"
            value={shot.duration}
            onChange={(e) =>
              patch({ duration: clamp(Number(e.target.value) || 1, 1, 60) })
            }
            aria-label="镜头时长"
          />
          <button
            onClick={() => patch({ duration: Math.min(60, shot.duration + 1) })}
            aria-label="加一秒"
          >
            +
          </button>
        </div>
      </div>
      <label className="field">
        <span>画面运动</span>
        <select
          value={shot.motion}
          onChange={(e) => patch({ motion: e.target.value })}
        >
          {Object.entries(motionLabels).map(([v, t]) => (
            <option key={v} value={v}>
              {t}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>屏幕字幕（选填）</span>
        <input
          value={shot.caption}
          onChange={(e) => patch({ caption: e.target.value })}
          placeholder="例如：远方，仍有光。"
        />
      </label>
      {a?.kind === "video" && (
        <label className="field">
          <span>源视频起点（秒）</span>
          <input
            type="number"
            min="0"
            step=".1"
            value={shot.sourceStart || 0}
            onChange={(e) =>
              patch({ sourceStart: Math.max(0, Number(e.target.value) || 0) })
            }
          />
        </label>
      )}
      <details className="subtle-details" open={showAdvanced || undefined}>
        <summary>
          <SlidersHorizontal size={15} /> 高级操作
        </summary>
        <div className="action-row">
          <button
            className="secondary-btn small-btn"
            onClick={moveUp}
            disabled={index === 0}
          >
            <MoveUp size={16} /> 前移
          </button>
          <button
            className="secondary-btn small-btn"
            onClick={moveDown}
            disabled={index === project.shots.length - 1}
          >
            <MoveDown size={16} /> 后移
          </button>
          <button
            className="danger-btn small-btn"
            onClick={remove}
            disabled={project.shots.length <= 1}
          >
            <Trash2 size={15} /> 删除
          </button>
        </div>
      </details>
      <button className="secondary-btn full" onClick={()=>generate("image")}>
        <Sparkles size={17} />
        {connection.ok ? "AI 生成图片" : "连接本地 AI 生成画面"}
      </button>
      <button className="secondary-btn full" onClick={()=>generate("video")}><Video size={17}/> AI 生成视频</button>
    </aside>
  );
}
function StoryPage({
  project,
  assets,
  urls,
  selected,
  setSelected,
  update,
  pick,
  generate,
  connection,
  next,
}) {
  const shot = project.shots.find((s) => s.id === selected) || project.shots[0],
    idx = project.shots.indexOf(shot);
  const drag = useRef(null);
  function patch(data) {
    update({
      shots: project.shots.map((s) =>
        s.id === shot.id ? { ...s, ...data } : s,
      ),
    });
  }
  function add() {
    const s = newShot();
    update({ shots: [...project.shots, s] });
    setSelected(s.id);
  }
  function duplicate() {
    const s = { ...shot, id: uid(), title: shot.title + " 副本" };
    const rows = [...project.shots];
    rows.splice(idx + 1, 0, s);
    update({ shots: rows });
    setSelected(s.id);
  }
  function remove() {
    if (project.shots.length < 2) return;
    const rows = project.shots.filter((s) => s.id !== shot.id);
    update({ shots: rows });
    setSelected(rows[Math.min(idx, rows.length - 1)].id);
  }
  const missing = project.shots.filter((s) => !s.assetId).length;
  return (
    <div className="workspace-grid">
      <div className="workspace-main">
        <div className="workspace-title">
          <div>
            <h2>你的故事画面</h2>
            <p>
              {project.mode === "guided"
                ? "为每个镜头选择画面，顺序和时长可以随时改变。"
                : "按自己的方式编排镜头与画面。"}
            </p>
          </div>
          <button className="secondary-btn" onClick={add}>
            <Plus size={17} /> 添加镜头
          </button>
        </div>
        <div className="story-grid">
          {project.shots.map((s, i) => (
            <article
              draggable
              onDragStart={(e) => {
                drag.current = i;
                e.dataTransfer.effectAllowed = "move";
                e.dataTransfer.setData("text/plain", String(i));
              }}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                let from = drag.current;
                if (from !== null)
                  update({ shots: moveShot(project.shots, from, i) });
                drag.current = null;
              }}
              key={s.id}
              className={"shot-card " + (s.id === shot.id ? "selected" : "")}
            >
              <button className="shot-select" onClick={() => setSelected(s.id)}>
                <Thumb
                  asset={assets.find((a) => a.id === s.assetId)}
                  urls={urls}
                >
                  <span className="shot-number">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="shot-duration">{s.duration}s</span>
                  {!s.assetId && (
                    <span className="add-picture">
                      <Plus size={16} /> 添加画面
                    </span>
                  )}
                </Thumb>
                <div className="shot-copy">
                  <h3>{s.title}</h3>
                  <span>{s.description || "还没有画面描述"}</span>
                </div>
              </button>
              <div className="shot-card-footer">
                <GripVertical size={16} />
                <span>{s.assetId ? "已选画面" : "待添加画面"}</span>
                <button
                  className="text-btn"
                  onClick={() => {
                    setSelected(s.id);
                    pick(s.id);
                  }}
                >
                  {s.assetId ? "更换" : "选择"}
                </button>
              </div>
            </article>
          ))}
          <button className="add-shot-card" onClick={add}>
            <div className="add-circle">
              <Plus size={25} />
            </div>
            <strong>添加新镜头</strong>
            <span>让故事继续</span>
          </button>
        </div>
        <div className="next-strip">
          <div>
            <strong>
              {project.shots.length} 个镜头 ·{" "}
              {secondsLabel(totalSeconds(project))}
            </strong>
            <span>
              {missing
                ? missing + " 个镜头还没有画面"
                : "画面已齐，可以进入剪辑"}
            </span>
          </div>
          <button className="primary-btn" onClick={next}>
            下一步：剪辑与声音
            <ArrowRight size={18} />
          </button>
        </div>
      </div>
      <ShotInspector
        shot={shot}
        index={idx}
        patch={patch}
        assets={assets}
        urls={urls}
        pick={() => pick(shot.id)}
        generate={(kind) => generate(shot,kind)}
        connection={connection}
        duplicate={duplicate}
        remove={remove}
        moveUp={() => update({ shots: moveShot(project.shots, idx, idx - 1) })}
        moveDown={() =>
          update({ shots: moveShot(project.shots, idx, idx + 1) })
        }
        project={project}
        showAdvanced={project.mode === "manual"}
      />
    </div>
  );
}
function Player({
  project,
  media,
  urls,
  time,
  setTime,
  playing,
  setPlaying,
  canvasRef,
  muted,
  setMuted,
}) {
  const audio = useRef(null);
  const timeRef = useRef(time);
  const duration = totalSeconds(project);
  const [w, h] = resolveDims(project.ratio, 720);
  const active = shotAt(project, time);
  useEffect(() => {
    timeRef.current = time;
    for(const a of media.values())if(a.kind==="video")a.element.muted=muted;
    syncVideos(project, media, time, playing);
    paintFrame(canvasRef.current, project, media, time);
  }, [time, project, media, w, h, playing, muted]);
  useEffect(() => {
    if (!playing) return;
    let prev = performance.now(),
      raf;
    function tick(now) {
      const dt = (now - prev) / 1000;
      prev = now;
      let t = timeRef.current + dt;
      if (t >= duration) {
        t = duration;
        setPlaying(false);
      }
      setTime(t);
      timeRef.current = t;
      paintFrame(canvasRef.current, project, media, t);
      if (t < duration) raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      syncVideos(project, media, 0, false);
    };
  }, [playing, project, media, duration]);
  useEffect(() => {
    let a = audio.current;
    if (!a) return;
    a.volume = muted ? 0 : (project.musicVolume ?? 0.65);
    if (playing) {
      if (Math.abs(a.currentTime - timeRef.current) > 0.5)
        a.currentTime = Math.min(
          timeRef.current,
          a.duration || timeRef.current,
        );
      a.play().catch(() => {});
    } else a.pause();
  }, [playing, muted, project.musicVolume, project.musicId]);
  useEffect(() => {
    let a = audio.current;
    if (a && !playing && Number.isFinite(a.duration))
      a.currentTime = Math.min(time, a.duration);
  }, [time, playing]);
  return (
    <>
      <div className={"player-wrap ratio-" + project.ratio.replace(":", "x")}>
        <canvas
          ref={canvasRef}
          width={w}
          height={h}
          aria-label="当前剪辑预览"
        />
        {!playing && (
          <button
            className="play-overlay"
            aria-label="播放视频预览"
            onClick={() => {
              if (time >= duration) setTime(0);
              setPlaying(true);
            }}
          >
            <Play size={32} fill="currentColor" />
          </button>
        )}
        {active && <span className="preview-label">{active.shot.title}</span>}
      </div>
      <div className="player-controls">
        <IconButton
          title="跳到开头"
          icon={SkipBack}
          onClick={() => setTime(0)}
        />
        <IconButton
          title={playing ? "暂停" : "播放"}
          icon={playing ? Pause : Play}
          onClick={() => {
            if (!playing && time >= duration) setTime(0);
            setPlaying(!playing);
          }}
        />
        <span className="timecode">
          {secondsLabel(time)} / {secondsLabel(duration)}
        </span>
        <input
          className="progress-range"
          type="range"
          min="0"
          max={duration}
          step=".05"
          value={time}
          onChange={(e) => setTime(Number(e.target.value))}
          aria-label="播放进度"
        />
        <IconButton
          title={muted ? "取消静音" : "静音"}
          icon={muted ? VolumeX : Volume2}
          onClick={() => setMuted(!muted)}
        />
      </div>
      {project.musicId && urls[project.musicId] && (
        <audio ref={audio} src={urls[project.musicId]} preload="auto" />
      )}
    </>
  );
}
function EditPage({
  project,
  assets,
  urls,
  media,
  update,
  selected,
  setSelected,
  pickMusic,
  removeMusic,
  next,
}) {
  const [time, setTime] = useState(() => {
      const i = project.shots.findIndex((s) => s.id === selected);
      return i > 0
        ? project.shots.slice(0, i).reduce((n, s) => n + s.duration, 0)
        : 0;
    }),
    [playing, setPlaying] = useState(false),
    [muted, setMuted] = useState(false);
  const canvasRef = useRef(null);
  const shot = project.shots.find((s) => s.id === selected) || project.shots[0],
    index = project.shots.indexOf(shot);
  const dur = totalSeconds(project);
  function select(s, i) {
    setSelected(s.id);
    setPlaying(false);
    setTime(project.shots.slice(0, i).reduce((a, b) => a + b.duration, 0));
  }
  function patch(p) {
    update({
      shots: project.shots.map((s) => (s.id === shot.id ? { ...s, ...p } : s)),
    });
  }
  useEffect(() => {
    if (time > dur) setTime(dur);
  }, [dur]);
  return (
    <div className="workspace-grid edit-workspace">
      <div className="workspace-main">
        <div className="workspace-title">
          <div>
            <h2>剪辑你的作品</h2>
            <p>播放预览，调整镜头长度、顺序、字幕和音乐。</p>
          </div>
          <AspectSelect
            value={project.ratio}
            onChange={(ratio) => update({ ratio })}
          />
        </div>
        <div className="player-panel">
          <Player
            project={project}
            media={media}
            urls={urls}
            time={time}
            setTime={setTime}
            playing={playing}
            setPlaying={setPlaying}
            canvasRef={canvasRef}
            muted={muted}
            setMuted={setMuted}
          />
        </div>
        <section className="timeline-panel">
          <div className="timeline-head">
            <div>
              <Layers size={18} />
              <h3>时间线</h3>
            </div>
            <span>{secondsLabel(dur)}</span>
          </div>
          <div className="timeline-ruler">
            {Array.from({ length: 5 }, (_, i) => (
              <span key={i}>{secondsLabel((dur * i) / 4)}</span>
            ))}
          </div>
          <div className="timeline-lane">
            <span className="lane-label">
              <Video size={15} /> 画面
            </span>
            <div className="timeline-clips">
              {project.shots.map((s, i) => (
                <button
                  key={s.id}
                  className={
                    "timeline-clip " + (s.id === shot.id ? "selected" : "")
                  }
                  style={{ flex: Math.max(1, s.duration) }}
                  onClick={() => select(s, i)}
                >
                  <Thumb
                    asset={assets.find((a) => a.id === s.assetId)}
                    urls={urls}
                  />
                  <span>{s.title}</span>
                  <small>{s.duration}s</small>
                </button>
              ))}
              <div
                className="playhead"
                style={{ left: (dur ? (time / dur) * 100 : 0) + "%" }}
              />
            </div>
          </div>
          <div className="timeline-lane music-lane">
            <span className="lane-label">
              <Music size={15} /> 音乐
            </span>
            <button
              className={"music-track " + (project.musicId ? "filled" : "")}
              onClick={pickMusic}
            >
              {project.musicId ? (
                <>
                  <AudioLines size={18} />
                  {assets.find((a) => a.id === project.musicId)?.name ||
                    "背景音乐"}
                </>
              ) : (
                <>
                  <Plus size={16} /> 添加背景音乐
                </>
              )}
            </button>
          </div>
          <div className="timeline-lane subtitle-lane">
            <span className="lane-label">
              <Type size={15} /> 字幕
            </span>
            <div className="subtitle-clips">
              {project.shots.map((s) => (
                <span
                  key={s.id}
                  style={{ flex: s.duration }}
                  className={s.caption ? "has-caption" : ""}
                >
                  {s.caption || "—"}
                </span>
              ))}
            </div>
          </div>
        </section>
        <div className="next-strip">
          <div>
            <strong>
              {project.shots.length} 个镜头 · {secondsLabel(dur)}
            </strong>
            <span>调整满意后，导出实际可播放视频。</span>
          </div>
          <button
            className="primary-btn"
            onClick={() => {
              setPlaying(false);
              next();
            }}
          >
            下一步：导出作品 <ArrowRight size={18} />
          </button>
        </div>
      </div>
      <aside className="inspector edit-inspector">
        <div className="inspector-top">
          <div>
            <span className="eyebrow">
              镜头 {String(index + 1).padStart(2, "0")}
            </span>
            <h3>剪辑设置</h3>
          </div>
          <Scissors size={19} />
        </div>
        <label className="field">
          <span>镜头长度</span>
          <input
            aria-label="编辑镜头时长"
            type="number"
            min="1"
            max="60"
            value={shot.duration}
            onChange={(e) =>
              patch({ duration: clamp(Number(e.target.value) || 1, 1, 60) })
            }
          />
        </label>
        <label className="field">
          <span>画面运动</span>
          <select
            value={shot.motion}
            onChange={(e) => patch({ motion: e.target.value })}
          >
            {Object.entries(motionLabels).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <span>镜头顺序</span>
          <div className="action-row">
            <button
              className="secondary-btn"
              disabled={index === 0}
              onClick={() =>
                update({ shots: moveShot(project.shots, index, index - 1) })
              }
            >
              <MoveUp size={16} /> 前移
            </button>
            <button
              className="secondary-btn"
              disabled={index === project.shots.length - 1}
              onClick={() =>
                update({ shots: moveShot(project.shots, index, index + 1) })
              }
            >
              <MoveDown size={16} /> 后移
            </button>
          </div>
        </div>
        <label className="field">
          <span>字幕</span>
          <textarea
            rows={3}
            value={shot.caption}
            onChange={(e) => patch({ caption: e.target.value })}
            placeholder="为这个镜头添加一句字幕"
          />
        </label>
        <div className="divider" />
        <h3 className="aside-section-heading">
          <Music size={17} /> 背景音乐
        </h3>
        {project.musicId ? (
          <>
            <p className="muted">
              {assets.find((a) => a.id === project.musicId)?.name}
            </p>
            <label className="field">
              <span>音量 {Math.round(project.musicVolume * 100)}%</span>
              <input
                type="range"
                min="0"
                max="1"
                step=".01"
                value={project.musicVolume}
                onChange={(e) =>
                  update({ musicVolume: Number(e.target.value) })
                }
              />
            </label>
            <button className="secondary-btn full" onClick={removeMusic}>
              移除背景音乐
            </button>
          </>
        ) : (
          <button className="secondary-btn full" onClick={pickMusic}>
            <Plus size={17} /> 导入音频
          </button>
        )}
      </aside>
    </div>
  );
}
function ExportPage({
  project,
  media,
  urls,
  quality,
  setQuality,
  fps,
  setFps,
  back,
  toast,
  backup,
}) {
  const [progress, setProgress] = useState(null),
    [result, setResult] = useState(null),
    [error, setError] = useState(""),
    [time, setTime] = useState(0),
    [playing, setPlaying] = useState(false),
    [muted, setMuted] = useState(false);
  let abort = useRef(null),
    canvasRef = useRef(null);
  const missing = project.shots.filter((s) => !media.has(s.assetId));
  const exportJob = useRef(null); const [jobState,setJobState]=useState("");
  const dims = resolveDims(project.ratio, Number(quality));
  useEffect(
    () => () => {
      abort.current?.abort();
    },
    [],
  );
  useEffect(
    () => () => {
      if (result?.url?.startsWith("blob:")) URL.revokeObjectURL(result.url);
    },
    [result],
  );
  async function start() {
    setError("");
    setResult(null);
    setPlaying(false);
    setProgress(0);
    abort.current = new AbortController();
    try {
      const j=await serverExport(project,dims[0],dims[1],Number(fps),uid());exportJob.current=j.id;
      for(;;){
        if(abort.current.signal.aborted){await cancelJob(j.id);throw new Error("已提交取消请求，任务状态请查看任务中心。")}
        const q=await getJob(j.id);setJobState(({queued:"等待执行节点",running:"FFmpeg 正在渲染",cancelling:"正在取消"})[q.state]||q.state);
        if(q.state==="succeeded"){setResult({url:"/api/v1/assets/"+encodeURIComponent(q.outputs[0])+"/content",size:null});break}
        if(["cancelled","permanent_failed"].includes(q.state))throw new Error(q.error||"任务未完成");
        await new Promise(r=>setTimeout(r,1000));
      }
      toast("视频已导出，可下载成片。");
    } catch (e) {
      setError(getErr(e));
    } finally {
      setProgress(null);
      abort.current = null;
    }
  }
  return (
    <div className="workspace-grid export-grid">
      <div className="workspace-main">
        <div className="workspace-title">
          <div>
            <h2>完成你的作品</h2>
            <p>检查最终画面，然后把作品保存为视频文件。</p>
          </div>
          <button className="secondary-btn" onClick={back}>
            <ArrowLeft size={17} /> 返回剪辑
          </button>
        </div>
        <div className="player-panel">
          <Player
            project={project}
            media={media}
            urls={urls}
            time={time}
            setTime={setTime}
            playing={playing}
            setPlaying={setPlaying}
            canvasRef={canvasRef}
            muted={muted}
            setMuted={setMuted}
          />
        </div>
        {result && (
          <div className="success-panel">
            <CheckCircle2 size={24} />
            <div>
              <strong>视频文件已生成</strong>
              <span>MP4 · H.264 / AAC</span>
            </div>
            <a
              className="primary-btn"
              href={result.url}
              download={project.title + ".mp4"}
            >
              <Download size={18} /> 下载视频
            </a>
          </div>
        )}
      </div>
      <aside className="inspector export-inspector">
        <div className="inspector-top">
          <div>
            <span className="eyebrow">输出设置</span>
            <h3>导出视频</h3>
          </div>
          <FileVideo size={22} />
        </div>
        <label className="field">
          <span>清晰度</span>
          <select
            value={quality}
            disabled={progress !== null}
            onChange={(e) => setQuality(e.target.value)}
          >
            <option value="480">480p · 快速</option>
            <option value="720">720p · 标准</option>
            <option value="1080">1080p · 高清</option>
            <option value="2160">2160p · 4K</option>
          </select>
        </label>
        <label className="field">
          <span>帧率</span>
          <select
            value={fps}
            disabled={progress !== null}
            onChange={(e) => setFps(e.target.value)}
          >
            <option value="24">24 fps · 电影感</option>
            <option value="30">30 fps · 流畅</option>
            <option value="60">60 fps · 高帧率</option>
          </select>
        </label>
        <div className="export-spec">
          <span>画幅 / 分辨率</span>
          <strong>
            {project.ratio} · {dims.join(" × ")}
          </strong>
          <span>时长</span>
          <strong>{secondsLabel(totalSeconds(project))}</strong>
          <span>文件格式</span>
          <strong>MP4 视频</strong>
        </div>
        {missing.length ? (
          <div className="notice warning">
            <AlertTriangle size={18} />
            <span>{missing.length} 个镜头没有可读取的画面，请先补齐。</span>
          </div>
        ) : (
          <div className="notice">
            <Check size={18} />
            <span>所有镜头均有画面，可以导出。</span>
          </div>
        )}
        {progress !== null ? (
          <>
            <div
              className="export-progress"
              role="progressbar"
              aria-valuenow={Math.round(progress * 100)}
            >
              <div style={{ width: progress * 100 + "%" }} />
            </div>
            <p className="muted small">
              {jobState || "正在提交渲染任务"}。任务在服务端持久保存。
            </p>
            <button
              className="secondary-btn full"
              onClick={() => abort.current?.abort()}
            >
              取消导出
            </button>
          </>
        ) : (
          <button
            className="primary-btn full"
            disabled={missing.length > 0}
            onClick={start}
          >
            <Download size={19} /> 导出视频
          </button>
        )}
        {error && <div className="notice warning">{error}</div>}
        <button className="secondary-btn full" onClick={backup}>
          <FolderPlus size={17} /> 保存项目备份
        </button>
        <p className="muted small">
          本地 FFmpeg 渲染，保留源视频原声并混入背景音乐。
        </p>
      </aside>
    </div>
  );
}
function SettingsPage({
  config,
  setConfig,
  connection,
  connect,
  disconnect,
  token,
  setToken,
  cluster,
  refreshCluster,
}) {
  const [endpoint, setEndpoint] = useState(config.endpoint);
  return (
    <div className="content page-pad settings-page">
      <div className="page-heading">
        <div>
          <h1>本地设置</h1>
          <p>连接自己的计算设备。创作界面始终保持简单。</p>
        </div>
      </div>
      <section className="settings-section">
        <div className="settings-title">
          <span className="settings-icon">
            <Server size={22} />
          </span>
          <div>
            <h2>本地 AI 控制服务</h2>
            <p>
              使用 FilmForge 施工接口连接 Windows 控制端。无需购买第三方 API。
            </p>
          </div>
        </div>
        <div className="settings-body">
          <label className="field">
            <span>控制服务地址</span>
            <input
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
              placeholder="http://127.0.0.1:8765"
            />
          </label>
          <label className="field">
            <span>访问令牌（如果需要）</span>
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="仅本次会话使用，不会保存"
            />
          </label>
          <div className="action-row">
            <button
              className="primary-btn"
              disabled={connection.loading}
              onClick={() => connect(endpoint)}
            >
              {connection.loading ? (
                <RefreshCw size={17} className="spin" />
              ) : (
                <Server size={17} />
              )}{" "}
              {connection.loading ? "正在连接…" : "测试并连接"}
            </button>
            {connection.ok && (
              <button className="secondary-btn" onClick={disconnect}>
                断开连接
              </button>
            )}
          </div>
          <div className={"notice " + (connection.error ? "warning" : "")}>
            <span className={"status-dot " + (connection.ok ? "green" : "")} />
            {connection.error ||
              (connection.ok
                ? "已确认控制服务响应。"
                : "未连接本地引擎。手动制作、媒体导入和本地视频导出仍可使用。")}
          </div>
        </div>
      </section>
      <section className="settings-section">
        <div className="settings-title">
          <span className="settings-icon">
            <Monitor size={22} />
          </span>
          <div>
            <h2>计算节点</h2>
            <p>实时显示控制端实际报告的设备和任务情况。</p>
          </div>
          {connection.ok && (
            <button className="secondary-btn" onClick={refreshCluster}>
              <RefreshCw size={16} /> 刷新
            </button>
          )}
        </div>
        <div className="settings-body">
          {connection.ok && cluster?.workers?.length ? (
            <div className="node-grid">
              {cluster.workers.map((w, i) => (
                <div key={w.id || i} className="node-card">
                  <Server size={21} />
                  <div>
                    <strong>{w.gpu_name || w.name || w.id}</strong>
                    <span>{w.health || "状态未报告"}</span>
                  </div>
                  <span>
                    {w.gpu || (w.vram_bytes ? (w.vram_bytes / 1024 ** 3).toFixed(0)+" GB" : "未报告 GPU")}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="notice">
              <CloudOff size={18} />{" "}
              {connection.ok
                ? "尚无计算节点数据。"
                : "连接控制服务后查看实际 GPU 状态。"}
            </div>
          )}
        </div>
      </section>
      <section className="settings-section">
        <div className="settings-title">
          <span className="settings-icon">
            <Download size={22} />
          </span>
          <div>
            <h2>默认导出设置</h2>
            <p>控制本地 FFmpeg 导出时的初始预设。</p>
          </div>
        </div>
        <div className="settings-body two-col">
          <label className="field">
            <span>默认清晰度</span>
            <select
              value={config.quality}
              onChange={(e) => setConfig({ quality: e.target.value })}
            >
              <option value="480">480p</option>
              <option value="720">720p</option>
              <option value="1080">1080p</option>
            </select>
          </label>
          <label className="field">
            <span>默认帧率</span>
            <select
              value={config.fps}
              onChange={(e) => setConfig({ fps: e.target.value })}
            >
              <option value="24">24 fps</option>
              <option value="30">30 fps</option>
            </select>
          </label>
        </div>
      </section>
    </div>
  );
}
function AssistantPanel({
  mode,
  connection,
  project,
  close,
  connect,
  client,
  ensureRemote,
  toast,
}) {
  const [prompt, setPrompt] = useState(""),
    [session, setSession] = useState(null),
    [messages, setMessages] = useState([]),
    [loading, setLoading] = useState(false),
    [plan, setPlan] = useState(null);
  let sessionRef = useRef(null);
  async function send() {
    if (!prompt.trim()) return;
    const text = prompt.trim();
    setPrompt("");
    setMessages((m) => [...m, { who: "你", text }]);
    setLoading(true);
    try {
      if (!client) throw new Error("请连接本地控制服务。");
      const remote = await ensureRemote(project);
      let s = sessionRef.current;
      if (!s) {
        const data = await client.createSession(
          remote.id,
          mode === "auto" ? "auto" : "assisted",
        );
        s = data.id || data.session_id;
        if (!s) throw new Error("服务没有返回会话编号");
        sessionRef.current = s;
        setSession(s);
      }
      const resp = await client.message(s, text);
      setMessages((m) => [
        ...m,
        {
          who: "AI 导演",
          text:
            resp.message?.text ||
            resp.text ||
            resp.message?.content ||
            "服务已返回计划，请检查变更。",
        },
      ]);
      const proposal = resp.plan_proposals?.[0] || resp.plan || resp.plans?.[0];
      if (proposal?.id) {
        let rev = proposal.expected_revision ?? remote.revision;
        if (rev===null || rev===undefined) throw new Error("未返回工程版本，无法安全应用计划。");
        let pre = await client.previewPlan(proposal.id, rev);
        setPlan({ id: proposal.id, revision: rev, preview: pre });
      }
    } catch (e) {
      setMessages((m) => [...m, { who: "系统", text: getErr(e) }]);
    } finally {
      setLoading(false);
    }
  }
  async function apply() {
    if (!plan) return;
    setLoading(true);
    try {
      const approval = plan.preview.approval_id;
      if (!approval) throw new Error("服务未返回审批凭证，不能执行。");
      const result = await client.applyPlan(plan.id, plan.revision, approval);
      setMessages((m) => [
        ...m,
        {
          who: "系统",
          text:
            "控制服务已接受执行请求；请到控制端查看进度。" +
            (result.id ? "任务/版本：" + result.id : ""),
        },
      ]);
      setPlan(null);
      toast("计划已应用；刷新后读取服务端工程。");
      setTimeout(()=>window.location.reload(),700);
    } catch (e) {
      toast(getErr(e), "error");
    } finally {
      setLoading(false);
    }
  }
  return (
    <Dialog
      title={mode === "auto" ? "全自动制作" : "AI 导演"}
      description="先描述目标，再审阅计划，由你决定是否执行。"
      onClose={close}
      wide
    >
      <div className="assistant-body">
        {!connection.ok ? (
          <div className="connect-empty">
            <span className="big-icon">
              <Sparkles size={32} />
            </span>
            <h3>连接本地 AI 导演</h3>
            <p>
              自动分镜、生成和修改需要已部署的本地计算控制服务。当前未连接，不会伪造
              AI 结果。
            </p>
            <button className="primary-btn" onClick={connect}>
              设置本地连接 <ArrowRight size={18} />
            </button>
          </div>
        ) : (
          <>
            <div className="chat-log">
              {messages.length ? (
                messages.map((m, i) => (
                  <div
                    key={i}
                    className={"chat-message " + (m.who === "你" ? "mine" : "")}
                  >
                    <strong>{m.who}</strong>
                    <p>{String(m.text)}</p>
                  </div>
                ))
              ) : (
                <div className="chat-empty">
                  <Sparkles size={30} />
                  <h3>你想怎样修改这部作品？</h3>
                  <p>比如：让开头更有电影感，保持同一位角色，并调整结尾。</p>
                </div>
              )}
            </div>
            {plan && (
              <div className="plan-preview">
                <h3>拟执行变更</h3>
                <p>
                  请确认此计划对应当前控制端工程。执行后将在控制端记录任务或版本。
                </p>
                {Array.isArray(plan.preview.diff) ? (
                  <ul>
                    {plan.preview.diff.map((d, i) => (
                      <li key={i}>
                        {typeof d === "string"
                          ? d
                          : d.summary ||
                            d.description ||
                            d.label ||
                            d.command ||
                            "工程变更 " + (i + 1)}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <details>
                  <summary>查看完整变更和技术明细</summary>
                  <pre>
                    {JSON.stringify(plan.preview.diff || plan.preview, null, 2)}
                  </pre>
                </details>
                <div className="action-row">
                  <button
                    className="secondary-btn"
                    onClick={() => setPlan(null)}
                  >
                    取消
                  </button>
                  <button
                    className="primary-btn"
                    disabled={loading}
                    onClick={apply}
                  >
                    确认执行
                  </button>
                </div>
              </div>
            )}
            <div className="chat-compose">
              <textarea
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="给导演一句具体指令…"
                rows={3}
              />
              <button
                className="primary-btn"
                disabled={loading || !prompt.trim()}
                onClick={send}
              >
                <Send size={17} /> 发送
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
function JobCenter({importResult}){
 const [jobs,setJobs]=useState([]),[error,setError]=useState("");
 async function refresh(){try{setJobs(await listJobs());setError("")}catch(e){setError(getErr(e))}}
 useEffect(()=>{refresh();const timer=setInterval(refresh,2000);return()=>clearInterval(timer)},[]);
 const labels={queued:"排队",running:"执行中",succeeded:"完成",permanent_failed:"失败",cancelling:"取消中",cancelled:"取消"};
 return <div className="content page-pad"><div className="page-heading"><div><h1>任务中心</h1><p>关闭页面后，服务端任务仍保留。</p></div><button className="secondary-btn" onClick={refresh}>刷新</button></div>{error&&<div className="notice warning">{error}</div>}{!jobs.length&&<div className="notice">暂无任务</div>}{jobs.map(j=><div className="settings-section" key={j.id}><div className="settings-title"><Film size={22}/><div><h2>{j.request.capability==="render.mp4"?"视频导出":j.request.capability==="video.generate"?"视频生成":"图片生成"}</h2><p>{labels[j.state]||j.state} · {new Date(j.created*1000).toLocaleString()}</p></div>{["queued","running"].includes(j.state)&&<button className="secondary-btn" onClick={async()=>{await cancelJob(j.id);refresh()}}>取消</button>}</div><div className="settings-body">{j.error&&<p>{j.error}</p>}{j.outputs.map(a=><a className="secondary-btn" key={a} href={"/api/v1/assets/"+encodeURIComponent(a)+"/content"} download={j.request.capability==="image.generate"?a+".png":a+".mp4"}>下载结果</a>)}{j.state==="succeeded"&&j.request.capability!=="render.mp4"&&j.outputs.map(a=><button className="secondary-btn" key={"import-"+a} onClick={()=>importResult(a)}>加入素材库</button>)}</div></div>)}</div>
}
function App() {
  const [ws, setWs] = useState(initial),
    [ready, setReady] = useState(false),
    [loadError,setLoadError]=useState(""),
    [saveStatus, setSaveStatus] = useState("saved"),
    [page, setPage] = useState("home"),
    [activeId, setActiveId] = useState(null),
    [stage, setStage] = useState("story"),
    [selected, setSelected] = useState(null),
    [mode, setModeState] = useState("guided"),
    [modal, setModal] = useState(null),
    [toastState, setToastState] = useState(null),
    [urls, setUrls] = useState({}),
    [media, setMedia] = useState(new Map()),
    [undoStack, setUndoStack] = useState([]),
    [connection, setConnection] = useState({
      ok: false,
      loading: false,
      error: "",
    }),
    [client, setClient] = useState(null),
    [token, setToken] = useState(""),
    [cluster, setCluster] = useState(null),
    [job, setJob] = useState(null);
  const skipInitialSave=useRef(true);
  const fileInput = useRef(null),
    backupInput = useRef(null),
    uploadPurpose = useRef(null),
    jobCancel = useRef(false),
    toastTimer = useRef(null),
    urlsRef = useRef({});
  const projects = ws.projects || [],
    assets = useMemo(() => [...demoAssets, ...(ws.assets || [])], [ws.assets]),
    project = projects.find((p) => p.id === activeId),
    activeProject = page === "studio" ? project : null;
  const toast = useCallback((message, type = "success") => {
    clearTimeout(toastTimer.current);
    setToastState({ message, type });
    toastTimer.current = setTimeout(() => setToastState(null), 5000);
  }, []);
  useEffect(() => {
    readWorkspace()
      .then((data) => {
        if (data?.projects && data?.assets)
          setWs({
            ...initial,
            ...data,
            settings: { ...initial.settings, ...data.settings },
          });
      })
      .then(()=>{setReady(true);connect(window.location.origin);})
      .catch((e) => {toast("无法读取本地项目：" + getErr(e), "error");setSaveStatus("error");setLoadError(getErr(e));});
  }, []);
  useEffect(() => {
    if (!ready) return;
    if(skipInitialSave.current){skipInitialSave.current=false;return}
    setSaveStatus("saving");
    writeWorkspace(ws)
      .then(() => setSaveStatus("saved"))
      .catch((e) => {
        setSaveStatus("error");
        toast("保存失败：" + getErr(e), "error");
      });
  }, [ws, ready]);
  useEffect(() => {
    let disposed = false;
    (async () => {
      const next = { ...urlsRef.current };
      for (const a of ws.assets) {
        if (!next[a.id]) {
          try {
            const b = await readBlob(a.id);
            if (b) next[a.id] = URL.createObjectURL(b);
          } catch {}
        }
      }
      for (const id of Object.keys(next))
        if (!ws.assets.some((a) => a.id === id)) {
          URL.revokeObjectURL(next[id]);
          delete next[id];
        }
      if (!disposed) {
        urlsRef.current = next;
        setUrls(next);
      }
    })();
    return () => {
      disposed = true;
    };
  }, [ws.assets]);
  useEffect(() => {
    let disposed = false;
    prepareMedia(assets, urls).then((m) => {
      if (!disposed) setMedia(m);
    });
    return () => {
      disposed = true;
    };
  }, [assets, urls]);
  useEffect(
    () => () => Object.values(urlsRef.current).forEach(URL.revokeObjectURL),
    [],
  );
  function go(p) {
    setPage(p);
    setModal(null);
    window.scrollTo(0, 0);
  }
  function openProject(id) {
    const p = projects.find((x) => x.id === id);
    if (!p) return;
    setActiveId(id);
    setSelected(p.shots[0]?.id);
    setStage("story");
    setModeState(p.mode || "guided");
    setUndoStack([]);
    go("studio");
  }
  function create(options) {
    const p = createProject(options);
    setWs((w) => ({ ...w, projects: [p, ...w.projects] }));
    setActiveId(p.id);
    setSelected(p.shots[0].id);
    setStage("story");
    setModeState("guided");
    setUndoStack([]);
    go("studio");
    toast(
      options.sample ? "示例作品已打开。" : "作品已创建。现在选择镜头画面。",
    );
  }
  function update(patch, { history = true } = {}) {
    if (!project) return;
    if (history)
      setUndoStack((o) => [...o.slice(-29), structuredClone(project)]);
    setWs((w) => ({
      ...w,
      projects: w.projects.map((p) =>
        p.id === activeId ? patchProject(p, patch) : p,
      ),
    }));
  }
  function undo() {
    if (!undoStack.length) return;
    const prior = undoStack.at(-1);
    setUndoStack((o) => o.slice(0, -1));
    setWs((w) => ({
      ...w,
      projects: w.projects.map((p) =>
        p.id === activeId
          ? { ...prior, updatedAt: Date.now(), revision: (p.revision || 0) + 1 }
          : p,
      ),
    }));
    toast("已撤销。");
  }
  function duplicate(id) {
    const p = projects.find((p) => p.id === id);
    if (!p) return;
    const copy = {
      ...structuredClone(p),
      id: uid(),
      title: p.title + " 副本",
      remoteId: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      revision: 0,
      shots: p.shots.map((s) => ({ ...s, id: uid() })),
    };
    setWs((w) => ({ ...w, projects: [copy, ...w.projects] }));
    toast("作品已复制。");
  }
  function deleteProject(id) {
    setModal({
      type: "confirm",
      title: "删除这个作品？",
      description: "将移除工程记录。素材库中的原始文件不会删除。",
      action: () => {
        setWs((w) => ({
          ...w,
          projects: w.projects.filter((p) => p.id !== id),
        }));
        if (activeId === id) setActiveId(null);
        setModal(null);
        toast("作品已删除。");
      },
    });
  }
  function canDeleteAsset(id) {
    return !projects.some(
      (p) => p.musicId === id || p.shots.some((s) => s.assetId === id),
    );
  }
  function onDeleteAsset(a) {
    if (!canDeleteAsset(a.id)) {
      toast("该素材正在作品中使用，先在作品中替换画面。", "error");
      return;
    }
    setModal({
      type: "confirm",
      title: "删除素材？",
      description:
        "将从本地工作区删除这个导入的副本，不会更改你电脑上的原文件。",
      action: async () => {
        await removeBlob(a.id);
        setWs((w) => ({ ...w, assets: w.assets.filter((x) => x.id !== a.id) }));
        setModal(null);
        toast("素材已删除。");
      },
    });
  }
  function requestUpload(purpose = { type: "library" }) {
    uploadPurpose.current = purpose;
    fileInput.current?.click();
  }
  async function importFiles(list) {
    const purpose = uploadPurpose.current || { type: "library" };
    const added = [];
    for (const file of list) {
      try {
        const kind = assetKind(file);
        if (purpose.type === "music" && kind !== "audio")
          throw new Error("请选择音频文件。");
        if (purpose.type === "shot" && kind === "audio")
          throw new Error("请选择图片或视频。");
        const a = {
          id: uid(),
          name: file.name,
          kind,
          mime: file.type,
          bytes: file.size,
          createdAt: Date.now(),
        };
        await writeBlob(a.id, file, file.name);
        added.push(a);
      } catch (e) {
        toast(getErr(e), "error");
      }
    }
    if (!added.length) return;
    setWs((w) => ({
      ...w,
      assets: [...added, ...w.assets],
      projects: w.projects.map((p) =>
        p.id === activeId && purpose.type === "shot"
          ? patchProject(p, {
              shots: p.shots.map((s) =>
                s.id === purpose.shotId ? { ...s, assetId: added[0].id, sourceStart:0 } : s,
              ),
            })
          : p.id === activeId && purpose.type === "music"
            ? patchProject(p, { musicId: added[0].id })
            : p,
      ),
    }));
    setModal(null);
    toast("已导入 " + added.length + " 个素材。");
  }
  function useAsset(a) {
    if (!project) {
      setModal({ type: "asset", asset: a });
      return;
    }
    if (modal?.type === "pick") {
      if (modal.kind === "audio") {
        update({ musicId: a.id });
      } else
        update({
          shots: project.shots.map((s) =>
            s.id === modal.shotId ? { ...s, assetId: a.id } : s,
          ),
        });
      setModal(null);
      toast("素材已添加。");
    } else setModal({ type: "asset", asset: a });
  }
  function pick(shotId) {
    setModal({ type: "pick", shotId, kind: "visual" });
  }
  function pickMusic() {
    setModal({ type: "pick", kind: "audio" });
  }
  async function exportBackup() {
    try {
      const b = await backupProject(project, assets);
      const blob = new Blob([JSON.stringify(b)], { type: "application/json" });
      download(blob, project.title + ".filmforge.json");
      toast("工程备份已生成（含导入素材）。");
    } catch (e) {
      toast(getErr(e), "error");
    }
  }
  function download(blob, name) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = u;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 2000);
  }
  async function importBackup(file) {
    try {
      const data = await restoreBackup(JSON.parse(await file.text()));
      let p = validateProject(data.project);
      const idMap = {},
        imported = [];
      for (const a of data.assets) {
        if (
          !a?.meta?.id ||
          !["image", "video", "audio"].includes(a.meta.kind) ||
          typeof a.base64 !== "string"
        )
          throw new Error("备份中有无效素材");
        const id = uid();
        idMap[a.meta.id] = id;
        const bytes = Uint8Array.from(atob(a.base64), (c) => c.charCodeAt(0));
        await writeBlob(id, new Blob([bytes], { type: a.meta.mime }));
        imported.push({ ...a.meta, id, builtIn: false });
      }
      p = {
        ...p,
        id: uid(),
        remoteId: null,
        title: p.title + "（导入）",
        musicId: idMap[p.musicId] || null,
        shots: p.shots.map((s) => ({
          ...s,
          id: uid(),
          assetId:
            idMap[s.assetId] ||
            (demoAssets.some((x) => x.id === s.assetId) ? s.assetId : null),
        })),
        updatedAt: Date.now(),
      };
      setWs((w) => ({
        ...w,
        projects: [p, ...w.projects],
        assets: [...imported, ...w.assets],
      }));
      setActiveId(p.id);
      setSelected(p.shots[0].id);
      setStage("story");
      go("studio");
      toast("工程和素材已恢复。");
    } catch (e) {
      toast(getErr(e), "error");
    }
  }
  function setConfig(patch) {
    setWs((w) => ({ ...w, settings: { ...w.settings, ...patch } }));
  }
  async function connect(endpoint) {
    setConnection({ ok: false, loading: true, error: "" });
    try {
      let base = validateEndpoint(endpoint),
        c = new ControllerClient(base, token);
      const health = await c.health();
      if (health?.schema_version !== "1.0.0")
        throw new Error(
          "控制端接口版本不匹配，需要 /api/v1 及 schema_version 1.0.0。",
        );
      setClient(c);
      if(base!==window.location.origin)setConfig({ endpoint: base });
      setConnection({ ok: true, loading: false, error: "" });
      try {
        setCluster(await c.cluster());
      } catch {}
      toast("本地控制服务连接成功。");
    } catch (e) {
      setClient(null);
      setConnection({ ok: false, loading: false, error: getErr(e) });
      toast("未能连接实际控制服务。", "error");
    }
  }
  function disconnect() {
    setClient(null);
    setCluster(null);
    setConnection({ ok: false, loading: false, error: "" });
    setToken("");
    toast("已断开控制服务。");
  }
  async function ensureRemote(p) {
    if (!client) throw new Error("请先连接本地控制服务。");
    await flushWrites();
    if (client.base===window.location.origin) return {id:p.id,revision:await flushWrites()};
    if (p.remoteId) return { id: p.remoteId, revision: p.remoteRevision };
    const remote = await client.createProject(p);
    const id = remote.id || remote.project_id;
    if (!id) throw new Error("本地服务没有返回项目编号");
    const revision =
      remote.current_revision || remote.revision_id || remote.revision;
    setWs((w) => ({
      ...w,
      projects: w.projects.map((x) =>
        x.id === p.id ? { ...x, remoteId: id, remoteRevision: revision } : x,
      ),
    }));
    return { id, revision };
  }
  async function generate(shot, kind="image") {
    if (!connection.ok || !client) {
      setModal({ type: "needConnection" });
      return;
    }
    if (job) {
      toast("当前已有本地生成任务，请等待或取消。", "error");
      return;
    }
    setJob({ state: "正在准备", percent: 0, shotId: shot.id });
    jobCancel.current = false;
    let jid = null;
    try {
      let raw = await client.capabilities();
      let caps = Array.isArray(raw) ? raw : raw.capabilities || raw.items || [];
      let cap =
        caps.find(
          (c) =>
            c.offline !== false &&
            (c.output_kinds || []).includes(kind) &&
            (c.input_kinds || []).includes("text"),
        ) ||
        caps.find(
          (c) =>
            c.offline !== false && c.id===kind+".generate",
        );
      if (!cap) throw new Error("控制服务没有报告可用的本地生成能力。");
      let params = {};
      const properties = cap.params_schema?.properties || {};
      for (const [k, v] of Object.entries(properties))
        if (v.default !== undefined) params[k] = v.default;
      if (properties.prompt) params.prompt = shot.description || project.idea;
      if (properties.text) params.text = shot.description || project.idea;
      if (properties.aspect_ratio) params.aspect_ratio = project.ratio;
      if(kind==="video")params.duration=shot.duration;
      if (!Object.keys(properties).length)
        params.prompt = shot.description || project.idea;
      const missing = (cap.params_schema?.required || []).filter(
        (k) => params[k] === undefined,
      );
      if (missing.length)
        throw new Error("该模型缺少需配置的参数：" + missing.join("、"));
      const remote = await ensureRemote(project);
      const j = await client.submitJob(remote.id, cap.id, params, uid());
      jid = j.id || j.job_id;
      if (!jid) throw new Error("本地服务未返回任务编号。");
      setJob({ state: "已提交", id: jid, percent: 0, shotId: shot.id });
      let done = false;
      for (let i = 0; i < 1800 && !done; i++) {
        if (jobCancel.current) {
          await client.cancel(jid);
          throw new Error("已向本地服务提交取消请求。");
        }
        let r = await client.job(jid);
        let q = r.job || r;
        const state = q.state || q.status;
        setJob({
          state: state || "等待状态",
          id: jid,
          percent:
            typeof q.progress === "number"
              ? clamp(q.progress > 1 ? q.progress / 100 : q.progress, 0, 1)
              : null,
          shotId: shot.id,
        });
        if (["succeeded", "completed", "success"].includes(state)) {
          const out = q.output_asset_ids || q.outputs || [];
          const id =
            typeof out[0] === "string"
              ? out[0]
              : out[0]?.id || out[0]?.asset_id;
          if (!id) throw new Error("任务成功但无可读取输出素材。");
          const blob = await client.content(id);
          const kind = assetKind(blob);
          const a = {
            id: uid(),
            name: shot.title + " · AI 结果",
            kind,
            mime: blob.type,
            bytes: blob.size,
            createdAt: Date.now(),
            remoteAssetId: id,
          };
          await writeBlob(a.id, blob);
          setWs((w) => ({
            ...w,
            assets: [a, ...w.assets],
            projects: w.projects.map((p) =>
              p.id === project.id
                ? patchProject(p, {
                    shots: p.shots.map((s) =>
                      s.id === shot.id ? { ...s, assetId: a.id } : s,
                    ),
                  })
                : p,
            ),
          }));
          toast("本地 AI 生成素材已返回。");
          done = true;
        } else if (["failed", "permanent_failed", "cancelled"].includes(state))
          throw new Error(
            q.error?.message || q.error || "本地任务已结束：" + state,
          );
        else await new Promise((r) => setTimeout(r, 1500));
      }
      if (!done) throw new Error("等待超时，请在控制端检查任务状态。");
    } catch (e) {
      toast(getErr(e), "error");
    } finally {
      setJob(null);
    }
  }
  function setMode(mode) {
    setModeState(mode);
    if (mode === "ai" || mode === "auto") {
      setModal({ type: "assistant", mode });
      return;
    }
    update({ mode });
  }
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [page, stage, activeId]);
  const config = ws.settings;
  if(loadError)return <div className="loading-screen"><AlertTriangle size={38}/><h1>无法打开工作区</h1><p>{loadError}</p><button className="primary-btn" onClick={()=>window.location.reload()}>重试</button></div>;
  if (!ready)
    return (
      <div className="loading-screen">
        <Aperture size={40} />
        <h1>FilmForge</h1>
        <span>正在打开本地工作区…</span>
      </div>
    );
  return (
    <div className="app-shell">
      <Sidebar
        page={page}
        go={go}
        projects={projects}
        openProject={openProject}
        newProject={() => setModal({ type: "new" })}
      />
      <div className="main-shell">
        <Header
          page={page}
          project={activeProject}
          connection={connection}
          go={go}
          saveStatus={saveStatus}
        />
        <main>
          {page === "home" && (
            <HomePage
              projects={projects}
              urls={urls}
              assets={assets}
              onCreate={create}
              onSample={() => create({ sample: true })}
              openProject={openProject}
              go={go}
            />
          )}
          {page === "projects" && (
            <ProjectsPage
              projects={projects}
              assets={assets}
              urls={urls}
              openProject={openProject}
              newProject={() => setModal({ type: "new" })}
              duplicate={duplicate}
              deleteProject={deleteProject}
              importProject={() => backupInput.current.click()}
            />
          )}
          {page === "assets" && (
            <AssetsPage
              assets={assets}
              urls={urls}
              onUpload={() => requestUpload()}
              onDelete={onDeleteAsset}
              onUse={useAsset}
            />
          )}
          {page === "jobs" && <JobCenter importResult={async(id)=>{try{if(assets.some(a=>a.id===id||a.remoteAssetId===id)){toast("素材库已存在此结果。");return}const b=await readBlob(id);const a={id,kind:assetKind(b),name:"生成结果 "+id.slice(0,8),mime:b.type,bytes:b.size,createdAt:Date.now()};setWs(w=>({...w,assets:[a,...w.assets]}));toast("已加入素材库。")}catch(e){toast(getErr(e),"error")}}}/>}
          {page === "settings" && (
            <SettingsPage
              config={config}
              setConfig={setConfig}
              connection={connection}
              connect={connect}
              disconnect={disconnect}
              token={token}
              setToken={setToken}
              cluster={cluster}
              refreshCluster={async () => {
                try {
                  setCluster(await client.cluster());
                } catch (e) {
                  toast(getErr(e), "error");
                }
              }}
            />
          )}
          {page === "studio" && project && (
            <div className="studio-page content">
              <StudioHeader
                project={project}
                stage={stage}
                setStage={setStage}
                update={update}
                go={go}
                undo={undo}
                canUndo={undoStack.length > 0}
                backup={exportBackup}
                mode={mode}
                setMode={setMode}
                connection={connection}
              />
              {stage === "story" && (
                <StoryPage
                  project={project}
                  assets={assets}
                  urls={urls}
                  selected={selected}
                  setSelected={setSelected}
                  update={update}
                  pick={pick}
                  generate={generate}
                  connection={connection}
                  next={() => setStage("edit")}
                />
              )}
              {stage === "edit" && (
                <EditPage
                  project={project}
                  assets={assets}
                  urls={urls}
                  media={media}
                  update={update}
                  selected={selected}
                  setSelected={setSelected}
                  pickMusic={pickMusic}
                  removeMusic={() => update({ musicId: null })}
                  next={() => setStage("export")}
                />
              )}
              {stage === "export" && (
                <ExportPage
                  project={project}
                  media={media}
                  urls={urls}
                  quality={config.quality}
                  setQuality={(quality) => setConfig({ quality })}
                  fps={config.fps}
                  setFps={(fps) => setConfig({ fps })}
                  back={() => setStage("edit")}
                  toast={toast}
                  backup={exportBackup}
                />
              )}
            </div>
          )}
        </main>
      </div>
      <input
        ref={fileInput}
        className="sr-only"
        type="file"
        multiple
        accept="image/*,video/*,audio/*"
        onChange={(e) => {
          importFiles([...e.target.files]);
          e.target.value = "";
        }}
      />
      <input
        ref={backupInput}
        className="sr-only"
        type="file"
        accept=".json,application/json"
        onChange={(e) => {
          if (e.target.files[0]) importBackup(e.target.files[0]);
          e.target.value = "";
        }}
      />
      {job && (
        <div className="job-float">
          <RefreshCw className="spin" size={20} />
          <div>
            <strong>本地生成任务</strong>
            <span>
              {job.state}
              {job.percent !== null
                ? " · " + Math.round(job.percent * 100) + "%"
                : ""}
            </span>
          </div>
          <button
            className="secondary-btn"
            onClick={() => {
              jobCancel.current = true;
              toast("已请求取消，正在等待控制服务确认。");
            }}
          >
            取消
          </button>
        </div>
      )}
      {toastState && (
        <div
          role="status"
          className={"toast " + (toastState.type === "error" ? "error" : "")}
        >
          {toastState.type === "error" ? (
            <AlertTriangle size={20} />
          ) : (
            <CheckCircle2 size={20} />
          )}
          <span>{toastState.message}</span>
          <IconButton
            title="关闭通知"
            icon={X}
            onClick={() => setToastState(null)}
          />
        </div>
      )}
      {modal?.type === "new" && (
        <Dialog
          title="创建新作品"
          description="写下你的想法，或者直接开始空白分镜。"
          onClose={() => setModal(null)}
          wide
        >
          <StartForm compact onCreate={create} />
          <button
            className="secondary-btn full"
            onClick={() => create({ sample: true })}
          >
            <Play size={17} /> 先体验示例工程
          </button>
        </Dialog>
      )}
      {modal?.type === "confirm" && (
        <Dialog
          title={modal.title}
          description={modal.description}
          onClose={() => setModal(null)}
        >
          <div className="dialog-actions">
            <button className="secondary-btn" onClick={() => setModal(null)}>
              取消
            </button>
            <button className="danger-btn" onClick={modal.action}>
              确认删除
            </button>
          </div>
        </Dialog>
      )}
      {modal?.type === "pick" && (
        <Dialog
          title={modal.kind === "audio" ? "选择背景音乐" : "选择镜头画面"}
          description="从素材库选择，或导入自己的文件。"
          onClose={() => setModal(null)}
          wide
        >
          <div className="picker-grid">
            {assets
              .filter((a) =>
                modal.kind === "audio"
                  ? a.kind === "audio"
                  : a.kind !== "audio",
              )
              .map((a) => (
                <button
                  className="picker-card"
                  key={a.id}
                  onClick={() => useAsset(a)}
                >
                  <Thumb asset={a} urls={urls} />
                  <span>{a.name}</span>
                </button>
              ))}
            <button
              className="add-card"
              onClick={() =>
                requestUpload({
                  type: modal.kind === "audio" ? "music" : "shot",
                  shotId: modal.shotId,
                })
              }
            >
              <Upload size={24} />
              <strong>从电脑导入</strong>
            </button>
          </div>
        </Dialog>
      )}
      {modal?.type === "asset" && (
        <Dialog title={modal.asset.name} onClose={() => setModal(null)} wide>
          {modal.asset.kind === "audio" ? (
            <audio
              className="audio-preview"
              controls
              src={urls[modal.asset.id]}
            />
          ) : modal.asset.kind === "video" ? (
            <video className="full-video" controls src={urls[modal.asset.id]} />
          ) : (
            <Thumb asset={modal.asset} urls={urls} className="asset-large" />
          )}
          <p className="muted">
            {modal.asset.builtIn
              ? "内置示例素材"
              : "本地素材 · " +
                (modal.asset.bytes / 1024 / 1024).toFixed(2) +
                " MB"}
          </p>
        </Dialog>
      )}
      {modal?.type === "needConnection" && (
        <Dialog
          title="启用本地 AI 生成"
          description="连接已部署的控制服务后，才能使用真实 GPU 生成。现在仍可使用自己的图片、视频和示例素材制作成片。"
          onClose={() => setModal(null)}
        >
          <div className="dialog-actions">
            <button className="secondary-btn" onClick={() => setModal(null)}>
              继续手动制作
            </button>
            <button className="primary-btn" onClick={() => go("settings")}>
              连接本地服务 <ArrowRight size={17} />
            </button>
          </div>
        </Dialog>
      )}
      {modal?.type === "assistant" && project && (
        <AssistantPanel
          mode={modal.mode}
          project={project}
          connection={connection}
          close={() => {
            setModal(null);
            setModeState(project.mode || "guided");
          }}
          connect={() => go("settings")}
          client={client}
          ensureRemote={ensureRemote}
          toast={toast}
        />
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
