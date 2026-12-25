import React, { useEffect, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { useQuery } from '@tanstack/react-query';
import { Bell, ChevronDown, Compass, Film, Flame, FolderOpen, Home, ImageIcon, Keyboard, Languages, Layers, Moon, Music, Plus, RotateCcw, Search, Settings, SlidersHorizontal, Sparkles, Sun, Upload, User, UserRound, Wrench } from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { Frame } from '@/components/Frame';
import { ShortcutsDialog } from '@/components/ShortcutsDialog';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import { toHotkeysHookBinding } from '@/lib/shortcuts';
import type { ProjectRecord } from '@/lib/types';
import { RUN_ENDED, useStudioStore } from '@/store/useStudioStore';

const ROUND = 'relative flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)]';
const PANEL = 'z-[70] rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text)] shadow-[var(--shadow-elevated)]';
const ROW = 'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)]';

const PLACE_DEFS = [
  ['search.places.home', '/', Home],
  ['search.places.projects', '/projects', FolderOpen],
  ['search.places.viral', '/viral', Flame],
  ['search.places.radar', '/media?at=radar', Compass],
  ['search.places.cast', '/media?at=cast', UserRound],
  ['search.places.library', '/media?at=library', Layers],
  ['search.places.production', '/media?at=production', Film],
  ['search.places.studio', '/studio', Sparkles],
  ['search.places.stages', '/settings?at=stages', SlidersHorizontal],
  ['search.places.machines', '/settings?at=machines', Settings],
  ['search.places.models', '/settings?at=models', Settings],
] as const;

/** Global command palette powered by `cmdk` and `react-hotkeys-hook` (A01-10 / A21-12). */
export const GlobalSearch: React.FC<{ small?: boolean }> = ({ small }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { shortcuts, backendOnline, createProjectFromPrompt } = useStudioStore();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const { data } = useQuery({
    queryKey: ['search', text],
    queryFn: () => narralumeApi.search(text),
    enabled: open && Boolean(text.trim()),
    placeholderData: (old) => old,
  });

  const searchBinding = toHotkeysHookBinding(shortcuts['global.search']);
  useHotkeys(
    searchBinding || 'mod+k',
    () => setOpen((v) => !v),
    {
      scopes: ['global'],
      enableOnFormTags: false,
      preventDefault: true,
      enabled: Boolean(searchBinding),
    },
    [searchBinding],
  );

  const go = (to: string) => {
    setOpen(false);
    setText('');
    navigate(to);
  };

  const createFromSearch = async () => {
    const prompt = text.trim();
    if (!prompt) return;
    if (!backendOnline) {
      go('/');
      return;
    }
    const created = await createProjectFromPrompt(prompt, 'guided');
    if (created) go(`/projects/${created.id}/guided`);
  };

  const item = 'flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] data-[selected=true]:bg-[var(--accent-soft)]';
  const group = '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-[12.5px] [&_[cmdk-group-heading]]:text-[var(--muted)]';
  const picture = 'h-9 w-14 shrink-0 rounded-md object-cover';
  const qLower = text.trim().toLowerCase();
  const places = PLACE_DEFS.map(([key, to, Icon]) => [t(key), to, Icon] as const).filter(([label]) =>
    !qLower || label.toLowerCase().includes(qLower),
  );
  const tools = data?.tools ?? [];

  return (
    <>
      <button
        type="button"
        data-testid="global-search"
        aria-label={t('search.ariaLabel')}
        onClick={() => setOpen(true)}
        className={small ? ROUND : 'flex h-8 w-[248px] xl:w-[280px] items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 text-[12.5px] text-[var(--muted)] transition-colors hover:border-[var(--border-strong)] hover:text-[var(--text)]'}
      >
        <Search className="h-3.5 w-3.5 shrink-0" />
        {!small && <span className="truncate">{t('search.placeholder')}</span>}
      </button>
      <Command.Dialog open={open} onOpenChange={setOpen} shouldFilter={false} label={t('search.dialogLabel')} overlayClassName="fixed inset-0 z-[90] bg-black/55 backdrop-blur-[2px]" contentClassName="fixed left-1/2 top-[12vh] z-[91] w-[min(680px,92vw)] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-5">
          <Search className="h-4 w-4 text-[var(--muted)]" />
          <Command.Input value={text} onValueChange={setText} placeholder={t('search.inputPlaceholder')} className="w-full bg-transparent py-4 text-[15px] !outline-none placeholder:text-[var(--muted-dim)]" />
        </div>
        <Command.List className="max-h-[56vh] overflow-y-auto p-2">
          <Command.Empty data-testid="search-empty" className="px-4 py-6 text-center">
            <p className="text-[14px] font-medium text-[var(--text)]">{t('search.emptyTitle', { query: text.trim() })}</p>
            <p className="mt-1 text-[12.5px] text-[var(--muted)]">{t('search.emptyHint')}</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {text.trim() && (
                <button type="button" data-testid="search-empty-create" onClick={() => void createFromSearch()} className="btn-iris flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('search.createFromQuery', { query: text.trim().slice(0, 18) })}</span>
                </button>
              )}
              <button type="button" data-testid="search-empty-upload" onClick={() => go('/media?at=library')} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('search.uploadAsset')}</span>
              </button>
              <button type="button" data-testid="search-empty-radar" onClick={() => go('/media?at=radar')} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]">
                <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('search.openRadar')}</span>
              </button>
              {text.trim() && (
                <button type="button" data-testid="search-empty-clear" onClick={() => setText('')} className="rounded-full border border-[var(--border-subtle)] px-3.5 py-1.5 text-[12.5px] text-[var(--muted)] hover:text-[var(--text)]">
                  {t('search.clearQuery')}
                </button>
              )}
            </div>
          </Command.Empty>
          {text.trim() && data && (
            <>
              {data.projects.length > 0 && (
                <Command.Group heading={t('search.groupProjects')} className={group}>
                  {data.projects.map((p) => (
                    <Command.Item key={p.id} value={p.id} onSelect={() => go(`/projects/${p.id}/${p.mode}`)} className={item}>
                      <Frame src={p.cover_url} alt="" empty="" className={picture} />
                      {p.title}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {data.shots.length > 0 && (
                <Command.Group heading={t('search.groupShots')} className={group}>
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
                <Command.Group heading={t('search.groupCast')} className={group}>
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
                <Command.Group heading={t('search.groupAssets')} className={group}>
                  {data.assets.map((a) => (
                    <Command.Item key={a.id} value={a.id} onSelect={() => go(`/media?at=library&q=${encodeURIComponent(a.name)}`)} className={item}>
                      {a.mime.startsWith('audio/') ? <Music className="h-4 w-4 text-[var(--muted)]" /> : <ImageIcon className="h-4 w-4 text-[var(--muted)]" />}
                      <span className="truncate">{a.name}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {tools.length > 0 && (
                <Command.Group heading={t('search.groupTools')} data-testid="search-group-tools" className={group}>
                  {tools.map((tool) => (
                    <Command.Item key={tool.id} value={`tool:${tool.id}`} onSelect={() => go(tool.route || '/studio')} className={item}>
                      <Wrench className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                      <span className="min-w-0 flex-1 truncate">{tool.name}</span>
                      {tool.description && <span className="max-w-[240px] truncate text-[12px] text-[var(--muted)]">{tool.description}</span>}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </>
          )}
          {places.length > 0 && (
            <Command.Group heading={t('search.groupPlaces')} className={group}>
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

/** Notification bell showing waiting approvals, active jobs, and finished renders. */
export const TopBell: React.FC = () => {
  const { t } = useTranslation();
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
    const plain = document.title.replace(/^(（\d+ 件事等你）|\(\d+ waiting\) )/, '');
    document.title = count ? `${t('topbar.waitingTitlePrefix', { count })}${plain}` : plain;
    if (count && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      new Notification(t('topbar.desktopNotifyTitle'), { body: waiting[0].title, tag: 'narralume' });
    }
  }, [count, t]);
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
        {!warn && !RUN_ENDED.includes(r.state) && <progress max={100} value={r.percent} aria-label={t('topbar.progressLabel', { title: r.title })} className="mt-1 h-1 w-full accent-[var(--accent)]" />}
      </span>
    </button>
  );
  const head = 'px-3 pb-1 pt-3 text-[12.5px] text-[var(--muted)]';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-testid="top-bell" aria-label={count ? t('topbar.waitingCount', { count }) : t('topbar.notifications')} className={ROUND}>
        <Bell className="h-3.5 w-3.5" />
        {count > 0 && <span className="metric-num absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-strong)] px-1 text-[10.5px] font-medium text-white">{count}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className={`${PANEL} max-h-[70vh] w-[380px] overflow-y-auto p-2`}>
          {!waiting.length && !doing.length && !alone.length && !done.length && <p className="px-4 py-8 text-center text-[13.5px] text-[var(--muted)]">{t('topbar.noNotifications')}</p>}
          {waiting.length > 0 && <h3 className={head}>{t('topbar.needsDecision')}</h3>}
          {waiting.map((r) => line(r, r.attention[0]?.title ?? t('topbar.stepFailed', { step: r.step }), true))}
          {(doing.length > 0 || alone.length > 0) && <h3 className={head}>{t('topbar.inProgress')}</h3>}
          {doing.map((r) => line(r, r.saying || (r.shots && r.shots_ready < r.shots ? t('topbar.shotsProgress', { step: r.step, ready: r.shots_ready, total: r.shots }) : r.step)))}
          {alone.slice(0, 6).map((j) => (
            <div key={j.id} className="px-3 py-2 text-[13px]">
              <span className="flex justify-between gap-3">
                {JOB_NAMES[j.kind] ?? j.kind}
                <span className="truncate text-[12.5px] text-[var(--muted)]">{j.wait_reason ?? (j.progress ? `${Math.round(j.progress * 100)}%` : t('topbar.working'))}</span>
              </span>
            </div>
          ))}
          {done.length > 0 && <h3 className={head}>{t('topbar.recentlyFinished')}</h3>}
          {done.map((r) => line(r, t('topbar.filmReady')))}
          {'Notification' in window && Notification.permission === 'default' && (
            <button type="button" onClick={() => void Notification.requestPermission()} className={`${ROW} mt-1 justify-center text-[var(--accent)]`}>
              {t('topbar.enableDesktopNotify')}
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** Account menu with AI status, theme, zh-CN/en locale switcher, shortcuts modal, and layout reset. */
export const AccountMenu: React.FC<{ onTour: () => void }> = ({ onTour }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const { theme, setTheme, locale, setLocale, shortcuts, triggerResetLayout, backendOnline } = useStudioStore();
  const prefs = useQuery({ queryKey: ['preferences'], queryFn: narralumeApi.preferences, enabled: backendOnline && open }).data;
  const machines = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, enabled: backendOnline && open }).data?.workers ?? [];
  const ai = prefs?.ai.find((a) => a.active);

  const helpBinding = toHotkeysHookBinding(shortcuts['global.help']);
  useHotkeys(
    helpBinding || 'shift+slash',
    () => setShortcutsOpen((v) => !v),
    {
      scopes: ['global'],
      enableOnFormTags: false,
      preventDefault: true,
      enabled: Boolean(helpBinding),
    },
    [helpBinding],
  );

  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger data-testid="account-menu" aria-label={t('topbar.account')} className={`${ROUND} bg-[var(--surface-raised)] text-[var(--text)]`}>
          <User className="h-4 w-4" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={10} className={`${PANEL} w-[300px] p-2`}>
            <button type="button" onClick={() => go('/settings?at=ai')} className={ROW}>
              <span className="min-w-0 flex-1">
                <span className="block">{t('topbar.aiWriter')}</span>
                <span className="block truncate text-[12.5px] text-[var(--muted)]">{ai ? `${ai.name}${ai.model ? `, ${ai.model}` : ''}${ai.installed ? '' : `, ${t('topbar.aiNotInstalled')}`}` : '…'}</span>
              </span>
            </button>
            <button type="button" onClick={() => go('/settings?at=machines')} className={ROW}>
              <span className="min-w-0 flex-1">
                <span className="block">{t('topbar.machines')}</span>
                <span className="block text-[12.5px] text-[var(--muted)]">{t('topbar.machinesOnline', { online: machines.filter((m) => m.health === 'online').length, total: machines.length })}</span>
              </span>
            </button>
            <div role="radiogroup" aria-label={t('topbar.appearance')} className="my-1 flex gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-1">
              {([['dark', t('topbar.darkTheme'), Moon], ['light', t('topbar.lightTheme'), Sun]] as const).map(([id, label, Icon]) => (
                <button key={id} type="button" role="radio" data-testid={`theme-${id}`} aria-checked={theme === id} onClick={() => setTheme(id)} className="flex flex-1 items-center justify-center gap-2 rounded-lg py-1.5 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-checked:bg-[var(--surface-raised)] aria-checked:text-[var(--text)] aria-checked:shadow-[var(--shadow-tab-active)]">
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
            <div role="radiogroup" aria-label={t('topbar.language')} className="my-1 flex gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-1">
              {([['zh-CN', '中文'], ['en', 'English']] as const).map(([id, label]) => (
                <button key={id} type="button" role="radio" data-testid={`locale-${id}`} aria-checked={locale === id} onClick={() => setLocale(id)} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-checked:bg-[var(--surface-raised)] aria-checked:text-[var(--text)] aria-checked:shadow-[var(--shadow-tab-active)]">
                  <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
            <button type="button" data-testid="open-shortcuts-btn" onClick={() => (setOpen(false), setShortcutsOpen(true))} className={ROW}>
              <Keyboard className="h-4 w-4 text-[var(--muted)]" />
              {t('topbar.shortcuts')}
            </button>
            <button type="button" data-testid="reset-layout-btn" onClick={() => (setOpen(false), triggerResetLayout())} className={ROW}>
              <RotateCcw className="h-4 w-4 text-[var(--muted)]" />
              {t('topbar.resetLayout')}
            </button>
            <button type="button" data-testid="start-tour" onClick={() => (setOpen(false), onTour())} className={ROW}>
              <Compass className="h-4 w-4 text-[var(--muted)]" />
              {t('topbar.startTour')}
            </button>
            <button type="button" onClick={() => go('/settings')} className={ROW}>
              <Settings className="h-4 w-4 text-[var(--muted)]" />
              {t('nav.settings')}
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </>
  );
};

/** Project switcher keeping the current workspace mode. */
export const ProjectSwitch: React.FC<{ project: ProjectRecord; place: string }> = ({ project, place }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const projects = useStudioStore((s) => s.projects);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-testid="project-switch" className="flex min-w-0 max-w-[140px] xl:max-w-[220px] items-center gap-1.5 rounded-lg px-2 py-1 text-[14px] font-medium text-[var(--text)] hover:bg-[var(--surface)]">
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
            {t('topbar.allProjects')}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

