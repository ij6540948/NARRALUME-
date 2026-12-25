import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Loader2, Plus, Users, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { formatSeconds, fpsOf } from '@/lib/time';
import { sanitizeVisibleText, type ContinuityRecord, type LengthPlan, type MultiCharContinuityResponse, type ProjectRecord, type ShotState } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40';
const FIELD = 'min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const Spin = () => <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />;

/** 一个镜头里谁是什么样子，能改、能加、能去掉；改过的 AI 不再动。 */
const States: React.FC<{ kinds: string[]; number: number; given: ShotState[]; busy: boolean; onSave: (states: ShotState[]) => void }> = ({ kinds, number, given, busy, onSave }) => {
  const [rows, setRows] = useState(given);
  const change = (at: number, patch: Partial<ShotState>) => setRows(rows.map((r, i) => (i === at ? { ...r, ...patch } : r)));
  const ready = rows.every((r) => r.who.trim() && r.now.trim());
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={i} data-testid="state" className="space-y-1">
          <div className="flex items-center gap-1.5">
            <input value={r.who} onChange={(e) => change(i, { who: e.target.value })} aria-label="谁" placeholder="谁" className={FIELD} />
            <StudioSelect ariaLabel="哪一类" value={r.kind} onValueChange={(kind) => change(i, { kind })} options={kinds.map((k) => ({ value: k, label: k }))} className="min-w-[80px]" />
            <button type="button" aria-label={`去掉${r.who}的${r.kind}`} onClick={() => setRows(rows.filter((_, x) => x !== i))} className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex">
            <input value={r.now} onChange={(e) => change(i, { now: e.target.value })} aria-label="什么样子" placeholder="镜头开始时什么样子" className={FIELD} />
          </div>
          <p className="text-[12px] text-[var(--muted)]">
            {r.mine ? '你定的' : `第 ${r.since} 个镜头起`}
            {r.why && `，${r.why}`}
          </p>
        </div>
      ))}
      <div className="flex gap-2">
        <button type="button" onClick={() => setRows([...rows, { who: '', kind: kinds[0], now: '', since: number, why: '' }])} className={PILL}>
          <Plus className="h-3.5 w-3.5" />
          加一条
        </button>
        {rows !== given && (
          <button type="button" disabled={busy || !ready} onClick={() => onSave(rows)} className={PILL}>
            存下来
          </button>
        )}
      </div>
    </div>
  );
};

/** 总时长：现在多长、定好多长、成片实测帧差与 ±1 帧容差提示（A28-09）。 */
const Length: React.FC<{ project: ProjectRecord; length: ContinuityRecord['length'] }> = ({ project, length }) => {
  const { t } = useTranslation();
  const { updateShot, setToast } = useStudioStore();
  const [plan, setPlan] = useState<LengthPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const fps = fpsOf(project);
  const now = (project.shots ?? []).reduce((all, s) => all + s.duration_frames, 0);
  const moved = plan?.shots.filter((s) => s.frames !== s.was) ?? [];
  const actualFilmFrames = typeof length.actual_film_frames === 'number' ? length.actual_film_frames : null;
  const frameDiff =
    typeof length.frame_diff === 'number'
      ? length.frame_diff
      : typeof length.film_delta_frames === 'number'
        ? length.film_delta_frames
        : typeof length.delta_frames === 'number'
          ? length.delta_frames
          : length.timeline - length.target;
  const withinTolerance = typeof length.within_tolerance === 'boolean' ? length.within_tolerance : Math.abs(frameDiff) <= 1;
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('continuity.fitFailed', { defaultValue: '对齐时长失败' }));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div data-testid="fit-length" className="space-y-2.5 border-b border-[var(--border-subtle)] pb-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-[var(--text)]">
          镜头加起来 {formatSeconds(now / fps)}，算上转场和声音是 {formatSeconds(length.timeline / fps)}，定好的是 {formatSeconds(length.target / fps)}
          {actualFilmFrames !== null && (
            <span data-testid="actual-film-frames" className="block text-[12px] text-[var(--muted)]">
              {t('continuity.actualFilmLength', { time: formatSeconds(actualFilmFrames / fps), frames: actualFilmFrames, defaultValue: '实际成片 {{time}}（{{frames}} 帧）' })}
            </span>
          )}
          {length.edited && <span className="block text-[12px] text-[var(--muted)]">这条亲手剪过，长短到剪辑台里调。</span>}
        </p>
        <button type="button" disabled={busy || length.edited || !project.shots?.length} onClick={() => void act(async () => setPlan(await narralumeApi.fitLength(project.id, '')))} className={`${PILL} shrink-0`}>
          {busy && <Spin />}
          对齐时长
        </button>
      </div>
      {withinTolerance ? (
        <div data-testid="length-tolerance-ok" className="flex flex-wrap items-center gap-1.5 rounded-lg bg-[#65A983]/15 px-2.5 py-1.5 text-[12px] text-[var(--success)]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{t('continuity.withinTolerance', { defaultValue: '总时长对齐（误差 ≤ 1 帧）' })}</span>
          <span className="timecode text-[11.5px] opacity-85">({frameDiff >= 0 ? `+${frameDiff}` : frameDiff} 帧)</span>
        </div>
      ) : (
        <div data-testid="length-tolerance-warn" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--warning)]/50 bg-[var(--warning)]/10 px-2.5 py-2 text-[12px] text-[var(--warning)]">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>
              {t('continuity.overTolerance', {
                direction: frameDiff > 0 ? '长' : '短',
                frames: Math.abs(frameDiff),
                seconds: Math.abs(frameDiff / fps).toFixed(2),
                defaultValue: '超出 1 帧容差：比目标{{direction}}了 {{frames}} 帧（约 {{seconds}} 秒）',
              })}
            </span>
          </span>
          <span className="flex items-center gap-2">
            {!length.edited && Boolean(project.shots?.length) && (
              <button type="button" disabled={busy} onClick={() => void act(async () => setPlan(await narralumeApi.fitLength(project.id, '')))} className="underline underline-offset-2 hover:text-[var(--text)]">
                {t('continuity.alignNow', { defaultValue: '重新测算' })}
              </button>
            )}
            <Link to={`/projects/${project.id}/manual`} className="underline underline-offset-2 hover:text-[var(--text)]">
              {t('continuity.tweakInEditor', { defaultValue: '进剪辑台微调' })}
            </Link>
          </span>
        </div>
      )}
      {plan && (
        <>
          {plan.say && <p className="text-[12.5px] text-[var(--muted)]">{plan.say}</p>}
          <ul className="space-y-1 text-[12.5px]">
            {moved.map((s) => (
              <li key={s.id}>
                {s.number}. {s.title}：{(s.was / fps).toFixed(1)} 秒改成 {(s.frames / fps).toFixed(1)} 秒<span className="text-[var(--muted)]">{s.why && `，${s.why}`}</span>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            {moved.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    for (const s of moved) await updateShot(project.id, s.id, { duration_frames: s.frames });
                    setPlan(null);
                  })
                }
                className={PILL}
              >
                照这个改
              </button>
            )}
            <button type="button" onClick={() => setPlan(null)} className={PILL}>
              不改了
            </button>
          </div>
        </>
      )}
    </div>
  );
};

/** 场记：前后接不接得上、每个镜头谁是什么样子、总时长对不对。 */
export const Continuity: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const { t } = useTranslation();
  const { updateShot, selectProject, setToast } = useStudioStore();
  const cache = useQueryClient();
  const [multiCheck, setMultiCheck] = useState<MultiCharContinuityResponse | null>(null);
  const queryKey = ['continuity', project.id, project.current_revision];
  const { data, error } = useQuery({ queryKey, queryFn: () => narralumeApi.continuity(project.id) });
  const act = useMutation({
    mutationFn: (work: () => Promise<ContinuityRecord>) => work(),
    onSuccess: async (now) => {
      cache.setQueryData(queryKey, now);
      await selectProject(project.id);
    },
    onError: (err) => setToast(err.message),
  });
  const multiCharAct = useMutation({
    mutationFn: () => narralumeApi.checkMultiCharContinuity(project.id),
    onSuccess: (res) => {
      setMultiCheck(res);
      setToast(
        t('continuity.multiCheckDone', {
          shots: res.shots_checked,
          issues: res.issues.length,
          defaultValue: '已核查 {{shots}} 个镜头，发现 {{issues}} 项体态或多人同场风险',
        }),
      );
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });
  if (error) return <p role="alert" className="text-[12.5px]">{error.message}</p>;
  if (!data) return null;
  return (
    <div data-testid="continuity" className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
      <Length project={project} length={data.length} />
      <div className="space-y-2.5 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">
            {t('continuity.multiCheckHint', { defaultValue: '一键核查角色多角度体态比例覆盖，以及多人同场镜头的身份、对白归属、站位与景别记录。' })}
          </p>
          <button
            type="button"
            data-testid="multi-char-check-btn"
            disabled={multiCharAct.isPending || !data.shots.length}
            onClick={() => multiCharAct.mutate()}
            className={`${PILL} shrink-0`}
          >
            {multiCharAct.isPending ? <Spin /> : <Users className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />}
            <span>{t('continuity.multiCheckBtn', { defaultValue: '体态与多人同场核查' })}</span>
          </button>
        </div>
        {multiCheck && (
          <div data-testid="multi-char-check-result" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[12px]">
            <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
              <span className="metric-num rounded-md bg-[var(--surface)] px-2 py-0.5 text-[var(--text)]">核查 {multiCheck.shots_checked} 镜</span>
              <span className="metric-num rounded-md bg-[var(--surface)] px-2 py-0.5 text-[var(--text)]">角色 {multiCheck.body_checks.length} 位</span>
              <span className="metric-num rounded-md bg-[var(--surface)] px-2 py-0.5 text-[var(--text)]">多人同场 {multiCheck.multi_char_shots.length} 镜</span>
              <span className={`metric-num rounded-md px-2 py-0.5 font-medium ${multiCheck.issues.length ? 'bg-[var(--warning-soft)] text-[var(--warning)]' : 'bg-[var(--success-soft)] text-[var(--success)]'}`}>
                {multiCheck.issues.length ? `风险 ${multiCheck.issues.length} 项` : '全部核验通过'}
              </span>
            </div>
            {multiCheck.body_checks.length > 0 && (
              <ul className="space-y-1">
                {multiCheck.body_checks.map((b) => (
                  <li key={b.character} className="rounded-lg bg-[var(--surface)] px-2.5 py-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--text)]">{sanitizeVisibleText(b.character)}</span>
                      <span className={b.ok ? 'text-[var(--success)]' : 'text-[var(--warning)]'}>
                        {b.ok ? `体态与视角完整（${b.angle_count} 视角）` : `待补全（${b.angle_count} 视角）`}
                      </span>
                    </div>
                    {b.issues.map((msg, i) => (
                      <p key={i} className="mt-0.5 text-[11.5px] text-[var(--muted)]">{sanitizeVisibleText(msg)}</p>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {multiCheck.multi_char_shots.length > 0 && (
              <ul className="space-y-1">
                {multiCheck.multi_char_shots.map((ms) => (
                  <li key={ms.shot_id} className="space-y-1 rounded-lg bg-[var(--surface)] px-2.5 py-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-medium text-[var(--text)]">第 {ms.order} 镜 {sanitizeVisibleText(ms.title)}</span>
                      <span className="text-[11px] text-[var(--muted)]">{ms.characters.join('、')}</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                      <span className={`rounded px-1.5 py-0.5 ${ms.identity_ok ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>身份绑定</span>
                      <span className={`rounded px-1.5 py-0.5 ${ms.dialogue_attribution_ok ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>对白归属</span>
                      <span className={`rounded px-1.5 py-0.5 ${ms.blocking_recorded ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>站位记录</span>
                      <span className={`rounded px-1.5 py-0.5 ${ms.framing_recorded ? 'bg-[var(--success-soft)] text-[var(--success)]' : 'bg-[var(--warning-soft)] text-[var(--warning)]'}`}>景别机位</span>
                    </div>
                    {ms.issues.map((msg, i) => (
                      <p key={i} className="text-[11.5px] text-[var(--muted)]">{sanitizeVisibleText(msg)}</p>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {multiCheck.uncertain_items.length > 0 && (
              <div className="rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-2.5 py-2 text-[11.5px] text-[var(--warning)]">
                <p className="font-medium">不确定项（需人工复核）：</p>
                <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                  {multiCheck.uncertain_items.map((u, i) => (
                    <li key={i}>{u.name ? `${u.name}：` : u.order ? `第 ${u.order} 镜：` : ''}{sanitizeVisibleText(u.reason)}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">衣服、伤、道具、站位这些要前后接上的，记在每个镜头上，出片时照着画。</p>
        <button type="button" data-testid="continuity-ask" disabled={act.isPending || !data.shots.length} onClick={() => act.mutate(() => narralumeApi.checkContinuity(project.id, ''))} className={`${PILL} shrink-0`}>
          {act.isPending && <Spin />}
          {data.asked ? '重新查一遍' : '请 AI 查一遍'}
        </button>
      </div>
      {data.conflicts.map((c) => (
        <div key={c.shot_id + c.what} data-testid="conflict" className="space-y-2 rounded-xl border border-[var(--accent)] p-3 text-[12.5px]">
          <p>
            第 {c.number} 个镜头：{c.what}
          </p>
          <p className="text-[var(--muted)]">{c.prompt}</p>
          <button type="button" disabled={c.locked} onClick={() => void updateShot(project.id, c.shot_id, { prompt: c.prompt })} className={PILL}>
            {c.locked ? '锁着，解锁后才能改' : '照这个改'}
          </button>
        </div>
      ))}
      {data.asked && data.conflicts.length === 0 && <p className="text-[12.5px]">查出来的都处理了。改过镜头以后可以再查一遍。</p>}
      {data.shots.map((s) => (
        <details key={s.id} data-testid="shot-states" className="border-t border-[var(--border-subtle)] pt-2.5">
          <summary className="cursor-pointer text-[13px] text-[var(--text)]">
            {s.number}. {s.title}
            <span className="ml-2 text-[12px] text-[var(--muted)]">{s.states.length ? `${s.states.length} 条` : '没有记'}</span>
          </summary>
          <div className="pt-2">
            <States key={JSON.stringify(s.states)} kinds={data.kinds} number={s.number} given={s.states} busy={act.isPending} onSave={(states) => act.mutate(() => narralumeApi.setStates(project.id, s.id, states))} />
          </div>
        </details>
      ))}
    </div>
  );
};
