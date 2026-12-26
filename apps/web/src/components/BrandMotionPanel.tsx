import React, { useEffect, useState } from 'react';
import { Layers, Palette, Plus, Sparkles, Trash2 } from 'lucide-react';

import { VisualAssetPicker, type VisualPickerAsset } from './VisualAssetPicker';
import { WorkstationAgentStrip } from './WorkstationAgentStrip';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

interface BrandMotionPanelProps {
  projectId: string;
  playheadFrame: number;
  onOverlayMounted?: () => void;
}

/**
 * Deterministic Brand Kit, Logo Overlay, Title Cards, Dynamic Charts/Diagrams & Product Showcase Panel (A13-01..12).
 * 100% data-driven & freely customizable (create/switch/delete Brand Kits & Motion Templates).
 */
export const BrandMotionPanel: React.FC<BrandMotionPanelProps> = ({
  projectId,
  playheadFrame,
  onOverlayMounted,
}) => {
  const { backendOnline, projects, setToast } = useStudioStore();
  const currentProject = projects.find((p) => p.id === projectId);
  const [kits, setKits] = useState<Array<Record<string, unknown>>>([]);
  const [selectedKitId, setSelectedKitId] = useState('');
  const [templates, setTemplates] = useState<Array<Record<string, unknown>>>([]);
  const [logoAssets, setLogoAssets] = useState<Array<Record<string, unknown>>>([]);

  // Editable brand tokens (never hardcoded!)
  const [kitName, setKitName] = useState('主品牌视觉套件');
  const [primaryColor, setPrimaryColor] = useState('#0E746D');
  const [secondaryColor, setSecondaryColor] = useState('#111614');
  const [accentColor, setAccentColor] = useState('#2CA69B');
  const [logoAssetId, setLogoAssetId] = useState('');

  // Overlay composer state
  const [overlayKind, setOverlayKind] = useState<string>('title_card');
  const [animation, setAnimation] = useState<string>('fade_slide_up');
  const [position, setPosition] = useState<string>('center');
  const [title, setTitle] = useState('第一集 · 海岸尽头的光');
  const [subtitle, setSubtitle] = useState('NARRALUME 叙光出品');
  const [badge, setBadge] = useState('限时首发');
  const [chartInput, setChartInput] = useState('Q1:42, Q2:68, Q3:96');
  const [stepsInput, setStepsInput] = useState('创意构思, 分镜实拍, 专业合成');
  const [durationSec, setDurationSec] = useState(4);
  const [busy, setBusy] = useState(false);

  const loadAll = async () => {
    if (!backendOnline) return;
    let loadErrCount = 0;
    const [kRes, tRes, aRes] = await Promise.all([
      narralumeApi.listBrandKits(projectId).catch(() => {
        loadErrCount += 1;
        return { items: [] };
      }),
      narralumeApi.listMotionTemplates().catch(() => {
        loadErrCount += 1;
        return { items: [] };
      }),
      narralumeApi.listAssets(projectId, { mime_prefix: 'image/' }).catch(() => {
        loadErrCount += 1;
        return { items: [] };
      }),
    ]);
    if (loadErrCount === 3) {
      setToast('加载品牌套件与动效模板失败，请检查主控服务状态', 'warning');
    }
    setKits(kRes.items || []);
    setTemplates(tRes.items || []);
    setLogoAssets(aRes.items || []);
    if (kRes.items?.length && !selectedKitId) {
      const k = kRes.items[0];
      setSelectedKitId(String(k.id));
      setPrimaryColor(String(k.primary_color || '#0E746D'));
      setSecondaryColor(String(k.secondary_color || '#111614'));
      setAccentColor(String(k.accent_color || '#2CA69B'));
      setLogoAssetId(String(k.logo_asset_id || ''));
    }
  };

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, projectId]);

  const handleSaveBrandKit = async () => {
    if (!backendOnline) {
      setToast('启动主控端后可持久化保存多套品牌色与 Logo 套件', 'warning');
      return;
    }
    const cleanName = kitName.trim() || '自定义品牌套件';
    const payload = {
      name: cleanName,
      logo_asset_id: logoAssetId || undefined,
      primary_color: primaryColor,
      secondary_color: secondaryColor,
      accent_color: accentColor,
    };
    try {
      const existingKit =
        kits.find((k) => String(k.id) === selectedKitId && String(k.name || '').trim() === cleanName) ||
        kits.find((k) => String(k.name || '').trim() === cleanName);
      const saved = existingKit?.id
        ? await narralumeApi.updateBrandKit(String(existingKit.id), payload)
        : await narralumeApi.createBrandKit(projectId, payload);
      setSelectedKitId(String(saved.id || existingKit?.id || ''));
      setToast(`${existingKit ? '已更新' : '已保存'}品牌套件「${String(saved.name || cleanName)}」，全片自动锁定品牌色与 Logo 一致性`, 'success');
      await loadAll();
    } catch (err) {
      setToast(`保存品牌套件失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleRenderAndMount = async () => {
    if (!backendOnline) {
      setToast('主控端未连接，启动主控服务后即可渲染确定性品牌/动效图层上轨', 'warning');
      return;
    }
    if (overlayKind !== 'logo_overlay' && !title.trim() && !subtitle.trim()) {
      setToast('请先填写主标题或副标题文案，或呼叫上方品牌花字设计师 AI 生成', 'warning');
      return;
    }
    setBusy(true);
    try {
      const parsedChart = chartInput
        .split(/[,，]/)
        .map((pair) => {
          const [lbl, val] = pair.split(/[:：]/);
          return { label: (lbl || '').trim() || '项', value: Number(val) || 0 };
        })
        .filter((d) => d.label);
      const parsedSteps = stepsInput
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      await narralumeApi.renderBrandOverlay(projectId, {
        kind: overlayKind,
        brand_kit_id: selectedKitId || undefined,
        logo_asset_id: logoAssetId || undefined,
        title,
        subtitle,
        badge,
        data: parsedChart,
        steps: parsedSteps,
        animation,
        position,
        scale: overlayKind === 'logo_overlay' ? 0.16 : 1.0,
        opacity: 0.96,
        start_frame: playheadFrame,
        duration_frames: Math.max(24, Math.round(durationSec * 24)),
        mount_to_timeline: true,
        primary_color: primaryColor,
        secondary_color: secondaryColor,
        accent_color: accentColor,
      });
      await onOverlayMounted?.();
      setToast('已生成高清透明品牌图层并自动挂载至 V2 叠加轨，导出成片直接生效！', 'success');
    } catch (err) {
      setToast(`品牌图层生成失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApplyBrandAgentResult = (
    _role: string,
    data: { summary: string; suggestions: string[]; structured_data: Record<string, unknown> },
  ) => {
    const sd = data.structured_data || {};
    const overlays = Array.isArray(sd.overlays) ? (sd.overlays as Array<Record<string, unknown>>) : [];
    const first = overlays[0] || sd;
    const validKinds = ['title_card', 'dynamic_text', 'logo_overlay', 'product_showcase', 'dynamic_chart', 'dynamic_diagram'];
    const validAnims = ['fade_slide_up', 'slide_left', 'fade_in', 'zoom_in'];
    const validPositions = ['center', 'top_right', 'top_left', 'bottom_right', 'bottom_left'];

    if (typeof first.kind === 'string' && validKinds.includes(first.kind)) {
      setOverlayKind(first.kind);
    }
    if (typeof first.animation === 'string' && validAnims.includes(first.animation)) {
      setAnimation(first.animation);
    }
    if (typeof first.position === 'string' && validPositions.includes(first.position)) {
      setPosition(first.position);
    }

    const pickTitle =
      (typeof first.title === 'string' && first.title.trim()) ||
      (typeof first.headline === 'string' && first.headline.trim()) ||
      (typeof first.text === 'string' && first.text.trim()) ||
      '';
    const pickSubtitle =
      (typeof first.subtitle === 'string' && first.subtitle.trim()) ||
      (typeof first.lower_third === 'string' && first.lower_third.trim()) ||
      (typeof first.subtext === 'string' && first.subtext.trim()) ||
      '';
    const pickBadge =
      (typeof first.badge === 'string' && first.badge.trim()) ||
      (typeof first.tag === 'string' && first.tag.trim()) ||
      '';

    if (pickTitle || pickSubtitle || pickBadge) {
      if (pickTitle) setTitle(pickTitle.slice(0, 48));
      if (pickSubtitle) setSubtitle(pickSubtitle.slice(0, 64));
      if (pickBadge) setBadge(pickBadge.slice(0, 20));
      return;
    }

    const cleanSug = (data.suggestions || []).map((s) => s.replace(/^[\d一二三四五.\-、\s]+/, '').trim()).filter(Boolean);
    if (cleanSug.length >= 2) {
      setTitle(cleanSug[0].slice(0, 40));
      setSubtitle(cleanSug[1].slice(0, 56));
      if (cleanSug[2]) setBadge(cleanSug[2].slice(0, 16));
    } else if (cleanSug.length === 1) {
      const parts = cleanSug[0].split(/[｜|—–-]/).map((p) => p.trim()).filter(Boolean);
      setTitle((parts[0] || cleanSug[0]).slice(0, 40));
      if (parts[1]) setSubtitle(parts[1].slice(0, 56));
    } else if (data.summary) {
      setTitle(data.summary.slice(0, 32));
    }
  };

  return (
    <div data-testid="brand-motion-panel" className="space-y-3.5 text-[12px]">
      {/* Brand Kit Switcher & Color Tokens (A13-01, A13-10, A13-12) */}
      <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3">
        <div className="flex items-center justify-between font-medium text-[var(--text)]">
          <span className="flex items-center gap-1.5">
            <Palette className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>品牌色与 Logo 套件</span>
          </span>
          {selectedKitId && (
            <button
              type="button"
              onClick={async () => {
                try {
                  await narralumeApi.deleteBrandKit(selectedKitId);
                  setSelectedKitId('');
                  await loadAll();
                  setToast('已删除当前品牌套件', 'success');
                } catch (err) {
                  setToast(`删除品牌套件失败：${formatApiError(err)}`, 'error');
                }
              }}
              className="text-[11px] text-[var(--muted)] hover:text-[var(--error)]"
              title="删除当前套件"
            >
              <Trash2 className="h-3 w-3" />
            </button>
          )}
        </div>
        {kits.length > 0 && (
          <select
            value={selectedKitId}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedKitId(id);
              const k = kits.find((x) => String(x.id) === id);
              if (k) {
                setKitName(String(k.name || ''));
                setPrimaryColor(String(k.primary_color || '#0E746D'));
                setSecondaryColor(String(k.secondary_color || '#111614'));
                setAccentColor(String(k.accent_color || '#2CA69B'));
                setLogoAssetId(String(k.logo_asset_id || ''));
              }
            }}
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
          >
            {kits.map((k) => (
              <option key={String(k.id)} value={String(k.id)}>
                {String(k.name)}
              </option>
            ))}
          </select>
        )}
        <div className="flex gap-1.5">
          <input
            type="text"
            value={kitName}
            onChange={(e) => setKitName(e.target.value)}
            placeholder="套件名"
            className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11.5px]"
          />
          <button
            type="button"
            onClick={handleSaveBrandKit}
            className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 py-1 text-[11px] text-[var(--accent)] hover:border-[var(--accent)]"
          >
            <Plus className="h-3 w-3" />
            <span>保存</span>
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1.5 text-[10.5px]">
          {[
            ['主色', primaryColor, setPrimaryColor],
            ['底色', secondaryColor, setSecondaryColor],
            ['强调色', accentColor, setAccentColor],
          ].map(([lbl, val, setter]) => (
            <label key={lbl as string} className="flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-1.5 py-1">
              <input
                type="color"
                value={val as string}
                onChange={(e) => (setter as React.Dispatch<React.SetStateAction<string>>)(e.target.value)}
                className="h-4 w-4 cursor-pointer rounded border-0 bg-transparent"
              />
              <span className="text-[var(--muted)]">{lbl as string}</span>
            </label>
          ))}
        </div>
        <div className="space-y-1.5">
          <div className="text-[11px] text-[var(--muted)]">品牌 Logo 图标（支持透明 PNG / SVG）</div>
          <VisualAssetPicker
            assets={logoAssets as unknown as VisualPickerAsset[]}
            selectedIds={logoAssetId ? [logoAssetId] : []}
            onChange={(ids) => setLogoAssetId(ids[0] || '')}
            mode="single"
            filterMime="image/"
            compact
            maxItems={6}
            projectId={projectId}
            allowUpload
            allowClear
            clearLabel="暂不叠 Logo"
            uploadLabel="上传 Logo"
            emptyHint="点击上传品牌透明 Logo 图片"
            onUploaded={(created) => {
              setLogoAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
              setLogoAssetId(created.id);
            }}
          />
        </div>
      </div>

      {/* Specialist Agent: Brand Motion Designer for 1-click Title Card / Lower-Third Copy */}
      <WorkstationAgentStrip
        compact
        station="manual_brand_motion"
        projectId={projectId}
        agents={[
          {
            role: 'brand_motion_designer',
            label: '品牌花字包装专家',
            actionLabel: 'AI 生成片头/花字文案',
            hint: '结合当前作品题材、品牌色与图层类型，一键生成片头标题卡与下三分之一花字文案并支持填入',
          },
        ]}
        buildPrompt={() =>
          `作品名称：《${currentProject?.title || '叙光短片'}》\n作品创意：${currentProject?.prompt || title}\n当前品牌套件：${kitName}（主色 ${primaryColor}，强调色 ${accentColor}）\n当前图层类型：${overlayKind}，现有主标题「${title}」，副标题「${subtitle}」，角标「${badge}」。请生成适合片头主标题卡或下三分之一动态名条的高质感中文花字主副标题与角标方案。`
        }
        buildContext={() => ({
          overlay_kind: overlayKind,
          brand_kit: { name: kitName, primary_color: primaryColor, secondary_color: secondaryColor, accent_color: accentColor },
          current_title: title,
          current_subtitle: subtitle,
          current_badge: badge,
          aspect: currentProject?.settings?.aspect || '16:9',
        })}
        onApplyResult={handleApplyBrandAgentResult}
        applyLabel="一键填入花字文案"
      />

      {/* Motion Template Picker & Deterministic Overlay Builder (A13-02..09, A13-11) */}
      <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3">
        <div className="flex items-center gap-1.5 font-medium text-[var(--text)]">
          <Layers className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span>品牌动效图层与模板</span>
        </div>

        {templates.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {templates.slice(0, 6).map((tpl) => (
              <button
                key={String(tpl.id)}
                type="button"
                onClick={() => {
                  setOverlayKind(String(tpl.kind || 'title_card'));
                  setAnimation(String(tpl.animation || 'fade_slide_up'));
                  const d = (tpl.defaults || {}) as Record<string, unknown>;
                  if (d.title) setTitle(String(d.title));
                  if (d.subtitle) setSubtitle(String(d.subtitle));
                  if (d.position) setPosition(String(d.position));
                }}
                className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                {String(tpl.name)}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          <select value={overlayKind} onChange={(e) => setOverlayKind(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11.5px]">
            <option value="title_card">电影主标题卡</option>
            <option value="dynamic_text">动态名条文字</option>
            <option value="logo_overlay">精确 Logo 叠加</option>
            <option value="product_showcase">商品卖点动效卡</option>
            <option value="dynamic_chart">动态数据柱状图</option>
            <option value="dynamic_diagram">步骤流程示意图</option>
          </select>
          <select value={animation} onChange={(e) => setAnimation(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11.5px]">
            <option value="fade_slide_up">淡入上滑</option>
            <option value="slide_left">侧滑入场</option>
            <option value="fade_in">平滑淡入淡出</option>
            <option value="zoom_in">缩放焦点入场</option>
          </select>
        </div>

        {overlayKind === 'logo_overlay' ? (
          <select value={position} onChange={(e) => setPosition(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11.5px]">
            <option value="top_right">右上角安全区</option>
            <option value="top_left">左上角安全区</option>
            <option value="bottom_right">右下角安全区</option>
            <option value="bottom_left">左下角安全区</option>
          </select>
        ) : (
          <>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="主标题 / 图表标题"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
            />
            <input
              type="text"
              value={subtitle}
              onChange={(e) => setSubtitle(e.target.value)}
              placeholder="副标题 / 卖点说明"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
            />
          </>
        )}

        {overlayKind === 'product_showcase' && (
          <input
            type="text"
            value={badge}
            onChange={(e) => setBadge(e.target.value)}
            placeholder="角标文案（如：新品首发）"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
          />
        )}
        {overlayKind === 'dynamic_chart' && (
          <input
            type="text"
            value={chartInput}
            onChange={(e) => setChartInput(e.target.value)}
            placeholder="格式：Q1:42, Q2:68, Q3:96"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
          />
        )}
        {overlayKind === 'dynamic_diagram' && (
          <input
            type="text"
            value={stepsInput}
            onChange={(e) => setStepsInput(e.target.value)}
            placeholder="步骤逗号分隔：步骤一, 步骤二, 步骤三"
            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
          />
        )}

        <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
          <span>持续时长 {durationSec} 秒（起点：当前播放头）</span>
          <input
            type="range"
            min={1}
            max={12}
            value={durationSec}
            onChange={(e) => setDurationSec(Number(e.target.value))}
            className="w-24 accent-[var(--accent)]"
          />
        </div>

        <button
          type="button"
          disabled={busy}
          title={busy ? '正在渲染高清透明品牌图层并挂载到 V2 轨道，请稍候…' : '按当前品牌套件与文案生成透明动效图层并自动挂载至 V2 叠加轨'}
          data-testid="brand-mount-v2-btn"
          onClick={handleRenderAndMount}
          className="btn-iris flex w-full items-center justify-center gap-1.5 rounded-xl py-2 text-[12px] font-medium disabled:opacity-50"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>{busy ? '渲染挂载中…' : '生成并添加到 V2 叠加轨'}</span>
        </button>
      </div>
    </div>
  );
};
