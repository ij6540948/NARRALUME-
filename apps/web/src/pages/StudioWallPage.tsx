import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  ArrowLeft,
  Cpu,
  Eye,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  TrendingUp,
  Zap,
} from 'lucide-react';

import { BrandLogo } from '@/components/BrandLogo';
import { narralumeApi } from '@/lib/api';
import type { PublishMonitorRecord } from '@/components/viral/PublishMonitorPanel';

function fmtCompact(n: number | null | undefined): string {
  if (n === null || n === undefined) return '—';
  if (n >= 100000000) return `${(n / 100000000).toFixed(2)}亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
  return n.toLocaleString();
}

const WallSparkline: React.FC<{ points: Array<{ t: string; v: number }> }> = ({ points }) => {
  if (!points || points.length < 2) {
    return <span className="text-[11px] text-white/35">等待下轮采样</span>;
  }
  const vals = points.map((p) => p.v);
  const minV = Math.min(...vals);
  const maxV = Math.max(...vals);
  const span = Math.max(1, maxV - minV);
  const w = 136;
  const h = 40;
  const coords = points.map((p, idx) => {
    const x = (idx / Math.max(1, points.length - 1)) * (w - 8) + 4;
    const y = h - 4 - ((p.v - minV) / span) * (h - 8);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const last = coords[coords.length - 1].split(',');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="overflow-visible">
      <polyline
        fill="none"
        stroke="#F4F3EF"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={coords.join(' ')}
      />
      <circle cx={last[0]} cy={last[1]} r="3" fill="#E05A3F" />
    </svg>
  );
};

/**
 * Dedicated Full-Screen Multi-Monitor Studio Operations Wall (/wall)
 * Engineered specifically for commercial studios dedicating a 2nd/3rd monitor or iPad stand to live telemetry:
 *  - Panoramic Command (GPU Cluster + Live Render Queue + Global Publish Viewership)
 *  - Global Publish Viewership Monitor Wall (YouTube / Shorts / Douyin / TikTok / Bilibili / Reels)
 *  - GPU Cluster & Active Jobs Wall (6×50xx Video Pool + Aux Pool + Thermal/VRAM Telemetry)
 */
const WALL_CACHE_KEY = 'narralume_wall_snapshot_v1';

interface WallSnapshotCache {
  workers?: Array<Record<string, unknown>>;
  jobs?: Array<Record<string, unknown>>;
  monitors?: PublishMonitorRecord[];
  monitorSummary?: Record<string, number>;
  lanUrl?: string;
}

function readWallCache(): WallSnapshotCache {
  try {
    const raw = typeof window !== 'undefined' ? window.sessionStorage.getItem(WALL_CACHE_KEY) : null;
    if (raw) return JSON.parse(raw) as WallSnapshotCache;
  } catch {
    // ignore cache errors
  }
  return {};
}

export const StudioWallPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const qView = searchParams.get('view');
  const view: 'all' | 'monitor' | 'cluster' =
    qView === 'monitor' || qView === 'cluster' ? qView : 'all';
  const setView = (next: 'all' | 'monitor' | 'cluster') => {
    setSearchParams({ view: next }, { replace: true });
  };

  const initialCache = React.useMemo(() => readWallCache(), []);
  const hasCachedData = Boolean(
    (initialCache.workers && initialCache.workers.length > 0) ||
      (initialCache.jobs && initialCache.jobs.length > 0) ||
      (initialCache.monitors && initialCache.monitors.length > 0),
  );

  const [refreshSec, setRefreshSec] = useState(30);
  const [clock, setClock] = useState(() => new Date().toLocaleTimeString('zh-CN', { hour12: false }));
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [loadedOnce, setLoadedOnce] = useState(hasCachedData);
  const [workers, setWorkers] = useState<Array<Record<string, unknown>>>(() => initialCache.workers || []);
  const [jobs, setJobs] = useState<Array<Record<string, unknown>>>(() => initialCache.jobs || []);
  const [monitors, setMonitors] = useState<PublishMonitorRecord[]>(() => initialCache.monitors || []);
  const [monitorSummary, setMonitorSummary] = useState<Record<string, number>>(() => initialCache.monitorSummary || {});
  const [lanUrl, setLanUrl] = useState<string>(() => initialCache.lanUrl || '');
  const [failedSources, setFailedSources] = useState<string[]>([]);
  const [lastOkAt, setLastOkAt] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    const failed: string[] = [];
    const mark = <T,>(label: string, fallback: T) => () => {
      failed.push(label);
      return fallback;
    };
    try {
      const [cl, jb, mn, hl] = await Promise.all([
        narralumeApi.getCluster().catch(mark('算力集群', null)),
        narralumeApi.listJobs().catch(mark('渲染队列', null)),
        narralumeApi.listPublishMonitors().catch(mark('发布监察', null)),
        narralumeApi.getHealth().catch(mark('主控健康', null)),
      ]);
      // Keep last-known-good data when a source fails instead of pretending "0 / all normal"
      const nextWorkers = cl ? (((cl as Record<string, unknown>).workers as Array<Record<string, unknown>>) || []) : undefined;
      const nextJobs = jb ? (((jb as Record<string, unknown>).items as Array<Record<string, unknown>>) || []) : undefined;
      const nextMonitors = mn ? (((mn as Record<string, unknown>).items as PublishMonitorRecord[]) || []) : undefined;
      const nextSummary = mn ? (((mn as Record<string, unknown>).summary as Record<string, number>) || {}) : undefined;
      const primaryLan = ((hl as Record<string, unknown> | null)?.lan_access as { primary_url?: string } | undefined)?.primary_url;

      if (nextWorkers !== undefined) setWorkers(nextWorkers);
      if (nextJobs !== undefined) setJobs(nextJobs);
      if (nextMonitors !== undefined) setMonitors(nextMonitors);
      if (nextSummary !== undefined) setMonitorSummary(nextSummary);
      if (primaryLan) setLanUrl(primaryLan);
      setFailedSources(failed);
      if (failed.length === 0) {
        setLastOkAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
        try {
          if (typeof window !== 'undefined') {
            window.sessionStorage.setItem(
              WALL_CACHE_KEY,
              JSON.stringify({
                workers: nextWorkers,
                jobs: nextJobs,
                monitors: nextMonitors,
                monitorSummary: nextSummary,
                lanUrl: primaryLan || undefined,
              }),
            );
          }
        } catch {
          // ignore storage quota errors
        }
      }
    } finally {
      setRefreshing(false);
      setLoadedOnce(true);
    }
  }, []);

  // Immediate first-paint hydration on mount (decoupled from interval reconfiguration)
  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useEffect(() => {
    const t = window.setInterval(() => {
      void loadAll();
    }, refreshSec * 1000);
    return () => window.clearInterval(t);
  }, [refreshSec, loadAll]);

  useEffect(() => {
    const t = window.setInterval(() => {
      setClock(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    }, 1000);
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('fullscreenchange', onFs);
    };
  }, []);

  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  };

  const activeJobs = jobs.filter((j) =>
    ['queued', 'running', 'leased', 'waiting_device', 'dispatched'].includes(String(j.state || '').toLowerCase()),
  );
  const completedJobs = jobs.filter((j) => String(j.state || '').toLowerCase() === 'succeeded');
  const onlineWorkers = workers.filter((w) => String(w.health || '').toLowerCase() === 'online');

  return (
    <div
      data-testid="studio-ops-wall"
      className="flex min-h-screen w-full flex-col bg-[#0A0A09] text-[#F4F3EF] selection:bg-white selection:text-black"
    >
      {/* Broadcast Control Room Minimal Single-Row Top Header */}
      <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/10 bg-[#111110]/90 px-4 py-2.5 backdrop-blur-xl xl:flex-nowrap xl:px-5">
        <div className="flex shrink-0 items-center gap-3">
          <button
            type="button"
            onClick={() => navigate('/')}
            className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-white/14 bg-white/[0.06] px-3 py-1 text-[12px] text-white/80 transition hover:border-white/35 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>返回工作台</span>
          </button>
          <BrandLogo inverted />
          <span className="hidden h-4 w-px bg-white/14 2xl:inline-block" />
          <div className="hidden items-center gap-2 2xl:flex">
            <span className="h-2 w-2 animate-pulse rounded-full bg-[#E05A3F]" />
            <span className="whitespace-nowrap text-[11.5px] font-semibold tracking-[0.12em] text-white/85 uppercase">
              专业副屏监看
            </span>
          </div>
        </div>

        {/* Dedicated Display Mode Switcher */}
        <div className="flex items-center gap-1 rounded-full border border-white/12 bg-white/[0.05] p-0.5 text-[12px]">
          {(
            [
              { id: 'all', label: '全景指挥屏', icon: Monitor },
              { id: 'monitor', label: '全网浏览量屏', icon: Eye },
              { id: 'cluster', label: 'GPU 算力与队列屏', icon: Cpu },
            ] as const
          ).map((m) => {
            const Icon = m.icon;
            const act = view === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setView(m.id)}
                className={`flex items-center gap-1.5 rounded-full px-3.5 py-1 font-medium transition ${
                  act ? 'bg-white text-[#0D0D0C]' : 'text-white/65 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{m.label}</span>
              </button>
            );
          })}
        </div>

        {/* Right Broadcast Clock + Auto-Refresh + Fullscreen */}
        <div className="flex items-center gap-2.5 text-[12px]">
          {lanUrl && (
            <span className="timecode hidden rounded-full border border-white/12 bg-white/[0.04] px-2.5 py-1 text-[11px] text-white/65 2xl:inline">
              LAN: {lanUrl}/wall
            </span>
          )}
          <select
            value={refreshSec}
            onChange={(e) => setRefreshSec(Number(e.target.value))}
            className="rounded-full border border-white/14 bg-[#161615] px-2.5 py-1 text-[11.5px] text-white/85"
          >
            <option value={15}>每 15 秒刷新</option>
            <option value={30}>每 30 秒刷新</option>
            <option value={60}>每 60 秒刷新</option>
          </select>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="flex h-8 w-8 items-center justify-center rounded-full border border-white/14 bg-white/[0.06] text-white/80 hover:border-white/35 hover:text-white"
            title="立即刷新"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="flex items-center gap-1.5 rounded-full bg-white px-3.5 py-1 font-semibold text-[#0D0D0C] transition hover:bg-[#EAE7DF]"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span>{isFullscreen ? '退出全屏' : '全屏上墙'}</span>
          </button>
          <span className="timecode min-w-[74px] text-right text-[15px] font-semibold tracking-wider text-white">
            {clock}
          </span>
        </div>
      </header>

      {/* Main Broadcast Wall Grid */}
      <main className="mx-auto flex w-full max-w-[1920px] flex-1 flex-col gap-5 p-5 md:p-7">
        {failedSources.length > 0 && (
          <div
            role="alert"
            data-testid="wall-source-failure"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-400/40 bg-rose-500/10 px-5 py-3 text-[13px] text-rose-100"
          >
            <span>
              数据源连接失败：{failedSources.join('、')}。下方对应区域为上次成功刷新的数据{lastOkAt ? `（${lastOkAt}）` : '（尚无成功记录）'}，并非“全部正常/0 任务”。
            </span>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="rounded-full border border-rose-300/50 px-3 py-1 text-[12px] font-medium text-rose-50 hover:bg-rose-400/20"
            >
              立即重试
            </button>
          </div>
        )}
        {/* Global Live Telemetry Strip */}
        <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="rounded-2xl border border-white/10 bg-[#141413] p-5">
            <div className="flex items-center justify-between text-[11.5px] tracking-wider text-white/55 uppercase">
              <span>ONLINE GPUS · 在线算力</span>
              <Cpu className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="timecode mt-2 text-[34px] font-semibold leading-none text-white">
              {!loadedOnce ? '—' : onlineWorkers.length}
              <span className="ml-2 text-[14px] font-normal text-white/45">
                {!loadedOnce ? '读取中…' : `/ ${Math.max(1, workers.length)} 节点`}
              </span>
            </div>
            <div className="mt-2 truncate text-[12px] text-emerald-300/90">
              {!loadedOnce
                ? '正在同步本机与局域网算力状态…'
                : onlineWorkers[0]
                  ? String(onlineWorkers[0].gpu_name || 'GPU 在线')
                  : '等待算力节点注册'}
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#141413] p-5">
            <div className="flex items-center justify-between text-[11.5px] tracking-wider text-white/55 uppercase">
              <span>RENDER QUEUE · 生产队列</span>
              <Activity className="h-4 w-4 text-white/75" />
            </div>
            <div className="timecode mt-2 text-[34px] font-semibold leading-none text-white">
              {activeJobs.length}
              <span className="ml-2 text-[14px] font-normal text-white/45">运行中 · 已成片 {completedJobs.length}</span>
            </div>
            <div className="mt-2 text-[12px] text-white/55">Temporal 耐久任务调度与断点恢复保护</div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#141413] p-5">
            <div className="flex items-center justify-between text-[11.5px] tracking-wider text-white/55 uppercase">
              <span>GLOBAL VIEWS · 全网播放</span>
              <TrendingUp className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="timecode mt-2 text-[34px] font-semibold leading-none text-white">
              {fmtCompact(monitorSummary.total_views || 0)}
            </div>
            <div className="mt-2 text-[12px] text-emerald-300/90">
              当前合计增速 +{fmtCompact(Math.round(monitorSummary.combined_views_per_hour || 0))}/h · 在监 {monitors.length} 条
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#141413] p-5">
            <div className="flex items-center justify-between text-[11.5px] tracking-wider text-white/55 uppercase">
              <span>ALERTS · 爆款与停滞雷达</span>
              <Zap className="h-4 w-4 text-rose-400" />
            </div>
            <div className="timecode mt-2 flex items-baseline gap-3 text-[34px] font-semibold leading-none">
              <span className="text-rose-400">{monitorSummary.breakout_count || 0}</span>
              <span className="text-[13px] font-normal text-white/45">起量爆款</span>
              <span className="text-sky-300">{monitorSummary.stalled_count || 0}</span>
              <span className="text-[13px] font-normal text-white/45">停滞预警</span>
            </div>
            <div className="mt-2 text-[12px] text-white/55">多国主流视频平台实测观看率持续监看</div>
          </div>
        </section>

        <div className={`grid flex-1 grid-cols-1 gap-5 ${view === 'all' ? 'xl:grid-cols-[1.35fr_1fr]' : ''}`}>
          {/* Global Publish Viewership Monitor Wall */}
          {(view === 'all' || view === 'monitor') && (
            <section className="flex flex-col rounded-2xl border border-white/10 bg-[#131312] p-5">
              <div className="mb-4 flex items-center justify-between border-b border-white/10 pb-3">
                <div className="flex items-center gap-2.5">
                  <Eye className="h-4.5 w-4.5 text-white/80" />
                  <h2 className="text-[16px] font-semibold text-white">全网发布视频浏览量与增速实时大屏</h2>
                </div>
                <button
                  type="button"
                  onClick={() => navigate('/viral?view=monitor')}
                  className="rounded-full border border-white/14 bg-white/[0.06] px-3 py-1 text-[11.5px] text-white/80 hover:border-white/35 hover:text-white"
                >
                  管理监控清单 →
                </button>
              </div>

              {!loadedOnce ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center text-white/55">
                  <RefreshCw className="h-6 w-6 animate-spin opacity-70" />
                  <div className="text-[13.5px] font-medium text-white/80">正在同步全网发布监察数据…</div>
                </div>
              ) : monitors.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-2 py-16 text-center text-white/50">
                  <Eye className="h-8 w-8 opacity-60" />
                  <div className="text-[14px] font-medium text-white/80">暂无在监发布作品</div>
                  <p className="max-w-md text-[12px]">
                    前往「爆款复刻 → 发布回流与配方迭代」粘贴 YouTube / Shorts / 抖音 / TikTok / B站 链接后，此大屏将自动实时刷新播放曲线与增速。
                  </p>
                </div>
              ) : (
                <div className="space-y-3 overflow-y-auto pr-1">
                  {monitors.map((m) => {
                    const an = m.analytics;
                    const isBreakout = an?.alert_level === 'breakout';
                    const isStalled = an?.alert_level === 'stalled';
                    return (
                      <div
                        key={m.id}
                        className={`flex flex-wrap items-center justify-between gap-4 rounded-xl border p-4 ${
                          isBreakout
                            ? 'border-[#E05A3F]/50 bg-[#E05A3F]/10'
                            : isStalled
                              ? 'border-sky-400/35 bg-sky-400/[0.06]'
                              : 'border-white/10 bg-white/[0.03]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-white px-2.5 py-0.5 text-[10.5px] font-semibold text-[#0D0D0C]">
                              {m.platform}
                            </span>
                            <span className="timecode rounded-full bg-white/12 px-2 py-0.5 text-[10.5px] text-white/80">
                              {m.market}
                            </span>
                            {isBreakout && (
                              <span className="rounded-full bg-[#E05A3F] px-2.5 py-0.5 text-[10.5px] font-semibold text-white">
                                起量爆款
                              </span>
                            )}
                            {isStalled && (
                              <span className="rounded-full bg-sky-400/20 px-2.5 py-0.5 text-[10.5px] font-medium text-sky-200">
                                停滞预警
                              </span>
                            )}
                          </div>
                          <div className="mt-1.5 truncate text-[15px] font-semibold text-white">{m.title}</div>
                        </div>

                        <div className="flex flex-wrap items-center gap-5">
                          <div className="text-right">
                            <div className="text-[10.5px] text-white/45">播放量</div>
                            <div className="timecode text-[22px] font-semibold text-white">{fmtCompact(an?.latest_views)}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-[10.5px] text-white/45">小时增速</div>
                            <div className="timecode text-[16px] font-semibold text-emerald-300">
                              {an?.views_per_hour !== null && an?.views_per_hour !== undefined ? `+${fmtCompact(Math.round(an.views_per_hour))}/h` : '—'}
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="text-[10.5px] text-white/45">完播 / 3秒留存</div>
                            <div className="timecode text-[14px] font-medium text-white/85">
                              {an?.completion_rate_pct != null ? `${an.completion_rate_pct}%` : '—'} /{' '}
                              {an?.retention_3s_pct != null ? `${an.retention_3s_pct}%` : '—'}
                            </div>
                          </div>
                          <WallSparkline points={an?.sparkline || []} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* GPU Cluster Hardware & Render Queue Wall */}
          {(view === 'all' || view === 'cluster') && (
            <section className="flex flex-col gap-5">
              <div className="rounded-2xl border border-white/10 bg-[#131312] p-5">
                <div className="mb-4 flex items-center justify-between border-b border-white/10 pb-3">
                  <div className="flex items-center gap-2.5">
                    <Cpu className="h-4.5 w-4.5 text-emerald-400" />
                    <h2 className="text-[16px] font-semibold text-white">GPU 算力集群实时遥测</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => navigate('/settings?tab=cluster')}
                    className="rounded-full border border-white/14 bg-white/[0.06] px-3 py-1 text-[11.5px] text-white/80 hover:border-white/35 hover:text-white"
                  >
                    多机配对 →
                  </button>
                </div>

                {!loadedOnce ? (
                  <div className="py-10 text-center text-[13px] text-white/55">
                    正在同步局域网 GPU 算力机状态…
                  </div>
                ) : workers.length === 0 ? (
                  <div className="py-10 text-center text-[13px] text-white/50">
                    暂未检测到局域网 GPU 算力机在线
                  </div>
                ) : (
                  <div className="space-y-3">
                    {workers.map((w) => {
                      const m = (w.metrics as Record<string, unknown>) || {};
                      const vramTotal = w.vram_bytes ? Number(w.vram_bytes) / 1024 ** 3 : 0;
                      const tempC = m.temp_celsius != null ? Number(m.temp_celsius) : null;
                      const utilPct = m.gpu_util_pct != null ? Number(m.gpu_util_pct) : null;
                      const isOnline = String(w.health || '').toLowerCase() === 'online';
                      const poolStr = String(w.pool || '').toLowerCase();
                      const poolBadge =
                        poolStr === 'video'
                          ? '50系主力视频池'
                          : poolStr === 'aux_amd'
                            ? 'AMD 渲染/补帧辅助池'
                            : poolStr === 'aux_cuda'
                              ? '3050 音频/识别辅助池'
                              : poolStr === 'external'
                                ? '外部云端/扩展算力组'
                                : poolStr === 'cpu'
                                  ? '主控 CPU 处理池'
                                  : String(w.pool || '通用节点');
                      const assignedJob = activeJobs.find((j) => String(j.worker_id || '') === String(w.id));
                      const assignedParams = (assignedJob?.params as Record<string, unknown> | undefined) || {};
                      const assignedProg = assignedJob?.progress != null ? Math.round(Number(assignedJob.progress) * 100) : null;
                      return (
                        <div key={String(w.id)} className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className={`h-2.5 w-2.5 rounded-full ${isOnline ? 'bg-emerald-400' : 'bg-white/30'}`} />
                              <span className="text-[14.5px] font-semibold text-white">{String(w.gpu_name || w.id)}</span>
                            </div>
                            <span className="timecode rounded-full bg-white/10 px-2.5 py-0.5 text-[11px] text-white/80">
                              {poolBadge}
                            </span>
                          </div>
                          <div className="timecode mt-3 flex flex-wrap items-center gap-5 text-[12.5px] text-white/75">
                            <span>显存容量：{vramTotal > 0 ? `${vramTotal.toFixed(1)} GB` : '—'}</span>
                            {tempC !== null && (
                              <span className={tempC >= 80 ? 'text-[#E05A3F]' : 'text-emerald-300'}>温度：{tempC}°C</span>
                            )}
                            {utilPct !== null && <span>负载：{utilPct}%</span>}
                          </div>
                          {assignedJob ? (
                            <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-emerald-400/20 bg-emerald-500/10 px-3 py-1.5 text-[11.5px] text-emerald-200">
                              <span className="truncate">
                                正在执行：{String(assignedJob.kind || '')}
                                {assignedParams.shot_id ? ` · 镜头 ${String(assignedParams.shot_id).slice(0, 8)}` : ''}
                                {assignedParams.prompt ? ` · ${String(assignedParams.prompt).slice(0, 26)}` : ''}
                              </span>
                              <span className="timecode shrink-0 font-semibold">
                                {assignedProg !== null ? `${assignedProg}%` : String(assignedJob.state || 'running')}
                              </span>
                            </div>
                          ) : (
                            <div className="mt-2 text-[11px] text-white/40">
                              {isOnline ? '空闲待命中 · 随时接收任务派发' : '节点离线'}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex-1 rounded-2xl border border-white/10 bg-[#131312] p-5">
                <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-3">
                  <div className="flex items-center gap-2.5">
                    <Activity className="h-4.5 w-4.5 text-white/80" />
                    <h2 className="text-[16px] font-semibold text-white">最近渲染与生成任务流</h2>
                  </div>
                  <span className="timecode text-[11.5px] text-white/50">共 {jobs.length} 条记录</span>
                </div>
                <div className="max-h-[300px] space-y-2 overflow-y-auto pr-1 text-[12.5px]">
                  {jobs.slice(0, 12).map((jb) => {
                    const st = String(jb.state || '').toLowerCase();
                    const kindRaw = String(jb.kind || jb.id);
                    const pObj = (jb.params as Record<string, unknown> | undefined) || {};
                    const enhanceLabel =
                      pObj.mode === 'interpolate'
                        ? '60fps 丝滑补帧'
                        : pObj.mode === 'upscale'
                          ? '4K 超分增强'
                          : '超分 / 补帧增强';
                    const kindMap: Record<string, string> = {
                      'video.generate': '视频镜头生成',
                      'video.retake': '视频局部重拍',
                      'video.extend': '末帧续写延长',
                      'video.element_swap': '元素替换复刻',
                      'enhance.video': enhanceLabel,
                      'video.upscale': '画面超分增强',
                      'image.generate': '图像画面生成',
                      'image.keyframe': '首帧关键帧生成',
                      'render.final': '成片渲染导出',
                      'audio.tts': '角色配音合成',
                      'audio.music': '背景配乐生成',
                      'audio.sfx': '画面同步音效',
                      'audio.lip': '人物口型同步',
                      'audio.mix': '多轨音频混音',
                      'asr.transcribe': '语音自动转字幕',
                      'ocr.extract': '画面文字识别',
                      'media.proxy': '代理视频转码',
                      'lora.train': '角色外观定制训练',
                    };
                    const kindLabel = kindMap[kindRaw] || kindRaw;
                    const promptHint = String(pObj.prompt || pObj.text || '').trim().slice(0, 32);
                    const stLabel =
                      st === 'succeeded'
                        ? '已完成'
                        : st === 'failed'
                          ? '需重试'
                          : st === 'running' || st === 'leased'
                            ? '执行中'
                            : st === 'queued'
                              ? '排队中'
                              : st === 'cancelled'
                                ? '已取消'
                                : '调度中';
                    return (
                      <div key={String(jb.id)} className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-white/[0.025] px-3.5 py-2.5">
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-white/90">{kindLabel}</div>
                          {promptHint && <div className="truncate text-[11px] text-white/45">{promptHint}</div>}
                        </div>
                        <span
                          className={`shrink-0 rounded-full px-2.5 py-0.5 text-[10.5px] font-medium ${
                            st === 'succeeded'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : st === 'failed'
                                ? 'bg-red-500/20 text-red-300'
                                : 'bg-white/12 text-white/80'
                          }`}
                        >
                          {stLabel}
                        </span>
                      </div>
                    );
                  })}
                  {jobs.length === 0 && (
                    <div className="py-8 text-center text-white/45">
                      {!loadedOnce ? '正在同步渲染与生成队列…' : '当前无排队或进行中任务'}
                    </div>
                  )}
                </div>
              </div>
            </section>
          )}
        </div>
      </main>
    </div>
  );
};
