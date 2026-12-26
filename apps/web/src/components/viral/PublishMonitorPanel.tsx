import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  ExternalLink,
  Eye,
  Import,
  Loader2,
  Monitor,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  TrendingUp,
} from 'lucide-react';

import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export interface PublishMonitorRecord {
  id: string;
  url: string;
  platform: string;
  video_id: string;
  market: string;
  title: string;
  thumbnail_url?: string | null;
  project_id?: string | null;
  variant_id?: string | null;
  hook_label?: string | null;
  auto_poll: boolean;
  poll_interval_minutes: number;
  created_at: string;
  last_polled_at?: string;
  snapshots?: Array<Record<string, unknown>>;
  analytics?: {
    snapshot_count: number;
    latest_views: number | null;
    latest_likes: number | null;
    latest_comments: number | null;
    latest_shares: number | null;
    engagement_rate_pct: number | null;
    delta_views: number | null;
    views_per_hour: number | null;
    retention_3s_pct: number | null;
    completion_rate_pct: number | null;
    alert_level: string;
    last_checked_at?: string | null;
    metric_status?: string;
    sparkline?: Array<{ t: string; v: number }>;
  };
}

function fmtNum(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n >= 100000000) return `${(n / 100000000).toFixed(2)}亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return n.toLocaleString();
}

const MiniSparkline: React.FC<{ points: Array<{ t: string; v: number }> }> = ({ points }) => {
  if (!points || points.length < 2) {
    return (
      <div className="flex h-10 w-28 items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] text-[10px] text-[var(--muted-dim)]">
        待二次巡检绘曲线
      </div>
    );
  }
  const vals = points.map((p) => p.v);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);
  const w = 112;
  const h = 36;
  const coords = points.map((p, idx) => {
    const x = (idx / Math.max(1, points.length - 1)) * (w - 8) + 4;
    const y = h - 4 - ((p.v - minV) / span) * (h - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="overflow-visible">
      <polyline
        fill="none"
        stroke="var(--accent)"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords.join(' ')}
      />
      {(() => {
        const last = coords[coords.length - 1].split(',');
        return <circle cx={last[0]} cy={last[1]} r="2.6" fill="var(--cinema-mark)" />;
      })()}
    </svg>
  );
};

export const PublishMonitorPanel: React.FC = () => {
  const navigate = useNavigate();
  const { projects, backendOnline, setViralCampaign, setToast } = useStudioStore();
  const [items, setItems] = useState<PublishMonitorRecord[]>([]);
  const [summary, setSummary] = useState<Record<string, number>>({
    total_monitored: 0,
    total_views: 0,
    combined_views_per_hour: 0,
    breakout_count: 0,
    stalled_count: 0,
    needs_manual_count: 0,
  });
  const [ytDlpOk, setYtDlpOk] = useState(false);
  const [urlInput, setUrlInput] = useState('');
  const [market, setMarket] = useState('US');
  const [platformHint, setPlatformHint] = useState('');
  const [hookLabel, setHookLabel] = useState('');
  const [projectId, setProjectId] = useState('');
  const [intervalMin, setIntervalMin] = useState(60);
  const [busyAdd, setBusyAdd] = useState(false);
  const [busyPollAll, setBusyPollAll] = useState(false);
  const [pollingId, setPollingId] = useState<string | null>(null);
  const [editingSnapId, setEditingSnapId] = useState<string | null>(null);
  const [snapViews, setSnapViews] = useState('');
  const [snapLikes, setSnapLikes] = useState('');
  const [snapRet3, setSnapRet3] = useState('');
  const [snapComp, setSnapComp] = useState('');
  const [growthBusyId, setGrowthBusyId] = useState<string | null>(null);
  const [growthReviews, setGrowthReviews] = useState<
    Record<string, { summary: string; suggestions: string[]; mode: string; title: string }>
  >({});

  const loadList = async () => {
    if (!backendOnline) return;
    try {
      const res = await narralumeApi.listPublishMonitors();
      setItems((res.items || []) as unknown as PublishMonitorRecord[]);
      if (res.summary) setSummary(res.summary);
      setYtDlpOk(Boolean(res.yt_dlp_available));
    } catch (err) {
      setToast(`加载发布监控清单失败：${formatApiError(err)}`, 'error');
    }
  };

  useEffect(() => {
    void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline]);

  const handleAddMonitor = async () => {
    const cleanUrl = urlInput.trim();
    if (!cleanUrl) {
      setToast('请粘贴 YouTube / Shorts / 抖音 / TikTok / B站 / Reels / Vimeo 发布链接');
      return;
    }
    if (!backendOnline) {
      setToast('请先启动主控服务后再添加全网播放监控');
      return;
    }
    setBusyAdd(true);
    try {
      const created = (await narralumeApi.createPublishMonitor({
        url: cleanUrl,
        platform: platformHint || undefined,
        market,
        project_id: projectId || undefined,
        hook_label: hookLabel.trim() || undefined,
        auto_poll: intervalMin > 0,
        poll_interval_minutes: intervalMin > 0 ? intervalMin : 60,
      })) as unknown as PublishMonitorRecord;
      setUrlInput('');
      setHookLabel('');
      await loadList();
      const gotV = created?.analytics?.latest_views;
      setToast(
        gotV !== null && gotV !== undefined
          ? `已接入监控并实测读取到 ${fmtNum(gotV)} 播放`
          : '已加入播放监察清单（若该平台未公开播放量，可随时点击「补录完播/留存」或导入后台 CSV）',
      );
    } catch (err) {
      setToast(`添加监控失败：${formatApiError(err)}`);
    } finally {
      setBusyAdd(false);
    }
  };

  const handlePollSingle = async (id: string) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法巡检公开播放数据', 'warning');
      return;
    }
    setPollingId(id);
    try {
      await narralumeApi.pollPublishMonitor(id);
      await loadList();
      setToast('已刷新该作品最新公开播放与互动数据', 'success');
    } catch (err) {
      setToast(`巡检失败：${formatApiError(err)}`, 'error');
    } finally {
      setPollingId(null);
    }
  };

  const handlePollAll = async () => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法执行全量巡检', 'warning');
      return;
    }
    if (busyPollAll) return;
    setBusyPollAll(true);
    try {
      const res = await narralumeApi.pollAllPublishMonitors();
      setItems((res.items || []) as unknown as PublishMonitorRecord[]);
      if (res.summary) setSummary(res.summary);
      setToast(`已完成全量巡检（更新 ${res.polled_count} 条在监视频）`, 'success');
    } catch (err) {
      setToast(`全量巡检失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusyPollAll(false);
    }
  };

  const handleSaveSnapshot = async (id: string) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法保存创作者后台快照', 'warning');
      return;
    }
    if (!snapViews.trim() && !snapLikes.trim() && !snapRet3.trim() && !snapComp.trim()) {
      setToast('请至少填写一项播放量、点赞、3 秒留存或完播率数据后再保存', 'warning');
      return;
    }
    try {
      await narralumeApi.recordPublishMonitorSnapshot(id, {
        views: snapViews.trim() ? Number(snapViews) : undefined,
        likes: snapLikes.trim() ? Number(snapLikes) : undefined,
        retention_3s_pct: snapRet3.trim() ? Number(snapRet3) : undefined,
        completion_rate_pct: snapComp.trim() ? Number(snapComp) : undefined,
      });
      setEditingSnapId(null);
      setSnapViews('');
      setSnapLikes('');
      setSnapRet3('');
      setSnapComp('');
      await loadList();
      setToast('已写入创作者后台播放/留存/完播快照并更新趋势曲线', 'success');
    } catch (err) {
      setToast(`保存快照失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleCsvImport = async (file: File) => {
    if (!backendOnline) {
      setToast('主控服务未连接，启动主控后可导入创作者后台报表', 'warning');
      return;
    }
    try {
      const text = await file.text();
      const rows: Array<Record<string, unknown>> = [];
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(text);
        const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
        for (const r of arr) if (r && typeof r === 'object') rows.push(r as Record<string, unknown>);
      } else {
        const lines = text.split(/\r?\n/).filter((l) => l.trim());
        const headers = (lines[0] || '').split(',').map((h) => h.trim().toLowerCase());
        for (const line of lines.slice(1, 201)) {
          const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
          const rec: Record<string, string> = {};
          headers.forEach((h, i) => {
            rec[h] = cols[i] || '';
          });
          rows.push({
            url: rec.url || rec.link || rec.video_url || rec.publish_id || '',
            title: rec.title || rec.video_title || rec['视频标题'] || '',
            platform: rec.platform || rec['平台'] || '',
            market: rec.market || rec['地区'] || market,
            views: rec.views || rec.view_count || rec['播放量'] || '',
            likes: rec.likes || rec['点赞'] || '',
            comments: rec.comments || rec['评论'] || '',
            shares: rec.shares || rec['分享'] || '',
            retention_3s_pct: rec.retention_3s_pct || rec.retention_3s || rec['3秒留存'] || '',
            completion_rate_pct: rec.completion_rate_pct || rec.completion_rate || rec['完播率'] || '',
          });
        }
      }
      const res = await narralumeApi.importPublishMonitorsCsv(rows);
      setItems((res.items || []) as unknown as PublishMonitorRecord[]);
      if (res.summary) setSummary(res.summary);
      setToast(`已导入 ${res.imported_count} 条创作者后台表现报表`);
    } catch (err) {
      setToast(`导入报表失败：${formatApiError(err)}`);
    }
  };

  const alertBadge = (lvl: string) => {
    if (lvl === 'breakout') {
      return { text: '起量爆款', cls: 'bg-[var(--cinema-mark)]/15 text-[var(--cinema-mark)] border-[var(--cinema-mark)]/40' };
    }
    if (lvl === 'stalled') {
      return { text: '增速停滞预警', cls: 'bg-[var(--warning)]/15 text-[var(--warning)] border-[var(--warning)]/40' };
    }
    if (lvl === 'needs_manual_stats') {
      return { text: '待补录后台数据', cls: 'bg-[var(--surface-raised)] text-[var(--muted)] border-[var(--border)]' };
    }
    if (lvl === 'steady') {
      return { text: '稳步增长中', cls: 'bg-[var(--success)]/15 text-[var(--success)] border-[var(--success)]/40' };
    }
    return { text: '首轮追踪中', cls: 'bg-[var(--accent-soft)] text-[var(--text)] border-[var(--border)]' };
  };

  const handleLearnFromPublishItem = async (item: PublishMonitorRecord) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法呼叫发布增长复盘官', 'warning');
      return;
    }
    const an = item.analytics;
    setGrowthBusyId(item.id);
    try {
      const res = await narralumeApi.workstationAssistAgent({
        role: 'performance_growth_analyst',
        station: 'publish-monitor',
        project_id: item.project_id || projects[0]?.id,
        prompt: `请基于以下已发布视频的真实数据给出配方复盘结论、胜率因子归因与下一轮开场钩子/节奏优化动作：作品《${item.title}》，平台 ${item.platform}（${item.market}），开场钩子：${item.hook_label || '未标注'}，当前播放 ${an?.latest_views ?? '未公开'}，小时增速 ${an?.views_per_hour ?? '暂无'}/h，3秒留存 ${an?.retention_3s_pct ?? '暂无'}%，完播率 ${an?.completion_rate_pct ?? '暂无'}%，状态：${an?.alert_level || 'tracking'}。`,
        context: {
          monitor_id: item.id,
          title: item.title,
          platform: item.platform,
          market: item.market,
          hook_label: item.hook_label,
          analytics: an || {},
        },
      });
      setGrowthReviews((prev) => ({
        ...prev,
        [item.id]: {
          summary: res.summary || '已完成本作品数据复盘与下一轮配方建议',
          suggestions: Array.isArray(res.suggestions) ? res.suggestions : [],
          mode: res.mode,
          title: res.agent_title || '发布回流与配方迭代复盘专家',
        },
      }));
      setViralCampaign({
        projectId: item.project_id || projects[0]?.id || '',
        targetMarket: item.market || 'US',
      });
      setToast(
        res.mode === 'live_llm'
          ? `已由【${res.agent_title || '增长复盘官'}】生成回流复盘与下一轮配方建议`
          : '已生成基础复盘结构指引（连接外接 AI 大脑后可解锁深度数据归因）',
        res.mode === 'live_llm' ? 'success' : 'warning',
      );
    } catch (err) {
      setToast(`回流复盘分析失败：${formatApiError(err)}`, 'error');
    } finally {
      setGrowthBusyId(null);
    }
  };

  return (
    <div data-testid="publish-monitor-panel" className="space-y-5">
      <WorkstationAgentStrip
        compact
        station="publish-monitor"
        projectId={projectId || projects[0]?.id}
        agents={[
          {
            role: 'performance_growth_analyst',
            label: '发布复盘分析师',
            actionLabel: '全盘数据复盘与迭代建议',
            hint: '综合分析全部在监视频的播放增速、3 秒留存与完播率，提炼下一轮爆款配方权重',
          },
        ]}
        buildPrompt={() => {
          const briefRows = items
            .slice(0, 6)
            .map(
              (it) =>
                `《${it.title}》(${it.platform}/${it.market}, 播放:${it.analytics?.latest_views ?? '待补录'}, 3s留存:${it.analytics?.retention_3s_pct ?? '-'}%, 完播:${it.analytics?.completion_rate_pct ?? '-'}%)`,
            )
            .join('；');
          return `当前在监发布作品共 ${summary.total_monitored || items.length} 条，总播放 ${summary.total_views || 0}，起量爆款 ${summary.breakout_count || 0} 条，停滞预警 ${summary.stalled_count || 0} 条。明细：${briefRows || '尚未录入具体作品'}。请给出跨平台胜率因子总结与下一批 A/B 开场钩子实验建议。`;
        }}
        buildContext={() => ({ summary, monitored_count: items.length })}
      />

      {/* Compact Single-Row Quick Add Bar + Collapsible Advanced Binding Options */}
      <section className="surface-card space-y-2.5 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            data-testid="monitor-url-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !busyAdd) {
                e.preventDefault();
                void handleAddMonitor();
              }
            }}
            placeholder="粘贴已发布视频链接（YouTube / Shorts / 抖音 / TikTok / B站 / Reels / Vimeo）…"
            className="min-w-[240px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[13px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            data-testid="monitor-add-btn"
            disabled={busyAdd}
            onClick={handleAddMonitor}
            className="btn-iris flex shrink-0 items-center justify-center gap-1.5 rounded-full px-5 py-2 text-[12.5px] font-semibold disabled:opacity-60"
          >
            {busyAdd ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />}
            <span>{busyAdd ? '拉取中…' : '添加监控'}</span>
          </button>
          <button
            type="button"
            data-testid="monitor-poll-all-btn"
            disabled={busyPollAll || items.length === 0}
            title={
              items.length === 0
                ? '请先添加至少一条已发布视频链接后再执行全量巡检'
                : busyPollAll
                  ? '正在全量巡检，请稍候'
                  : '立即巡检全部在监视频的最新播放与互动指标'
            }
            onClick={handlePollAll}
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${busyPollAll ? 'animate-spin' : ''}`} />
            <span>{busyPollAll ? '巡检中…' : '立即巡检全部'}</span>
          </button>
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]">
            <Import className="h-3.5 w-3.5" />
            <span>导入 CSV</span>
            <input
              type="file"
              accept=".csv,.json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleCsvImport(f);
                e.currentTarget.value = '';
              }}
            />
          </label>
          <button
            type="button"
            data-testid="monitor-open-wall-btn"
            onClick={() => navigate('/wall?view=monitor')}
            className="flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
          >
            <Monitor className="h-3.5 w-3.5" />
            <span>大屏模式</span>
          </button>
        </div>

        <details className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-3.5 py-2 text-[12px]">
          <summary className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-2 text-[var(--muted)] hover:text-[var(--text)]">
            <span className="font-medium text-[var(--text)]">高级绑定选项（地区 · 平台 · 巡检频率 · 关联工程与开场钩子）</span>
            <span className="text-[11px] text-[var(--muted)]">
              {market} · {platformHint || '自动识别平台'} ·{' '}
              {intervalMin === 0 ? '仅手动' : intervalMin >= 1440 ? '每 24h' : `每 ${Math.round(intervalMin / 60)}h`}
              {projectId ? ' · 已绑工程' : ''}
            </span>
          </summary>
          <div className="mt-3 space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <select
                value={market}
                onChange={(e) => setMarket(e.target.value)}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
              >
                <option value="US">北美 US</option>
                <option value="CN">国内 CN</option>
                <option value="JP">日本 JP</option>
                <option value="KR">韩国 KR</option>
                <option value="EU">欧洲 EU</option>
                <option value="SEA">东南亚 SEA</option>
              </select>
              <select
                value={platformHint}
                onChange={(e) => setPlatformHint(e.target.value)}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
              >
                <option value="">自动识别平台</option>
                <option value="YouTube">YouTube</option>
                <option value="YouTube Shorts">YouTube Shorts</option>
                <option value="抖音">抖音</option>
                <option value="TikTok">TikTok</option>
                <option value="Bilibili">Bilibili</option>
                <option value="Instagram Reels">Instagram Reels</option>
                <option value="小红书">小红书</option>
              </select>
              <select
                value={intervalMin}
                onChange={(e) => setIntervalMin(Number(e.target.value))}
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
              >
                <option value={60}>每 1 小时自动巡检</option>
                <option value={360}>每 6 小时自动巡检</option>
                <option value={1440}>每 24 小时巡检</option>
                <option value={0}>仅手动巡检</option>
              </select>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <select
                value={projectId}
                onChange={(e) => setProjectId(e.target.value)}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
              >
                <option value="">可选：关联叙光工程（便于回溯分镜与爆款配方）</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={hookLabel}
                onChange={(e) => setHookLabel(e.target.value)}
                placeholder="可选：标记所用开场钩子/变体（如：V01 视觉悬念开场）"
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
              />
            </div>
          </div>
        </details>
      </section>

      {/* Monitored Video Feed — Promoted Above the Fold */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[14.5px] font-semibold text-[var(--text)]">
              在监视频列表 ({summary.total_monitored || items.length})
            </span>
            <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
              {ytDlpOk ? '多平台公开播放量自动巡检就绪' : '公开接口就绪 · 支持 CSV 导入完播与留存'}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--muted)]">
            <span>
              累计播放 <strong className="timecode text-[var(--text)]">{fmtNum(summary.total_views || 0)}</strong>
            </span>
            <span>
              小时增速{' '}
              <strong className="timecode text-[var(--success)]">
                +{fmtNum(Math.round(summary.combined_views_per_hour || 0))}/h
              </strong>
            </span>
            <span>
              起量 <strong className="timecode text-[var(--cinema-mark)]">{summary.breakout_count || 0}</strong> / 停滞{' '}
              <strong className="timecode text-[var(--warning)]">{summary.stalled_count || 0}</strong>
            </span>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="surface-card flex flex-col items-center justify-center gap-2.5 py-12 text-center">
            <Eye className="h-8 w-8 text-[var(--muted)]" />
            <div className="text-[15px] font-semibold text-[var(--text)]">尚未添加发布监控视频</div>
            <p className="max-w-lg text-[12.5px] leading-relaxed text-[var(--muted)]">
              将你上传到 YouTube、抖音、TikTok、B 站或 Reels 的作品链接粘贴到上方单行输入框，系统即可持续跟踪播放量曲线、小时增速、互动率与完播表现。
            </p>
          </div>
        ) : (
          <div className="space-y-3">
          {items.map((item) => {
            const an = item.analytics;
            const badge = alertBadge(an?.alert_level || 'tracking');
            const latestSnap = item.snapshots?.[item.snapshots.length - 1];
            const latestNote = latestSnap ? String(latestSnap.note || '') : '';
            const isEditing = editingSnapId === item.id;
            return (
              <article key={item.id} data-testid="publish-monitor-card" className="surface-card space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  {/* Left: Cover + Title + Platform/Market Badges */}
                  <div className="flex min-w-0 flex-1 items-center gap-3.5">
                    <div className="cinema-monitor h-16 w-28 shrink-0 overflow-hidden rounded-xl">
                      {item.thumbnail_url ? (
                        <img src={item.thumbnail_url} alt={item.title} referrerPolicy="no-referrer" className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-[11px] font-medium text-white/55">
                          {item.platform}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[10.5px] font-semibold text-[var(--on-accent)]">
                          {item.platform}
                        </span>
                        <span className="timecode rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--muted)]">
                          {item.market}
                        </span>
                        <span className={`rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium ${badge.cls}`}>
                          {badge.text}
                        </span>
                        {item.hook_label && (
                          <span className="rounded-full bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                            {item.hook_label}
                          </span>
                        )}
                      </div>
                      <h3 className="mt-1 truncate text-[14.5px] font-semibold text-[var(--text)]" title={item.title}>
                        {item.title}
                      </h3>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted-dim)]">
                        <span>快照 {an?.snapshot_count || 1} 次</span>
                        {an?.last_checked_at && <span>· 最近巡检 {an.last_checked_at.slice(0, 16).replace('T', ' ')} UTC</span>}
                        {latestNote && <span className="truncate">· {latestNote}</span>}
                      </div>
                    </div>
                  </div>

                  {/* Middle: Tabular Live Metrics + SVG Growth Sparkline */}
                  <div className="flex flex-wrap items-center gap-4">
                    <div className="grid grid-cols-4 gap-3 text-center">
                      <div>
                        <div className="text-[10.5px] text-[var(--muted)]">播放量</div>
                        <div className="timecode text-[15px] font-semibold text-[var(--text)]">{fmtNum(an?.latest_views)}</div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--muted)]">小时增速</div>
                        <div className="timecode text-[14px] font-semibold text-[var(--success)]">
                          {an?.views_per_hour !== null && an?.views_per_hour !== undefined ? `+${fmtNum(Math.round(an.views_per_hour))}/h` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--muted)]">3秒留存</div>
                        <div className="timecode text-[14px] font-semibold text-[var(--text)]">
                          {an?.retention_3s_pct !== null && an?.retention_3s_pct !== undefined ? `${an.retention_3s_pct}%` : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10.5px] text-[var(--muted)]">完播率</div>
                        <div className="timecode text-[14px] font-semibold text-[var(--text)]">
                          {an?.completion_rate_pct !== null && an?.completion_rate_pct !== undefined ? `${an.completion_rate_pct}%` : '—'}
                        </div>
                      </div>
                    </div>
                    <MiniSparkline points={an?.sparkline || []} />
                  </div>

                  {/* Right: Actions */}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={pollingId === item.id}
                      onClick={() => void handlePollSingle(item.id)}
                      className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${pollingId === item.id ? 'animate-spin' : ''}`} />
                      <span>立即巡检</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingSnapId(isEditing ? null : item.id)}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      补录完播/留存
                    </button>
                    {item.url.startsWith('http') && (
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        title="打开原视频页面"
                        className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                    <button
                      type="button"
                      title="停止监控并移除"
                      onClick={async () => {
                        try {
                          await narralumeApi.deletePublishMonitor(item.id);
                          await loadList();
                          setToast('已移出浏览量监察清单并刷新汇总数据');
                        } catch (err) {
                          setToast(`移出监控失败：${formatApiError(err)}`);
                        }
                      }}
                      className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--error)]/10 hover:text-[var(--error)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {/* Inline Creator Studio Private Metrics Supplement (Completion Rate / 3s Retention) */}
                {isEditing && (
                  <div className="grid grid-cols-2 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/70 p-3 sm:grid-cols-5">
                    <input
                      type="number"
                      value={snapViews}
                      onChange={(e) => setSnapViews(e.target.value)}
                      placeholder="最新播放量（选填）"
                      className="timecode rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
                    />
                    <input
                      type="number"
                      value={snapLikes}
                      onChange={(e) => setSnapLikes(e.target.value)}
                      placeholder="最新点赞数（选填）"
                      className="timecode rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
                    />
                    <input
                      type="number"
                      step="0.1"
                      value={snapRet3}
                      onChange={(e) => setSnapRet3(e.target.value)}
                      placeholder="3 秒留存 %（如 68）"
                      className="timecode rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
                    />
                    <input
                      type="number"
                      step="0.1"
                      value={snapComp}
                      onChange={(e) => setSnapComp(e.target.value)}
                      placeholder="完播率 %（如 45）"
                      className="timecode rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px]"
                    />
                    <button
                      type="button"
                      onClick={() => void handleSaveSnapshot(item.id)}
                      className="btn-iris rounded-lg px-3 py-1.5 text-[12px] font-medium"
                    >
                      保存快照
                    </button>
                  </div>
                )}

                {/* Loop-Closing Commercial Growth Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px]">
                  <span className="text-[var(--muted-dim)]">数据驱动下一轮创作：</span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const targetPid = item.project_id || projects[0]?.id || '';
                        setViralCampaign({
                          projectId: targetPid,
                          targetMarket: item.market || 'US',
                        });
                        setToast(`已将《${item.title.slice(0, 16)}》带入跨市场量产页准备多语复制出海`);
                        navigate('/viral?view=adapt');
                      }}
                      className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      爆款复制出海 →
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const targetPid = item.project_id || projects[0]?.id;
                        if (targetPid) {
                          setToast('正在进入 AI 导演模式更换前 3 秒开场钩子重拍');
                          navigate(`/projects/${targetPid}/assisted`);
                        } else {
                          navigate('/projects');
                        }
                      }}
                      className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      换开场钩子重拍
                    </button>
                    <button
                      type="button"
                      data-testid={`monitor-growth-learn-btn-${item.id}`}
                      disabled={growthBusyId === item.id}
                      title={
                        growthBusyId === item.id
                          ? '正在调用发布增长复盘专家生成迭代建议…'
                          : '调用发布增长复盘专家分析该作品数据并生成下一轮配方迭代建议'
                      }
                      onClick={() => void handleLearnFromPublishItem(item)}
                      className="flex items-center gap-1 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 px-2.5 py-0.5 font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                    >
                      {growthBusyId === item.id ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                      )}
                      <span>{growthBusyId === item.id ? 'AI 复盘分析中…' : '回流配方学习'}</span>
                    </button>
                  </div>
                </div>

                {growthReviews[item.id] && (
                  <div
                    data-testid={`monitor-growth-review-${item.id}`}
                    className="space-y-1.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/25 p-3 text-[12px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--text)]">
                        【{growthReviews[item.id].title}】回流迭代复盘
                      </span>
                      <button
                        type="button"
                        onClick={() => navigate('/viral?view=adapt')}
                        className="rounded-full border border-[var(--accent)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                      >
                        带着结论去改编复投 →
                      </button>
                    </div>
                    <p className="leading-relaxed text-[var(--text)]">{growthReviews[item.id].summary}</p>
                    {growthReviews[item.id].suggestions.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-[var(--muted)]">
                        {growthReviews[item.id].suggestions.slice(0, 4).map((sg, idx) => (
                          <li key={idx}>{sg}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {an?.alert_level === 'needs_manual_stats' && (
                  <div className="flex items-center gap-2 rounded-xl bg-[var(--surface-raised)]/80 px-3 py-2 text-[11.5px] text-[var(--muted)]">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                    <span>
                      该平台公开页面未直接返回播放量（受平台登录或风控限制）；可点击右侧「补录完播/留存」或从创作者后台导出 CSV 一键同步，系统绝不伪造数据。
                    </span>
                  </div>
                )}
              </article>
            );
          })}
          </div>
        )}
      </section>

      {/* Commercial KPI Summary Strip (Below Feed so Monitored Video Cards Lead Above the Fold) */}
      <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
        <div className="surface-card p-3.5">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--muted)]">
            <span>全网在监作品</span>
            <Eye className="h-3.5 w-3.5" />
          </div>
          <div className="timecode mt-1 text-[22px] font-semibold text-[var(--text)]">{summary.total_monitored || 0}</div>
          <div className="mt-0.5 text-[11px] text-[var(--muted-dim)]">
            {ytDlpOk ? '多平台公开播放量与留存监测已就绪' : '公开接口监测就绪 · 支持导入创作者后台报表'}
          </div>
        </div>
        <div className="surface-card p-3.5">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--muted)]">
            <span>实测累计播放量</span>
            <TrendingUp className="h-3.5 w-3.5 text-[var(--success)]" />
          </div>
          <div className="timecode mt-1 text-[22px] font-semibold text-[var(--text)]">{fmtNum(summary.total_views || 0)}</div>
          <div className="mt-0.5 text-[11px] text-[var(--muted-dim)]">仅计入实测公开接口与创作者后台真实快照</div>
        </div>
        <div className="surface-card p-3.5">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--muted)]">
            <span>当前合计小时增速</span>
            <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
          </div>
          <div className="timecode mt-1 text-[22px] font-semibold text-[var(--text)]">
            +{fmtNum(Math.round(summary.combined_views_per_hour || 0))}/h
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--muted-dim)]">后台定时自动巡检计算真实起量速度</div>
        </div>
        <div className="surface-card p-3.5">
          <div className="flex items-center justify-between text-[11.5px] text-[var(--muted)]">
            <span>爆款起量 / 停滞预警</span>
            <TrendingUp className="h-3.5 w-3.5 text-[var(--accent)]" />
          </div>
          <div className="timecode mt-1 flex items-baseline gap-2 text-[22px] font-semibold">
            <span className="text-[var(--cinema-mark)]">{summary.breakout_count || 0}</span>
            <span className="text-[13px] font-normal text-[var(--muted-dim)]">/</span>
            <span className="text-[var(--warning)]">{summary.stalled_count || 0}</span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--muted-dim)]">发现低起量作品及时切换开场钩子复投</div>
        </div>
      </div>
    </div>
  );
};
