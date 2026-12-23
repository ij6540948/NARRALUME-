import React, { useEffect, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronDown, Compass, Film, FolderOpen, Home, ImageIcon, Layers, Moon, Music, Search, Settings, SlidersHorizontal, Sparkles, Sun, User, UserRound } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { Frame } from '@/components/Frame';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import type { ProjectRecord } from '@/lib/types';
import { RUN_ENDED, useStudioStore } from '@/store/useStudioStore';

const ROUND = 'relative flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]';
const PANEL = 'z-[70] rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text)] shadow-2xl';
const ROW = 'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] text-[var(--text)] hover:bg-[var(--surface-hover)]';

const PLACES = [
  ['首页', '/', Home],
  ['项目', '/projects', FolderOpen],
  ['灵感雷达', '/media?at=radar', Compass],
  ['造型室：做角色、场景、道具', '/media?at=cast', UserRound],
  ['我的素材', '/media?at=library', Layers],
  ['生产进度和发布数据', '/media?at=production', Film],
  ['工作台：直接出图、出片、配音、配乐', '/studio', Sparkles],
  ['各环节的模型和方法', '/settings?at=stages', SlidersHorizontal],
  ['电脑和显卡', '/settings?at=machines', Settings],
  ['下载模型', '/settings?at=models', Settings],
] as const;

/** 哪一页都能用：搜项目、镜头、素材、造型，也能直接去某个功能。 */
export const GlobalSearch: React.FC<{ small?: boolean }> = ({ small }) => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const { data } = useQuery({ queryKey: ['search', text], queryFn: () => narralumeApi.search(text), enabled: open && Boolean(text.trim()), placeholderData: (old) => old });
  useEffect(() => {
    const listen = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);
  const go = (to: string) => {
    setOpen(false);
    setText('');
    navigate(to);
  };
  const item = 'flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] data-[selected=true]:bg-[var(--accent-soft)]';
  const group = '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-[12.5px] [&_[cmdk-group-heading]]:text-[var(--muted)]';
  const picture = 'h-9 w-14 shrink-0 rounded-md object-cover';
  const places = PLACES.filter(([label]) => label.includes(text.trim()));
  return (
    <>
      <button type="button" data-testid="global-search" aria-label="搜索项目、素材或创意" onClick={() => setOpen(true)} className={small ? ROUND : 'flex w-[290px] items-center gap-2.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 py-1.5 text-[13px] text-[var(--muted-dim)] hover:border-[var(--accent)]'}>
        <Search className="h-4 w-4 shrink-0" />
        {!small && '搜索项目、素材或创意…'}
      </button>
      <Command.Dialog open={open} onOpenChange={setOpen} shouldFilter={false} label="搜索" overlayClassName="fixed inset-0 z-[90] bg-black/55" contentClassName="fixed left-1/2 top-[12vh] z-[91] w-[min(680px,92vw)] -translate-x-1/2 overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-5">
          <Search className="h-4 w-4 text-[var(--muted)]" />
          <Command.Input value={text} onValueChange={setText} placeholder="搜项目、镜头、素材、角色，或者想去的地方" className="w-full bg-transparent py-4 text-[15px] !outline-none placeholder:text-[var(--muted-dim)]" />
        </div>
        <Command.List className="max-h-[56vh] overflow-y-auto p-2">
          <Command.Empty className="px-3 py-8 text-center text-[13.5px] text-[var(--muted)]">没有找到“{text}”。</Command.Empty>
          {text.trim() && data && (
            <>
              {data.projects.length > 0 && (
                <Command.Group heading="项目" className={group}>
                  {data.projects.map((p) => (
                    <Command.Item key={p.id} value={p.id} onSelect={() => go(`/projects/${p.id}/${p.mode}`)} className={item}>
                      <Frame src={p.cover_url} alt="" empty="" className={picture} />
                      {p.title}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {data.shots.length > 0 && (
                <Command.Group heading="镜头" className={group}>
                  {data.shots.map((s) => (
                    <Command.Item key={s.id} value={s.id} onSelect={() => go(`/projects/${s.project_id}/assisted?shot=${s.id}`)} className={item}>
                      <Frame src={s.preview_url} alt="" empty="" className={picture} />
                      <span className="min-w-0 truncate">{s.title}</span>
                      <span className="ml-auto shrink-0 text-[12px] text-[var(--muted)]">{s.project}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {data.cast.length > 0 && (
                <Command.Group heading="造型" className={group}>
                  {data.cast.map((c) => (
                    <Command.Item key={c.id} value={c.id} onSelect={() => go(`/media?at=cast&kind=${c.kind}&open=${c.id}`)} className={item}>
                      <UserRound className="h-4 w-4 text-[var(--muted)]" />
                      {c.name}
                      <span className="ml-auto text-[12px] text-[var(--muted)]">{c.kind_name}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {data.assets.length > 0 && (
                <Command.Group heading="素材" className={group}>
                  {data.assets.map((a) => (
                    <Command.Item key={a.id} value={a.id} onSelect={() => go(`/media?at=library&q=${encodeURIComponent(a.name)}`)} className={item}>
                      {a.mime.startsWith('audio/') ? <Music className="h-4 w-4 text-[var(--muted)]" /> : <ImageIcon className="h-4 w-4 text-[var(--muted)]" />}
                      <span className="truncate">{a.name}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </>
          )}
          {places.length > 0 && (
            <Command.Group heading="去哪里" className={group}>
              {places.map(([label, to, Icon]) => (
                <Command.Item key={to} value={to} onSelect={() => go(to)} className={item}>
                  <Icon className="h-4 w-4 text-[var(--muted)]" />
                  {label}
                </Command.Item>
              ))}
            </Command.Group>
          )}
        </Command.List>
      </Command.Dialog>
    </>
  );
};

/** 铃铛：先说要你拿主意的，再说正在做的和刚做好的。要你决定时浏览器标题也会提醒。 */
export const TopBell: React.FC = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const online = useStudioStore((s) => s.backendOnline);
  const runs = useQuery({ queryKey: ['productions'], queryFn: narralumeApi.runsAttention, enabled: online, refetchInterval: 15_000 }).data?.items ?? [];
  const jobs = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, enabled: online && open, refetchInterval: 5_000 }).data?.active_jobs ?? [];
  const waiting = runs.filter((r) => r.attention.length > 0 || r.state === 'FAILED');
  const doing = runs.filter((r) => !waiting.includes(r) && !RUN_ENDED.includes(r.state));
  const done = runs.filter((r) => r.state === 'SUCCEEDED').slice(0, 4);
  const alone = jobs.filter((j) => !runs.some((r) => r.project_id === j.project_id && !RUN_ENDED.includes(r.state)));
  const count = waiting.length;
  useEffect(() => {
    const plain = document.title.replace(/^（\d+ 件事等你）/, '');
    document.title = count ? `（${count} 件事等你）${plain}` : plain;
    if (count && document.hidden && 'Notification' in window && Notification.permission === 'granted') new Notification('叙光有事等你决定', { body: waiting[0].title, tag: 'narralume' });
  }, [count]);
  const open_ = (r: (typeof runs)[number]) => {
    setOpen(false);
    navigate(`/projects/${r.project_id}/${r.mode === 'guided' ? 'guided' : 'auto'}`);
  };
  const line = (r: (typeof runs)[number], text: string, warn = false) => (
    <button key={r.project_id} type="button" onClick={() => open_(r)} className={ROW}>
      <Frame src={r.cover && `/api/v1/assets/${r.cover}/content`} alt="" empty="" className="h-11 w-[72px] shrink-0 rounded-lg object-cover" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{r.title}</span>
        <span className={`line-clamp-2 text-[12.5px] ${warn ? 'text-[var(--warning)]' : 'text-[var(--muted)]'}`}>{text}</span>
        {!warn && !RUN_ENDED.includes(r.state) && <progress max={100} value={r.percent} aria-label={`${r.title}的进度`} className="mt-1 h-1 w-full accent-[var(--accent)]" />}
      </span>
    </button>
  );
  const head = 'px-3 pb-1 pt-3 text-[12.5px] text-[var(--muted)]';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-testid="top-bell" aria-label={count ? `${count} 件事等你决定` : '通知'} className={ROUND}>
        <Bell className="h-4 w-4" />
        {count > 0 && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[10.5px] text-white">{count}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className={`${PANEL} max-h-[70vh] w-[380px] overflow-y-auto p-2`}>
          {!waiting.length && !doing.length && !alone.length && !done.length && <p className="px-4 py-8 text-center text-[13.5px] text-[var(--muted)]">现在没有要处理的事。</p>}
          {waiting.length > 0 && <h3 className={head}>等你拿主意</h3>}
          {waiting.map((r) => line(r, r.attention[0]?.title ?? `${r.step}没有做成`, true))}
          {(doing.length > 0 || alone.length > 0) && <h3 className={head}>正在做</h3>}
          {doing.map((r) => line(r, r.saying || (r.shots && r.shots_ready < r.shots ? `${r.step}，${r.shots_ready}/${r.shots} 个镜头有画面` : r.step)))}
          {alone.slice(0, 6).map((j) => (
            <div key={j.id} className="px-3 py-2 text-[13px]">
              <span className="flex justify-between gap-3">
                {JOB_NAMES[j.kind] ?? j.kind}
                <span className="truncate text-[12.5px] text-[var(--muted)]">{j.wait_reason ?? (j.progress ? `${Math.round(j.progress * 100)}%` : '正在做')}</span>
              </span>
            </div>
          ))}
          {done.length > 0 && <h3 className={head}>刚做好</h3>}
          {done.map((r) => line(r, '成片做好了，点开看'))}
          {'Notification' in window && Notification.permission === 'default' && (
            <button type="button" onClick={() => void Notification.requestPermission()} className={`${ROW} mt-1 justify-center text-[var(--accent)]`}>
              有事等我时，在桌面上提醒我
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** 头像：现在用哪家 AI、几台电脑在干活、深浅外观、设置和使用引导。 */
export const AccountMenu: React.FC<{ onTour: () => void }> = ({ onTour }) => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { theme, setTheme, backendOnline } = useStudioStore();
  const prefs = useQuery({ queryKey: ['preferences'], queryFn: narralumeApi.preferences, enabled: backendOnline && open }).data;
  const machines = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, enabled: backendOnline && open }).data?.workers ?? [];
  const ai = prefs?.ai.find((a) => a.active);
  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-testid="account-menu" aria-label="我的" className={`${ROUND} bg-[var(--surface-raised)] text-[var(--text)]`}>
        <User className="h-4 w-4" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className={`${PANEL} w-[290px] p-2`}>
          <button type="button" onClick={() => go('/settings?at=ai')} className={ROW}>
            <span className="min-w-0 flex-1">
              <span className="block">写内容的 AI</span>
              <span className="block truncate text-[12.5px] text-[var(--muted)]">{ai ? `${ai.name}${ai.model ? `，${ai.model}` : ''}${ai.installed ? '' : '，还没有装'}` : '…'}</span>
            </span>
          </button>
          <button type="button" onClick={() => go('/settings?at=machines')} className={ROW}>
            <span className="min-w-0 flex-1">
              <span className="block">电脑和显卡</span>
              <span className="block text-[12.5px] text-[var(--muted)]">{machines.filter((m) => m.health === 'online').length} 台在线，共 {machines.length} 台</span>
            </span>
          </button>
          <div role="radiogroup" aria-label="外观" className="my-1 flex gap-1 rounded-xl bg-[var(--bg)] p-1">
            {([['dark', '矿物黑', Moon], ['light', '霜瓷白', Sun]] as const).map(([id, label, Icon]) => (
              <button key={id} type="button" role="radio" data-testid={`theme-${id}`} aria-checked={theme === id} onClick={() => setTheme(id)} className="flex flex-1 items-center justify-center gap-2 rounded-lg py-1.5 text-[13px] text-[var(--muted)] aria-checked:bg-[var(--accent-soft)] aria-checked:text-[var(--text)]">
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>
          <button type="button" data-testid="start-tour" onClick={() => (setOpen(false), onTour())} className={ROW}>
            <Compass className="h-4 w-4 text-[var(--muted)]" />
            带我走一遍
          </button>
          <button type="button" onClick={() => go('/settings')} className={ROW}>
            <Settings className="h-4 w-4 text-[var(--muted)]" />
            设置
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** 项目名：点开就能换到别的项目，还在同一种做法里。 */
export const ProjectSwitch: React.FC<{ project: ProjectRecord; place: string }> = ({ project, place }) => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const projects = useStudioStore((s) => s.projects);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-testid="project-switch" className="flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[14px] font-medium text-[var(--text)] hover:bg-[var(--surface)]">
        <span className="truncate">{project.title}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={10} className={`${PANEL} max-h-[60vh] w-[320px] overflow-y-auto p-2`}>
          {projects.slice(0, 30).map((p) => (
            <button key={p.id} type="button" aria-current={p.id === project.id} onClick={() => (setOpen(false), navigate(`/projects/${p.id}/${place}`))} className={`${ROW} aria-[current=true]:bg-[var(--accent-soft)]`}>
              <Frame src={p.cover_url} alt="" empty="" className="h-9 w-14 shrink-0 rounded-md object-cover" />
              <span className="truncate">{p.title}</span>
            </button>
          ))}
          <button type="button" onClick={() => (setOpen(false), navigate('/projects'))} className={`${ROW} mt-1 text-[var(--accent)]`}>
            看全部项目
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

