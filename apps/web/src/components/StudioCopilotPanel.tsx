import React, { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  CheckCircle2,
  Compass,
  Cpu,
  Keyboard,
  Search,
  Sparkles,
  Wrench,
  X,
} from 'lucide-react';

import { VoiceDictationButton } from '@/components/VoiceDictationButton';
import { useStudioStore } from '@/store/useStudioStore';

interface QuickTaskSpec {
  id: string;
  title: string;
  subtitle: string;
  keywords: string[];
  action_type: 'drawer' | 'route' | 'mode';
  drawer_tab?: 'image' | 'video' | 'audio' | 'camera';
  drawer_sub_mode?: string;
  route?: string;
  mode?: 'guided' | 'assisted' | 'manual' | 'auto';
  availability_key: string;
  category: string;
}

interface ModulePresSpec {
  plain_name: string;
  layer: string;
  object_type: string;
  entry: string;
  modes: string[];
  availability_key: string;
}

const FALLBACK_TASKS: QuickTaskSpec[] = [
  { id: 'qt-image-outfit', title: '生图 / 局部改图与换装', subtitle: '文生图、涂抹重绘、服装换装、扩图与 4K 超分', keywords: ['生图', '改图', '换装', '衣服', '重绘', '去物', '背景', '扩图'], action_type: 'drawer', drawer_tab: 'image', availability_key: 'image_generation', category: '视觉精修' },
  { id: 'qt-video-retake', title: '视频生成 / 局部修改与延长', subtitle: '首尾帧生视频、去物换字、动作迁移与末帧续写', keywords: ['视频', '图生视频', '去物', '换字', '延长', '续写', '动作迁移'], action_type: 'drawer', drawer_tab: 'video', availability_key: 'video_generation', category: '视频创作' },
  { id: 'qt-video-enhance', title: '视频 4K 超分与 60fps 补帧', subtitle: '直接上传模糊/低帧率视频变高清或补成流畅 60 帧（无需首尾帧）', keywords: ['视频超分', '超分', '4k', '4K 超分', '变清晰', '放大', '补帧', '60fps', '画质增强'], action_type: 'drawer', drawer_tab: 'video', drawer_sub_mode: 'video_enhance', availability_key: 'video_enhance', category: '画质增强' },
  { id: 'qt-voice-lipsync', title: '配音 / 声音克隆 / 口型同步 / 字幕', subtitle: '多角色情绪配音、授权音色克隆、口型同步、配乐音效与语音转字幕', keywords: ['声音', '配音', '克隆', '声音克隆', '口型', '口型同步', '字幕', '转字幕', '降噪', '人声分离', '配乐', '音效'], action_type: 'drawer', drawer_tab: 'audio', availability_key: 'audio_studio', category: '声音与口型' },
  { id: 'qt-camera-3d', title: '3D 导演运镜与景别构图', subtitle: '直观拖拽 3D 机位、推拉摇移环绕动态预演并写入镜头', keywords: ['运镜', '3d', '机位', '推镜', '拉镜', '环绕', '景别'], action_type: 'drawer', drawer_tab: 'camera', availability_key: 'always_ready', category: '导演摄影' },
  { id: 'qt-character-pack', title: '虚拟演员与角色一致性定妆', subtitle: '绑定人物多角度参考图、服装与场景包，跨作品锁脸', keywords: ['角色', '人物', '演员', '锁脸', '一致性', '参考包', 'lora'], action_type: 'route', route: '/media?tab=packs', availability_key: 'always_ready', category: '角色与资产' },
  { id: 'qt-viral-localize', title: '爆款视频拆解与跨语出海量产', subtitle: '热点追踪、双片逐镜拉片、原创度复核与英/日/西批量变体', keywords: ['爆款', '拆解', '拉片', '出海', '多语言', '英语', '日语', '本土化', '批量'], action_type: 'route', route: '/media?tab=breakdown', availability_key: 'always_ready', category: '商业出海' },
  { id: 'qt-pro-timeline', title: '直接进专业多轨剪辑与导出', subtitle: '导入本地视频/音频立刻剪辑、调色、字幕、混音与 9:16/4K 导出', keywords: ['剪辑', '时间线', '多轨', '调色', 'lut', '转场', '导出', '竖屏'], action_type: 'mode', mode: 'manual', availability_key: 'always_ready', category: '多轨后期' },
  { id: 'qt-publish-monitor', title: '全网发布播放量与完播率监察', subtitle: '追踪 YouTube/TikTok/抖音等平台播放增速，爆款自动扩产', keywords: ['监测', '监察', '播放量', '观看率', '完播率', '大屏', '回流'], action_type: 'route', route: '/media?tab=monitor', availability_key: 'always_ready', category: '经营增长' },
];

const ROUTE_CONTEXT_GUIDES: Array<{
  match: (p: string) => boolean;
  place: string;
  tip: string;
  suggestions: Array<{ label: string; desc: string; run: 'guided' | 'assisted' | 'manual' | 'auto' | 'drawer:image' | 'drawer:audio' | 'route:/media?tab=breakdown' | 'route:/media?tab=monitor' }>;
}> = [
  {
    match: (p) => p === '/',
    place: '首页总控台',
    tip: '可以直接口述/输入一句话、上传首帧图或直接点下方「可编辑教学样板」，无需懂专业参数即可开始。',
    suggestions: [
      { label: '我从零开始，想一步步拍完', desc: '进入「引导制作」按 5 步完成短片', run: 'guided' },
      { label: '只想做局部改图/换装或配音', desc: '直接打开创作工坊，无需建完整剧本', run: 'drawer:audio' },
      { label: '想研究爆款并做多语出海', desc: '进入热点雷达与逐镜拆解工坊', run: 'route:/media?tab=breakdown' },
    ],
  },
  {
    match: (p) => p.includes('guided'),
    place: '引导制作模式',
    tip: '按 1 创意 → 2 剧本 → 3 分镜 → 4 生成 → 5 成片推进；任意一步想精细控制都可点顶栏无缝切到 AI 导演或专业多轨。',
    suggestions: [
      { label: '想边聊边微调某一镜画面', desc: '无缝切入「AI 辅助导演」对比多版', run: 'assisted' },
      { label: '给当前短片配音或口型同步', desc: '打开声音与口型工坊', run: 'drawer:audio' },
      { label: '直接用多轨时间线精剪字幕', desc: '带着全部已有镜头切入专业多轨', run: 'manual' },
    ],
  },
  {
    match: (p) => p.includes('assisted'),
    place: 'AI 辅助导演模式',
    tip: '你可以直接口述修改意见（如“把外套换成深蓝风衣、镜头慢推”），先预览差异再采纳，满意镜可锁住防误改。',
    suggestions: [
      { label: '局部涂抹改图或换装', desc: '打开图像与视频精修工坊', run: 'drawer:image' },
      { label: '配角色情绪语音与口型同步', desc: '打开声音与口型工坊', run: 'drawer:audio' },
      { label: '切去多轨时间线精调混音调色', desc: '保留全部镜头进入六轨精剪', run: 'manual' },
    ],
  },
  {
    match: (p) => p.includes('manual'),
    place: '专业多轨精剪模式',
    tip: '选中 V1/T1/A1 任意片段后，监视器下方会出现情境任务条，可直接发起 AI 重拍、4K 超分、口型同步和自动字幕。',
    suggestions: [
      { label: '为当前画面生成配音/音效/字幕', desc: '打开声音与口型工坊', run: 'drawer:audio' },
      { label: '用 AI 局部重绘或补拍一镜', desc: '打开视觉精修工坊，结果直入时间线', run: 'drawer:image' },
      { label: '成片发布后追踪播放量与完播率', desc: '前往全网发布监察中心', run: 'route:/media?tab=monitor' },
    ],
  },
  {
    match: (p) => p.includes('auto'),
    place: '全自动生产模式',
    tip: '每一步 AI 产出与审批点全透明，随时点「人工接管」暂停修改单镜，改完点继续不会重跑已锁定镜头。',
    suggestions: [
      { label: '人工接管细修某一镜画面', desc: '切入 AI 辅助导演精修后继续自动排产', run: 'assisted' },
      { label: '打开专业多轨微调成片', desc: '进入六轨时间线加品牌包装与混音', run: 'manual' },
      { label: '追踪各语言变体发布效果', desc: '前往全网浏览量监察', run: 'route:/media?tab=monitor' },
    ],
  },
];

export const StudioCopilotPanel: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const {
    copilotOpen,
    copilotInitialQuery,
    closeCopilot,
    uxMap,
    liveAvailability,
    activeProjectId,
    videoWorkersOnline,
    auxWorkersOnline,
    asrLocalReady,
    aiBrainReady,
    openStudioDrawer,
    setToast,
  } = useStudioStore();

  const [tab, setTab] = useState<'guide' | 'readiness' | 'shortcuts'>('guide');
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (copilotOpen) {
      setQuery(copilotInitialQuery || '');
      setTab('guide');
    }
  }, [copilotOpen, copilotInitialQuery]);

  useEffect(() => {
    if (!copilotOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeCopilot();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [copilotOpen, closeCopilot]);

  const quickTasks = useMemo(() => {
    const raw = uxMap?.standalone_quick_tasks as QuickTaskSpec[] | undefined;
    return Array.isArray(raw) && raw.length > 0 ? raw : FALLBACK_TASKS;
  }, [uxMap]);

  const moduleEntries = useMemo(() => {
    const modMap = (uxMap?.module_ux_presentations as Record<string, ModulePresSpec> | undefined) || {};
    return Object.entries(modMap).map(([code, m]) => ({ code, ...m }));
  }, [uxMap]);

  const naturalGuidance = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const isNoviceOrStart = /(新手|入门|怎么开始|从哪|哪里开始|第一次|不会|教程|指南|从零|短剧|悬疑|拍一条|做一条|拍一部|做一部)/.test(q);
    const isAutoOrBatch = /(自动|批量|变体|多语|出海|挂机|夜间|流水线)/.test(q);
    const isEditOrNle = /(剪辑|时间线|多轨|调色|转场|字幕|混音|导出|lut)/.test(q);
    const isDirector = /(导演|修改|重拍|改词|换装|微调|对白)/.test(q);
    const isViral = /(爆款|热点|拉片|拆解|复刻|监测|播放量)/.test(q);

    const actions: Array<{ label: string; desc: string; run: string; primary?: boolean }> = [];
    if (isNoviceOrStart) {
      actions.push(
        { label: '立刻进入「引导制作」（新手 5 步直出）', desc: '输入创意 → 自动分场剧本 → 确认分镜 → GPU 出片 → 导出成片', run: 'guided', primary: true },
        { label: '用「AI 辅助导演」边聊边改每镜', desc: '随时口述修改镜头景别、服装、台词与节奏，先预览差异再采纳', run: 'assisted' },
        { label: '参考行业爆款钩子与拉片结构', desc: '前往热点雷达 / 逐镜拆解快速借鉴 3 秒开场结构', run: 'route:/media?tab=breakdown' },
      );
    } else if (isViral) {
      actions.push(
        { label: '打开「爆款逐镜拆解」与热点雷达', desc: '追踪各国爆款风向、逐镜拉片并一键原创改编', run: 'route:/media?tab=breakdown', primary: true },
        { label: '查看「全网播放量与完播率监察」', desc: '追踪发布后真实增速，触发爆款自动扩产', run: 'route:/media?tab=monitor' },
      );
    } else if (isAutoOrBatch) {
      actions.push(
        { label: '进入「全自动生产」透明流水线', desc: '可视化 7 阶段执行、批量变体与随时暂停人工接管', run: 'auto', primary: true },
        { label: '配置跨市场多语种批量改编', desc: '英/日/西本土化改编与多语资产复用', run: 'route:/media?tab=adapt' },
      );
    } else if (isEditOrNle) {
      actions.push(
        { label: '进入「专业多轨精剪」工作台', desc: '支持六轨剪辑、3D LUT、配音字幕以及原生 OpenReel 引擎', run: 'manual', primary: true },
      );
    } else if (isDirector) {
      actions.push(
        { label: '进入「AI 辅助导演」精修单镜', desc: '口述改词换装、多 Take 对比与 3D 运镜微调', run: 'assisted', primary: true },
        { label: '打开视觉局部改图 / 换装工坊', desc: '无需离开当前工程即可涂抹重绘或替换服装', run: 'drawer:image' },
      );
    }
    if (actions.length === 0) return null;
    const durMatch = q.match(/(\d+)\s*秒/);
    const durHint = durMatch ? `（约 ${durMatch[1]} 秒，系统将自动按本机显存规划 ${Math.max(3, Math.round(Number(durMatch[1]) / 6))} 镜节奏）` : '';
    return {
      title: isNoviceOrStart ? `新手专属起步路线${durHint}` : '为您规划的直达方案',
      summary: isNoviceOrStart
        ? '推荐按「引导制作」5 步走完第一条成片：无需懂模型参数，随时可切到 AI 辅助导演或专业多轨细修。'
        : '已识别您的创作意图，点击下方即可带上下文直达对应工作区。',
      actions,
    };
  }, [query]);

  const filteredTasks = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return quickTasks;
    const tokens = q.split(/[\s,，。？！?!、/]+/).filter((x) => x.length >= 2);
    const scored = quickTasks
      .map((t) => {
        const hay = `${t.title} ${t.subtitle} ${t.category} ${(t.keywords || []).join(' ')}`.toLowerCase();
        let score = hay.includes(q) ? 10 : 0;
        for (const kw of t.keywords || []) {
          const kl = kw.toLowerCase();
          if (kl && (q.includes(kl) || kl.includes(q))) score += 5;
        }
        for (const tok of tokens) {
          if (hay.includes(tok)) score += 2;
        }
        // Novice short-drama queries should also surface script/video/voice/character capabilities
        if (/(新手|短剧|悬疑|拍一条|做一条|从哪)/.test(q) && ['qt-video-retake', 'qt-voice-lipsync', 'qt-character-pack', 'qt-pro-timeline'].includes(t.id)) {
          score += 3;
        }
        return { task: t, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score);
    return scored.map((x) => x.task);
  }, [query, quickTasks]);

  const filteredModules = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const tokens = q.split(/[\s,，。？！?!、/]+/).filter((x) => x.length >= 2);
    return moduleEntries
      .filter((m) => {
        const hay = `${m.code} ${m.plain_name} ${m.entry} ${m.object_type}`.toLowerCase();
        return hay.includes(q) || tokens.some((tok) => hay.includes(tok));
      })
      .slice(0, 6);
  }, [query, moduleEntries]);

  const routeGuide = useMemo(
    () => ROUTE_CONTEXT_GUIDES.find((g) => g.match(location.pathname)) || ROUTE_CONTEXT_GUIDES[0],
    [location.pathname],
  );

  if (!copilotOpen) return null;

  const executeTask = (t: QuickTaskSpec) => {
    closeCopilot();
    if (t.action_type === 'drawer' && t.drawer_tab) {
      openStudioDrawer(t.drawer_tab, t.drawer_sub_mode ? { subMode: t.drawer_sub_mode } : null);
      return;
    }
    if (t.action_type === 'route' && t.route) {
      navigate(t.route);
      return;
    }
    if (t.action_type === 'mode' && t.mode) {
      navigate(activeProjectId ? `/projects/${activeProjectId}/${t.mode}` : `/${t.mode}`);
    }
  };

  const executeSuggestion = (run: string) => {
    closeCopilot();
    if (run.startsWith('route:')) {
      navigate(run.slice(6));
      return;
    }
    if (run.startsWith('drawer:')) {
      openStudioDrawer(run.slice(7) as 'image' | 'video' | 'audio' | 'camera', null);
      return;
    }
    navigate(activeProjectId ? `/projects/${activeProjectId}/${run}` : `/${run}`);
  };

  const readinessRows = Object.entries(liveAvailability);

  return (
    <div
      data-testid="shortcuts-help-modal"
      className="fixed inset-0 z-50 flex justify-end bg-black/35 backdrop-blur-xs"
      onClick={closeCopilot}
    >
      <aside
        data-testid="studio-copilot-panel"
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-[460px] flex-col border-l border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent)] text-[var(--on-accent)]">
              <Sparkles className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-[15px] font-semibold">叙光 AI 引导与能力助手</h2>
              <p className="text-[11.5px] text-[var(--muted)]">用大白话搜能力、查本机可用状态、一键直达操作位</p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeCopilot}
            aria-label="关闭助手"
            className="rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] px-4 py-2 text-[12px]">
          {[
            { id: 'guide', label: '智能找功能', icon: Compass },
            { id: 'readiness', label: '本机真实可用状态', icon: Cpu },
            { id: 'shortcuts', label: '快捷键与效率', icon: Keyboard },
          ].map((it) => {
            const Icon = it.icon;
            return (
              <button
                key={it.id}
                type="button"
                onClick={() => setTab(it.id as 'guide' | 'readiness' | 'shortcuts')}
                className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 font-medium transition-colors ${
                  tab === it.id
                    ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                    : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{it.label}</span>
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {tab === 'guide' && (
            <>
              {/* Natural language search + voice dictation */}
              <div className="space-y-2">
                <div className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 focus-within:border-[var(--accent)]">
                  <Search className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                  <input
                    data-testid="copilot-search-input"
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="说说你想做什么（如：换装、声音克隆、口型同步、超分、出海）…"
                    className="w-full bg-transparent text-[13px] text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none"
                  />
                  <VoiceDictationButton
                    value={query}
                    onChange={setQuery}
                    variant="icon"
                    tone="surface"
                    label="语音口述搜索"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {['换装', '声音克隆', '口型同步', '4K 超分', '爆款拆解', '多语出海'].map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setQuery(chip)}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>

              {/* Current Page Context Card */}
              {!query.trim() && (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-3.5">
                  <div className="text-[11px] font-semibold text-[var(--muted)]">当前所在：{routeGuide.place}</div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--text)]">{routeGuide.tip}</p>
                  <div className="mt-2.5 space-y-1.5">
                    {routeGuide.suggestions.map((sg) => (
                      <button
                        key={sg.label}
                        type="button"
                        onClick={() => executeSuggestion(sg.run)}
                        className="flex w-full items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-left transition-colors hover:border-[var(--accent)]"
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-[12.5px] font-medium text-[var(--text)]">{sg.label}</span>
                          <span className="block text-[11px] text-[var(--muted)]">{sg.desc}</span>
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Intent-Matched Novice / Workflow Roadmap Card */}
              {naturalGuidance && (
                <div data-testid="copilot-intent-guidance" className="rounded-2xl border border-[var(--accent)]/45 bg-[var(--accent-soft)]/35 p-3.5">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--accent)]">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{naturalGuidance.title}</span>
                  </div>
                  <p className="mt-1 text-[12px] leading-relaxed text-[var(--text)]">{naturalGuidance.summary}</p>
                  <div className="mt-2.5 space-y-1.5">
                    {naturalGuidance.actions.map((act) => (
                      <button
                        key={act.label}
                        type="button"
                        onClick={() => executeSuggestion(act.run)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-colors ${
                          act.primary
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)]'
                        }`}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block text-[12.5px] font-semibold">{act.label}</span>
                          <span className={`block text-[11px] ${act.primary ? 'opacity-85' : 'text-[var(--muted)]'}`}>{act.desc}</span>
                        </span>
                        <ArrowRight className="h-3.5 w-3.5 shrink-0" />
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Matched Capabilities */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-[11.5px] font-semibold text-[var(--muted)]">
                  <span>{query.trim() ? `为您匹配到的直达能力（${filteredTasks.length}）` : '全部高频独立能力（无需建整套工程即可用）'}</span>
                </div>
                {!naturalGuidance && filteredTasks.length === 0 && filteredModules.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-[var(--border)] p-5 text-center text-[12px] text-[var(--muted)]">
                    未找到“{query}”的直接匹配项，试试搜索「换装」「配音」「口型」「拆解」「调色」「导出」。
                  </div>
                ) : (
                  <div className="space-y-2">
                    {filteredTasks.map((t) => {
                      const av = liveAvailability[t.availability_key];
                      const ready = av ? av.ready : true;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => executeTask(t)}
                          className="flex w-full items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-left transition-colors hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-[13px] font-semibold text-[var(--text)]">{t.title}</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  ready
                                    ? 'bg-[var(--success)]/15 text-[var(--success)]'
                                    : 'bg-[var(--warning)]/15 text-[var(--warning)]'
                                }`}
                              >
                                {av?.label || '可用'}
                              </span>
                            </div>
                            <p className="mt-1 text-[11.5px] text-[var(--muted)]">{t.subtitle}</p>
                            {av?.detail && (
                              <p className="mt-1 text-[10.5px] text-[var(--muted-dim)]">{av.detail}</p>
                            )}
                          </div>
                          <span className="mt-1 shrink-0 rounded-full border border-[var(--border)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)]">
                            打开
                          </span>
                        </button>
                      );
                    })}

                    {filteredModules.length > 0 && (
                      <div className="space-y-1.5 pt-2">
                        <div className="text-[11px] font-semibold text-[var(--muted)]">更多相关专业能力</div>
                        {filteredModules.map((m) => (
                          <div
                            key={m.code}
                            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2 text-[11.5px]"
                          >
                            <div className="font-medium text-[var(--text)]">{m.plain_name}</div>
                            <div className="mt-0.5 text-[11px] text-[var(--muted)]">入口位置：{m.entry}</div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          )}

          {tab === 'readiness' && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2.5 text-[12px]">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-3">
                  <div className="text-[var(--muted)]">主力视频显卡节点</div>
                  <div className="mt-1 text-[16px] font-semibold text-[var(--text)]">
                    {videoWorkersOnline > 0 ? `${videoWorkersOnline} 台在线` : '待接入'}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-3">
                  <div className="text-[var(--muted)]">音频/辅助显卡节点</div>
                  <div className="mt-1 text-[16px] font-semibold text-[var(--text)]">
                    {auxWorkersOnline > 0 ? `${auxWorkersOnline} 台在线` : '本机基础音频可用'}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-3">
                  <div className="text-[var(--muted)]">本机语音识别与口述</div>
                  <div className="mt-1 text-[13px] font-semibold text-[var(--text)]">
                    {asrLocalReady ? '本机离线语音识别已就绪' : '浏览器口述可用'}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-3">
                  <div className="text-[var(--muted)]">外接 AI 编剧大脑</div>
                  <div className="mt-1 text-[13px] font-semibold text-[var(--text)]">
                    {aiBrainReady ? '已连接云端订阅' : '本地模式（可随时接入）'}
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {readinessRows.map(([key, st]) => (
                  <div
                    key={key}
                    className="flex items-start gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[12px]"
                  >
                    {st.ready ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success)]" />
                    ) : (
                      <Wrench className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-[var(--text)]">{st.label}</div>
                      <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--muted)]">{st.detail}</p>
                    </div>
                  </div>
                ))}
              </div>

              <button
                type="button"
                onClick={() => {
                  closeCopilot();
                  navigate('/settings?tab=cluster');
                }}
                className="btn-iris w-full rounded-full py-2 text-[12.5px] font-medium"
              >
                前往设置中心管理算力机、模型与 AI 账号
              </button>
            </div>
          )}

          {tab === 'shortcuts' && (
            <div className="space-y-2 text-[12.5px]">
              {[
                ['Ctrl / ⌘ + K', '打开全站快捷命令面板'],
                ['Alt + 1 / 2 / 3 / 4', '无损切换：引导 / AI 导演 / 专业多轨 / 全自动'],
                ['Shift + ?', '呼出或关闭本 AI 引导与能力助手'],
                ['Space', '专业多轨时间线播放 / 暂停'],
                ['J / K / L', '多轨时间线慢退 / 暂停 / 快进'],
                ['S', '在当前播放头处一刀切分选中片段'],
                ['Ctrl + Z / Ctrl + Y', '专业多轨撤销 / 重做'],
                ['Esc', '关闭当前弹窗、菜单或抽屉'],
              ].map(([k, d]) => (
                <div
                  key={k}
                  className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-3.5 py-2.5"
                >
                  <span className="text-[var(--muted)]">{d}</span>
                  <kbd className="rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--text)]">
                    {k}
                  </kbd>
                </div>
              ))}
              <button
                type="button"
                onClick={() => {
                  setToast('提示：你也可以在任何输入框点击麦克风图标直接语音口述指令');
                }}
                className="mt-2 w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
              >
                支持全站麦克风语音口述创作
              </button>
            </div>
          )}
        </div>
      </aside>
    </div>
  );
};
