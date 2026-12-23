import React, { useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarClock, FileUp } from 'lucide-react';

import { narralumeApi } from '@/lib/api';
import type { TrendImport, TrendNarrow, ViralOptions } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { Choice, compact, Option, PILL, PRIMARY, Spin } from './ui';

export interface Sift {
  days?: number;
  views?: number;
  length?: string;
}

/** 界面上选的条件换成接口要的写法。 */
export const sifted = (s: Sift, options: ViralOptions): TrendNarrow => {
  const span = options.clip_lengths.find((l) => l.id === s.length);
  const text = (n?: number) => (n === undefined ? undefined : String(n));
  return { date_range: s.days ? `${s.days}d` : undefined, min_views: text(s.views), min_seconds: text(span?.from), max_seconds: text(span?.to) };
};

/** 时间、播放量、时长三样筛选。 */
export const SiftBar: React.FC<{ options: ViralOptions; value: Sift; onChange: (s: Sift) => void }> = ({ options, value, onChange }) => (
  <div className="flex flex-wrap items-center gap-2">
    <Choice label="时间" value={options.periods.find((p) => p.days === value.days)?.name ?? '不限'}>
      {(close) =>
        [{ days: undefined, name: '不限' }, ...options.periods].map((p) => (
          <Option key={p.name} on={p.days === value.days} onClick={() => (onChange({ ...value, days: p.days }), close())}>
            {p.name}
          </Option>
        ))
      }
    </Choice>
    <Choice label="播放" value={value.views ? `${compact(value.views)} 以上` : '不限'}>
      {(close) =>
        [undefined, ...options.view_steps].map((n) => (
          <Option key={n ?? 0} on={n === value.views} onClick={() => (onChange({ ...value, views: n }), close())}>
            {n ? `${compact(n)} 以上` : '不限'}
          </Option>
        ))
      }
    </Choice>
    <Choice label="时长" value={options.clip_lengths.find((l) => l.id === value.length)?.name ?? '不限'}>
      {(close) =>
        [{ id: undefined, name: '不限' }, ...options.clip_lengths].map((l) => (
          <Option key={l.name} on={l.id === value.length} onClick={() => (onChange({ ...value, length: l.id }), close())}>
            {l.name}
          </Option>
        ))
      }
    </Choice>
  </div>
);

/** 每天自动再找一次这个题材，涨没涨就看得出来。 */
export const WatchDaily: React.FC<{ source: string; keyword: string; window?: string }> = ({ source, keyword, window }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const { data } = useQuery({ queryKey: ['trend-watch'], queryFn: narralumeApi.watchedTrends });
  if (!data) return null;
  const on = data.items.some((i) => i.source === source && i.keyword === keyword);
  const flip = async () => {
    try {
      cache.setQueryData(['trend-watch'], await narralumeApi.watchTrend({ source, keyword, window, on: !on }));
      setToast(on ? '不再每天看了' : `以后每天 ${data.hour} 点自动再找一次`);
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  return (
    <button type="button" data-testid={`watch-${source}`} aria-pressed={on} onClick={() => void flip()} className={PILL}>
      <CalendarClock className="h-3.5 w-3.5" />
      {on ? `每天 ${data.hour} 点自动看` : '每天自动看'}
    </button>
  );
};

const tongue = (code: string) => (code ? new Intl.DisplayNames('zh-CN', { type: 'language' }).of(code)! : '全部');

/** 同一平台、同一市场、同一题材放一起比；样本多少、缺多少都写明。 */
export const Ranking: React.FC<{ options: ViralOptions }> = ({ options }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const [sift, setSift] = useState<Sift>({});
  const [metric, setMetric] = useState(options.rank_by[0]);
  const [platform, setPlatform] = useState('');
  const [topic, setTopic] = useState('');
  const [reading, setReading] = useState(false);
  const [received, setReceived] = useState<TrendImport | null>(null);
  const [market, setMarket] = useState('');
  const [language, setLanguage] = useState('');
  const { data, error } = useQuery({
    queryKey: ['trends', 'ranking', metric, sift, market, language],
    queryFn: () => narralumeApi.rankTrends({ ...sifted(sift, options), metric, market, language }),
    placeholderData: keepPreviousData,
  });
  const read = async (f?: File) => {
    if (!f) return;
    setReading(true);
    try {
      const { import_id } = await narralumeApi.readTrendTable(f.name, await f.text());
      setReceived(await narralumeApi.trendImport(import_id));
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setReading(false);
      if (file.current) file.current.value = '';
    }
  };
  const keep = async (id: string) => {
    setReading(true);
    try {
      const { candidate_ids } = await narralumeApi.commitTrendImport(id);
      setReceived(null);
      setToast(`${candidate_ids.length} 条已经放进热点库`);
      await cache.invalidateQueries({ queryKey: ['trends'] });
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setReading(false);
    }
  };
  const languages = [...new Set(options.markets.map((m) => m.language))];
  const all = data?.ranked_groups ?? [];
  const name = (category: string) => [...options.sources, options.imported].find((s) => s.id === category)?.name ?? category;
  const groups = all.filter((g) => (!platform || g.platform === platform) && (!topic || g.category === topic));
  const unit = options.metric_names[metric];
  return (
    <section aria-label="同类排行" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-[var(--text)]">同类排行</h2>
        <input ref={file} type="file" hidden accept=".csv,.json" data-testid="trend-file" onChange={(e) => void read(e.target.files?.[0])} />
        <button type="button" data-testid="trend-import" title={`认得的列：${options.import_columns.join('、')}。平台和链接必须有`} disabled={reading} onClick={() => file.current?.click()} className={PILL}>
          {reading ? <Spin className="h-3.5 w-3.5" /> : <FileUp className="h-3.5 w-3.5" />}
          导入平台后台的数据
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Choice label="平台" value={platform || '全部'}>
          {(close) =>
            ['', ...new Set(all.map((g) => g.platform))].map((p) => (
              <Option key={p} on={p === platform} onClick={() => (setPlatform(p), close())}>
                {p || '全部'}
              </Option>
            ))
          }
        </Choice>
        <Choice label="题材" value={topic ? name(topic) : '全部'}>
          {(close) =>
            ['', ...new Set(all.map((g) => g.category))].map((t) => (
              <Option key={t} on={t === topic} onClick={() => (setTopic(t), close())}>
                {t ? name(t) : '全部'}
              </Option>
            ))
          }
        </Choice>
        <Choice label="市场" value={options.markets.find((m) => m.id === market)?.name ?? '全部'}>
          {(close) =>
            [{ id: '', name: '全部' }, ...options.markets].map((m) => (
              <Option key={m.id} on={m.id === market} onClick={() => (setMarket(m.id), close())}>
                {m.name}
              </Option>
            ))
          }
        </Choice>
        <Choice label="口播语言" value={tongue(language)}>
          {(close) =>
            ['', ...languages].map((l) => (
              <Option key={l} on={l === language} onClick={() => (setLanguage(l), close())}>
                {tongue(l)}
              </Option>
            ))
          }
        </Choice>
        <Choice label="比什么" value={unit}>
          {(close) =>
            options.rank_by.map((id) => (
              <Option key={id} on={id === metric} onClick={() => (setMetric(id), close())}>
                {options.metric_names[id]}
              </Option>
            ))
          }
        </Choice>
        <SiftBar options={options} value={sift} onChange={setSift} />
      </div>
      {received && (
        <div role="status" data-testid="import-result" className="space-y-2 rounded-xl border border-[var(--border)] px-4 py-3 text-[13px] text-[var(--text)]">
          <div className="flex flex-wrap items-center gap-3">
            <p className="flex-1">
              读出 {received.accepted_rows.length} 条能用的{received.rejected_rows.length > 0 && `，${received.rejected_rows.length} 条不能用`}。看过没问题再放进去。
            </p>
            <button type="button" onClick={() => setReceived(null)} className={PILL}>
              不要了
            </button>
            <button type="button" data-testid="import-keep" disabled={reading || received.accepted_rows.length === 0} onClick={() => void keep(received.import_id)} className={PRIMARY}>
              放进热点库
            </button>
          </div>
          <ul className="max-h-[30vh] space-y-1 overflow-y-auto">
            {received.accepted_rows.map((r, i) => (
              <li key={i} className="flex items-baseline gap-3">
                <span className="shrink-0 text-[var(--muted)]">{r.platform}</span>
                <span className="min-w-0 flex-1 truncate">{r.title || r.source_receipt}</span>
                <span className="shrink-0 tabular-nums">{r.metrics.views == null ? '没有播放量' : `${compact(r.metrics.views)} 播放`}</span>
              </li>
            ))}
          </ul>
          {received.rejected_rows.length > 0 && (
            <ul className="max-h-[30vh] space-y-1 overflow-y-auto text-[var(--muted)]">
              {received.rejected_rows.map((e) => (
                <li key={e.row_index}>
                  第 {e.row_index + 1} 条{e.title && `《${e.title}》`}：{e.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-[var(--text)]">
          排行没有取到：{error.message}
        </p>
      )}
      {data && (
        <p className="text-[12.5px] text-[var(--muted)]">
          一共 {data.denominator} 条，{data.missing_metric_count} 条没有{unit}数，没算进来。
          {data.data_as_of && `数据到 ${new Date(data.data_as_of).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })}。`}
          不同平台的数字不能直接比。
        </p>
      )}
      <div data-testid="ranking" className="grid grid-cols-1 gap-x-10 gap-y-7 lg:grid-cols-2">
        {groups.map((g) => (
          <div key={`${g.platform}/${g.market}/${g.category}`} className="min-w-0">
            <h3 className="text-[13.5px] font-medium text-[var(--text)]">
              {name(g.category)}，{g.platform}
              {g.market && `，${options.markets.find((m) => m.id === g.market)?.name ?? g.market}`}
            </h3>
            <p className="mb-1 mt-0.5 text-[12.5px] text-[var(--muted)]">
              {g.sample_count} 条在比{g.sample_count < options.few_samples && '，样本太少，只能参考'}
            </p>
            <ol>
              {g.top_items.map((c, i) => (
                <li key={c.candidate_id} className="flex items-baseline gap-3 border-b border-[var(--border-subtle)] py-2 text-[13px]">
                  <span className="timecode w-5 shrink-0 text-right text-[var(--muted)]">{i + 1}</span>
                  <a href={c.source_receipt} target="_blank" rel="noreferrer" title={c.title} className="min-w-0 flex-1 truncate text-[var(--text)] hover:text-[var(--accent)]">
                    {c.title}
                  </a>
                  <span className="shrink-0 tabular-nums text-[var(--text)]">{compact(c.metric_value)}</span>
                  {c.percentile !== null && <span className="w-[104px] shrink-0 whitespace-nowrap text-right text-[12px] tabular-nums text-[var(--muted)]">高过 {Math.round(c.percentile * 100)}% 的同类</span>}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      {data && groups.length === 0 && <p className="py-6 text-[13.5px] text-[var(--muted)]">这个条件下没有能比的。换个条件，或者先找一个题材。</p>}
    </section>
  );
};
