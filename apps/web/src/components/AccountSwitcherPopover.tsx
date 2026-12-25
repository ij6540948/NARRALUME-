import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, ChevronDown, Cloud, RefreshCw, Sparkles } from 'lucide-react';

import { formatApiError, narralumeApi } from '@/lib/api';
import { tUi } from '@/lib/i18n';
import { useStudioStore } from '@/store/useStudioStore';

interface AccountSummary {
  id: string;
  vendor: string;
  vendor_name: string;
  label: string;
  account_email: string;
  tier: string;
  is_active: boolean;
  quota_status: string;
  requests_used: number;
}

const VENDOR_ORDER = ['google_gemini', 'anthropic_claude', 'openai_codex', 'google_cloud_gpu'];

const VENDOR_SHORT: Record<string, string> = {
  google_gemini: 'Google / Gemini',
  anthropic_claude: 'Claude',
  openai_codex: 'OpenAI',
  google_cloud_gpu: '云端 GPU',
};

interface AccountSwitcherPopoverProps {
  compact?: boolean;
  inverted?: boolean;
}

export const AccountSwitcherPopover: React.FC<AccountSwitcherPopoverProps> = ({
  compact = false,
  inverted = false,
}) => {
  const navigate = useNavigate();
  const { locale, backendOnline, setToast } = useStudioStore();
  const [open, setOpen] = useState(false);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  const loadAccounts = async () => {
    if (!backendOnline) return;
    try {
      const res = await narralumeApi.listAccounts();
      setAccounts((res.items as unknown as AccountSummary[]) || []);
    } catch {
      // ignore in offline static mode
    }
  };

  useEffect(() => {
    loadAccounts();
  }, [backendOnline, open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const activeGoogle = accounts.find((a) => a.vendor === 'google_gemini' && a.is_active);
  const anyActive = activeGoogle || accounts.find((a) => a.is_active);

  const handleActivate = async (acct: AccountSummary) => {
    setBusyId(acct.id);
    try {
      await narralumeApi.activateAccount(acct.id);
      await loadAccounts();
      setToast(`已秒切至「${acct.label}」`);
    } catch (err) {
      setToast(`切换失败：${formatApiError(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  const handleMarkExhausted = async (acct: AccountSummary) => {
    setBusyId(acct.id);
    try {
      const res = await narralumeApi.markAccountExhausted(acct.id, 10, true);
      await loadAccounts();
      setToast(res.message || '已标记满额并切换至备用账号');
    } catch (err) {
      setToast(`切换失败：${formatApiError(err)}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div ref={boxRef} className="relative">
      <button
        type="button"
        data-testid="topbar-account-switcher-btn"
        onClick={() => setOpen((v) => !v)}
        title={anyActive ? `当前 AI 账号：${anyActive.label}（点击切换）` : '快速切换 AI 订阅账号与 Google 云端额度'}
        aria-label="切换 AI 订阅账号"
        className={
          compact
            ? `relative flex h-7 w-7 items-center justify-center rounded-full transition-colors ${
                inverted
                  ? 'text-white/75 hover:bg-white/14 hover:text-white'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`
            : `flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-medium transition-colors ${
                inverted
                  ? 'text-white/80 hover:bg-white/14 hover:text-white'
                  : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
              }`
        }
      >
        <Cloud className="h-3.5 w-3.5" />
        {compact && anyActive && (
          <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-400" />
        )}
        {!compact && (
          <>
            <span className="max-w-[112px] truncate">{anyActive ? anyActive.label : tUi(locale, 'account_switch')}</span>
            <ChevronDown className="h-3 w-3 opacity-70" />
          </>
        )}
      </button>

      {open && (
        <div
          data-testid="topbar-account-popover"
          className="absolute right-0 top-[42px] z-50 w-[332px] rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-2xl"
        >
          <div className="mb-2.5 flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
              <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>多订阅账号一键切换</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate('/settings');
              }}
              className="text-[11.5px] font-medium text-[var(--accent)] hover:underline"
            >
              管理与云端福利 →
            </button>
          </div>

          {accounts.length === 0 ? (
            <div className="space-y-2.5 py-3 text-center text-[12px] text-[var(--muted)]">
              <p>尚未添加多订阅账号（支持添加多个 Google、Claude、OpenAI 账号，满额一键秒切）。</p>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  navigate('/settings');
                }}
                className="btn-iris rounded-full px-4 py-1.5 text-[12px]"
              >
                前往添加订阅账号
              </button>
            </div>
          ) : (
            <div className="max-h-[340px] space-y-3 overflow-y-auto pr-0.5">
              {VENDOR_ORDER.map((vendor) => {
                const list = accounts.filter((a) => a.vendor === vendor);
                if (list.length === 0) return null;
                return (
                  <div key={vendor} className="space-y-1.5">
                    <div className="text-[11px] font-medium text-[var(--muted)]">{VENDOR_SHORT[vendor] || vendor}</div>
                    {list.map((acct) => {
                      const cooling = acct.quota_status === 'cooldown' || acct.quota_status === 'exhausted';
                      return (
                        <div
                          key={acct.id}
                          className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-2 text-[12px] ${
                            acct.is_active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)]/55'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                  cooling ? 'bg-[var(--warning)]' : acct.is_active ? 'bg-[var(--success)]' : 'bg-[var(--muted-dim)]'
                                }`}
                              />
                              <span className="truncate font-medium text-[var(--text)]">{acct.label}</span>
                            </div>
                            <div className="truncate text-[10.5px] text-[var(--muted)]">
                              {cooling ? '额度冷却中' : '可用'} · 已调用 {acct.requests_used} 次
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {acct.is_active ? (
                              <button
                                type="button"
                                disabled={busyId === acct.id}
                                onClick={() => handleMarkExhausted(acct)}
                                title="标为额度已满并自动切换下一个备用账号"
                                className="flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                              >
                                <RefreshCw className="h-3 w-3" />
                                <span>切备用</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyId === acct.id}
                                onClick={() => handleActivate(acct)}
                                className="flex items-center gap-1 rounded-lg border border-[var(--accent)]/60 bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                              >
                                <Check className="h-3 w-3" />
                                <span>切换</span>
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
