import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

interface AccountItem {
  id: string;
  vendor: string;
  vendor_name: string;
  label: string;
  account_email: string;
  tier: string;
  auth_mode: string;
  has_api_key: boolean;
  api_key_masked: string;
  cli_config_dir: string;
  cli_env_var: string;
  browser_profile: string;
  gcp_project_id: string;
  default_model: string;
  veo_model: string;
  is_active: boolean;
  quota_status: string;
  requests_used: number;
  cooldown_until: string | null;
  auto_failover: boolean;
}

const VENDOR_OPTIONS = [
  { value: 'google_gemini', label: 'Google / Gemini（AI Ultra / Pro · 含 Veo 与 Flow）' },
  { value: 'anthropic_claude', label: 'Anthropic / Claude（Max / Pro 订阅）' },
  { value: 'openai_codex', label: 'OpenAI / Codex（Pro / Plus 订阅）' },
  { value: 'google_cloud_gpu', label: 'Google Colab / Cloud GPU 算力福利账号' },
];

const TIER_OPTIONS = [
  { value: 'ultra', label: 'Ultra ($199 / 高阶额度)' },
  { value: 'pro', label: 'Pro ($99 / 标准高阶)' },
  { value: 'max', label: 'Max / Team' },
  { value: 'plus', label: 'Plus / 个人订阅' },
  { value: 'free', label: '免费赠送额度' },
];

const AUTH_MODE_OPTIONS = [
  { value: 'official_cli', label: '【主力】订阅官方登录（Gemini / Claude / Codex CLI 独立目录，多号同机秒切不花 API 钱）' },
  { value: 'browser_profile', label: '【主力】订阅浏览器独立配置（专用于 Google Flow 短剧积分 & Colab GPU 福利切号）' },
  { value: 'api_key', label: '【备用】官方 API Key（仅作订阅不可用或自动批处理时的备用通道）' },
];

const POLICY_OPTIONS: Array<{ value: 'local_first' | 'cloud_first' | 'hybrid'; label: string }> = [
  { value: 'local_first', label: '本地 6×RTX 50 系优先（云端作备用/加急）' },
  { value: 'cloud_first', label: '优先消耗 Google 赠送云端额度（Veo / Colab GPU）' },
  { value: 'hybrid', label: '本地 50 系 + Google 云端算力混合满血并发' },
];

export const CloudAccountsPanel: React.FC = () => {
  const { backendOnline, setToast } = useStudioStore();
  const [items, setItems] = useState<AccountItem[]>([]);
  const [policy, setPolicy] = useState<'local_first' | 'cloud_first' | 'hybrid'>('local_first');
  const [adding, setAdding] = useState(false);

  // Add account form
  const [vendor, setVendor] = useState('google_gemini');
  const [label, setLabel] = useState('');
  const [email, setEmail] = useState('');
  const [tier, setTier] = useState('ultra');
  const [authMode, setAuthMode] = useState('official_cli');
  const [apiKey, setApiKey] = useState('');
  const [cliConfigDir, setCliConfigDir] = useState('');
  const [browserProfile, setBrowserProfile] = useState('');
  const [gcpProjectId, setGcpProjectId] = useState('');
  const [veoModel, setVeoModel] = useState('veo-3.1-fast-generate-preview');

  // Cloud GPU bridge token bundle & 10-Role Specialist Agent Studio
  const [gpuBundle, setGpuBundle] = useState<Record<string, unknown> | null>(null);
  const [publicCtrlUrl, setPublicCtrlUrl] = useState('');
  const [roleRouting, setRoleRouting] = useState<Record<string, string>>({});
  const [showRoleRouting, setShowRoleRouting] = useState(false);
  const [agents, setAgents] = useState<Array<Record<string, unknown>>>([]);
  const [editingRole, setEditingRole] = useState<string | null>(null);
  const [promptDraft, setPromptDraft] = useState('');
  const [customInstrDraft, setCustomInstrDraft] = useState('');
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillContent, setNewSkillContent] = useState('');
  const [testRunSummary, setTestRunSummary] = useState<string>('');

  const BRAIN_ROLES: Array<{ key: string; label: string }> = [
    { key: 'director', label: '总导演与创意策划' },
    { key: 'scriptwriter', label: '专业编剧与台词创作' },
    { key: 'storyboard', label: '分镜设计与运镜规划' },
    { key: 'viral_breakdown', label: '爆款视频多模态拆解' },
    { key: 'adaptation', label: '跨文化原创改编与翻译' },
    { key: 'qc_inspector', label: '成片自动视觉质检官' },
    { key: 'take_critic', label: '多候选审片与演技选优' },
    { key: 'consistency_auditor', label: '角色脸型与服装连续性复审' },
    { key: 'workflow_architect', label: '工作流自然语言编排师' },
    { key: 'trend_analyst', label: '全球热点商业归因分析师' },
  ];
  const BRAIN_VENDOR_OPTS = [
    { value: 'auto', label: '自动跟随当前主力订阅（满额跨家轮切）' },
    { value: 'google_gemini', label: '指定 Google Gemini 订阅' },
    { value: 'anthropic_claude', label: '指定 Anthropic Claude 订阅' },
    { value: 'openai_codex', label: '指定 OpenAI Codex 订阅' },
  ];

  const refresh = async () => {
    if (!backendOnline) return;
    try {
      const [res, rr, ag] = await Promise.all([
        narralumeApi.listAccounts(),
        narralumeApi.getCognitionRoleRouting().catch(() => ({ routing: {} as Record<string, string>, allowed_values: [] as string[] })),
        narralumeApi.listSpecialistAgents().catch(() => ({ items: [] as Array<Record<string, unknown>>, total: 0 })),
      ]);
      setItems((res.items as unknown as AccountItem[]) || []);
      setRoleRouting(rr.routing || {});
      setAgents(ag.items || []);
      if (res.execution_policy === 'local_first' || res.execution_policy === 'cloud_first' || res.execution_policy === 'hybrid') {
        setPolicy(res.execution_policy);
      }
    } catch {
      // ignore
    }
  };

  const openAgentEditor = (roleKey: string) => {
    if (editingRole === roleKey) {
      setEditingRole(null);
      return;
    }
    const found = agents.find((a) => String(a.role) === roleKey);
    setEditingRole(roleKey);
    setPromptDraft(String(found?.system_prompt_override || found?.factory_skill_md || ''));
    setCustomInstrDraft(String(found?.custom_instructions || ''));
    setNewSkillName('');
    setNewSkillContent('');
    setTestRunSummary('');
  };

  const handleSaveAgentPrompt = async (roleKey: string) => {
    if (!backendOnline) return;
    try {
      const updated = await narralumeApi.patchSpecialistAgent(roleKey, {
        system_prompt_override: promptDraft,
        custom_instructions: customInstrDraft,
      });
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      setToast('已保存该岗位提示词与工作流规则');
    } catch {
      setToast('保存岗位提示词失败');
    }
  };

  const handleAddAgentSkill = async (roleKey: string) => {
    if (!backendOnline || !newSkillName.trim() || !newSkillContent.trim()) {
      setToast('请填写自定义技能名称与规则内容');
      return;
    }
    try {
      const updated = await narralumeApi.addSpecialistAgentSkill(roleKey, newSkillName.trim(), newSkillContent.trim());
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      setNewSkillName('');
      setNewSkillContent('');
      setToast('已挂载自定义岗位 Skill');
    } catch {
      setToast('添加岗位 Skill 失败');
    }
  };

  const handleRemoveAgentSkill = async (roleKey: string, skillName: string) => {
    if (!backendOnline) return;
    try {
      const updated = await narralumeApi.deleteSpecialistAgentSkill(roleKey, skillName);
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      setToast(`已移除自定义 Skill：${skillName}`);
    } catch {
      setToast('移除 Skill 失败');
    }
  };

  const handleResetAgent = async (roleKey: string) => {
    if (!backendOnline) return;
    try {
      const updated = await narralumeApi.resetSpecialistAgent(roleKey);
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      setPromptDraft(String(updated.factory_skill_md || ''));
      setCustomInstrDraft('');
      setToast('已恢复出厂专业 Skill 与默认工作流');
    } catch {
      setToast('恢复默认失败');
    }
  };

  const handleTestRunAgent = async (roleKey: string) => {
    if (!backendOnline) return;
    try {
      const res = await narralumeApi.testRunSpecialistAgent(roleKey);
      const skills = Array.isArray(res.loaded_skills) ? res.loaded_skills.length : 0;
      const stages = Array.isArray(res.workflow_stages) ? res.workflow_stages.length : 0;
      setTestRunSummary(`试跑完成：已装载 ${skills} 套专业 Skill、${stages} 段工作流（执行通道：${String(res.route_source || 'ready')}，提示词 ${String(res.prompt_chars || 0)} 字符）`);
    } catch {
      setTestRunSummary('试跑失败，请检查后端连接');
    }
  };

  const handleRoleRouteChange = async (roleKey: string, vendorVal: string) => {
    setRoleRouting((prev) => ({ ...prev, [roleKey]: vendorVal }));
    if (!backendOnline) return;
    try {
      const updated = await narralumeApi.patchCognitionRoleRouting({ [roleKey]: vendorVal });
      setRoleRouting(updated.routing || {});
      setToast('已更新外接 AI 大脑岗位分工');
    } catch {
      setToast('更新外接 AI 岗位分工失败');
    }
  };

  useEffect(() => {
    refresh();
  }, [backendOnline]);

  const handleAddAccount = async () => {
    if (!label.trim()) {
      setToast('请填写便于区分的账号别名（例如：Google 主力 Ultra）');
      return;
    }
    if (!backendOnline) {
      const localItem: AccountItem = {
        id: `preview-${Date.now()}`,
        vendor,
        vendor_name: VENDOR_OPTIONS.find((v) => v.value === vendor)?.label || vendor,
        label: label.trim(),
        account_email: email.trim(),
        tier,
        auth_mode: authMode,
        has_api_key: Boolean(apiKey.trim()),
        api_key_masked: apiKey.trim() ? `${apiKey.trim().slice(0, 4)}****` : '',
        cli_config_dir: cliConfigDir.trim(),
        cli_env_var: vendor === 'google_gemini' ? 'GEMINI_CLI_HOME' : vendor === 'anthropic_claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
        browser_profile: browserProfile.trim(),
        gcp_project_id: gcpProjectId.trim(),
        default_model: '',
        veo_model: veoModel.trim(),
        is_active: true,
        quota_status: 'active',
        requests_used: 0,
        cooldown_until: null,
        auto_failover: true,
      };
      setItems((prev) => [localItem, ...prev.map((p) => (p.vendor === vendor ? { ...p, is_active: false } : p))]);
      setLabel('');
      setApiKey('');
      setAdding(false);
      setToast(`离线预览：已添加账号「${localItem.label}」`);
      return;
    }
    try {
      await narralumeApi.createAccount({
        vendor,
        label: label.trim(),
        account_email: email.trim(),
        tier,
        auth_mode: authMode,
        api_key: apiKey.trim(),
        cli_config_dir: cliConfigDir.trim(),
        browser_profile: browserProfile.trim(),
        gcp_project_id: gcpProjectId.trim(),
        veo_model: veoModel.trim(),
        activate_now: true,
      });
      setLabel('');
      setEmail('');
      setApiKey('');
      setCliConfigDir('');
      setBrowserProfile('');
      setGcpProjectId('');
      setAdding(false);
      await refresh();
      setToast('已保存并激活新账号（敏感密钥仅存本机数据库并脱敏展示）');
    } catch (err) {
      setToast(`保存失败：${String(err)}`);
    }
  };

  const handleActivate = async (id: string, name: string) => {
    if (!backendOnline) {
      setItems((prev) => {
        const target = prev.find((x) => x.id === id);
        return prev.map((x) => (target && x.vendor === target.vendor ? { ...x, is_active: x.id === id } : x));
      });
      setToast(`已切换至「${name}」`);
      return;
    }
    await narralumeApi.activateAccount(id);
    await refresh();
    setToast(`已秒切至「${name}」（零重启立即生效）`);
  };

  const handleExhausted = async (id: string) => {
    if (!backendOnline) {
      setToast('离线模式：启动主控端后可标记冷却并自动切至下一备用账号');
      return;
    }
    const res = await narralumeApi.markAccountExhausted(id, 10, true);
    await refresh();
    setToast(res.message);
  };

  const handleResetQuota = async (id: string) => {
    if (!backendOnline) return;
    await narralumeApi.resetAccountQuota(id);
    await refresh();
    setToast('已恢复该账号为可用状态');
  };

  const handleDelete = async (id: string) => {
    if (!backendOnline) {
      setItems((prev) => prev.filter((x) => x.id !== id));
      return;
    }
    await narralumeApi.deleteAccount(id);
    await refresh();
    setToast('已移除该账号配置');
  };

  const handlePolicyChange = async (next: 'local_first' | 'cloud_first' | 'hybrid') => {
    setPolicy(next);
    if (backendOnline) {
      await narralumeApi.setCloudGpuPolicy(next).catch(() => {});
    }
    setToast(`已切换算力优先策略：${POLICY_OPTIONS.find((p) => p.value === next)?.label}`);
  };

  const handleGenerateCloudGpuToken = async () => {
    if (!backendOnline) {
      setGpuBundle({
        colab_notebook_url: 'https://colab.research.google.com/github/ij6540948/NARRALUME-/blob/main/cloud/colab_gpu_verify.ipynb',
        pairing_code: 'NARRALUME-CLOUD-PREVIEW',
        colab_attach_cell: '!python -m narralume_worker.worker_entry --controller-url "https://<你的隧道地址>" --pairing-code "NARRALUME-CLOUD-PREVIEW"',
        tunnel_hint: '启动主控端后将签发一次性云端算力接入令牌。',
      });
      return;
    }
    const bundle = await narralumeApi.issueCloudGpuToken(publicCtrlUrl.trim() || undefined);
    setGpuBundle(bundle);
    setToast('已签发 Google Colab / 云端 GPU 算力机一键接入指令');
  };

  const copyText = (txt: string, msg: string) => {
    navigator.clipboard?.writeText(txt).catch(() => {});
    setToast(msg);
  };

  return (
    <section data-testid="settings-cloud-accounts-panel" className="surface-card space-y-5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-[16px] font-semibold">
            <Users className="h-4 w-4 text-[var(--accent)]" />
            <span>三家 AI 订阅多账号池 & Google 云端短剧（Veo / Flow）与 GPU 福利接入</span>
          </div>
          <p className="mt-1 text-[12.5px] text-[var(--muted)]">
            支持为 Google / Gemini、Claude、OpenAI 各登记任意多个订阅账号，额度用尽时一键秒切或自动故障转移，并直连 Google 赠送的视频与 Colab GPU 福利。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href="https://labs.google/fx/tools/flow"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]"
          >
            <ExternalLink className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>打开 Google Flow</span>
          </a>
          <button
            type="button"
            data-testid="settings-add-account-toggle"
            onClick={() => setAdding((v) => !v)}
            className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12.5px]"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{adding ? '收起表单' : '添加订阅账号'}</span>
          </button>
        </div>
      </div>

      {/* Add Multi-Account Form */}
      {adding && (
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[var(--accent)]/40 bg-[var(--bg)]/65 p-4 text-[12.5px] md:grid-cols-2">
          <div className="space-y-1">
            <div className="text-[var(--muted)]">厂商与平台</div>
            <StudioSelect value={vendor} onValueChange={setVendor} className="w-full" options={VENDOR_OPTIONS} />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">订阅等级</div>
            <StudioSelect value={tier} onValueChange={setTier} className="w-full" options={TIER_OPTIONS} />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">账号别名（顶栏秒切显示名）</div>
            <input
              data-testid="account-label-input"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="例如：Google 主力 Ultra ($199) / Claude 备号"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">绑定邮箱 / 备注（可选）</div>
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@gmail.com"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          <div className="space-y-1 md:col-span-2">
            <div className="text-[var(--muted)]">认证接入方式</div>
            <StudioSelect value={authMode} onValueChange={setAuthMode} className="w-full" options={AUTH_MODE_OPTIONS} />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">【主力】订阅 CLI 独立配置目录（每号填不同路径即可同机登录秒切）</div>
            <input
              value={cliConfigDir}
              onChange={(e) => setCliConfigDir(e.target.value)}
              placeholder="例如：C:\Users\你\.narralume\profiles\google-ultra-1"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">【备用】官方 API Key（可选，仅在订阅通道不可用或手动启用备用时调用）</div>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="留空即可纯走订阅；填写后可作为满额备用通道"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">Chrome / Edge 配置文件（可选，Flow/Colab 切号提示）</div>
            <input
              value={browserProfile}
              onChange={(e) => setBrowserProfile(e.target.value)}
              placeholder="例如：Profile 1 / Google副号"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">Google Veo 模型 / Cloud Project（可选）</div>
            <div className="flex gap-2">
              <input
                value={veoModel}
                onChange={(e) => setVeoModel(e.target.value)}
                placeholder="veo-3.1-fast-generate-preview"
                className="w-1/2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[var(--text)]"
              />
              <input
                value={gcpProjectId}
                onChange={(e) => setGcpProjectId(e.target.value)}
                placeholder="GCP Project ID"
                className="w-1/2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-[var(--text)]"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2 md:col-span-2">
            <button type="button" onClick={() => setAdding(false)} className="rounded-full border border-[var(--border)] px-4 py-1.5">
              取消
            </button>
            <button
              type="button"
              data-testid="account-save-btn"
              onClick={handleAddAccount}
              className="btn-iris rounded-full px-5 py-1.5"
            >
              保存并激活
            </button>
          </div>
        </div>
      )}

      {/* Saved Multi-Account Cards */}
      {items.length > 0 ? (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {items.map((acct) => {
            const cooling = acct.quota_status === 'cooldown' || acct.quota_status === 'exhausted';
            return (
              <div
                key={acct.id}
                className={`space-y-2 rounded-xl border p-4 text-[12.5px] ${
                  acct.is_active ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50' : 'border-[var(--border-subtle)] bg-[var(--bg)]/55'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[var(--text)]">{acct.label}</span>
                      <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[11px] uppercase text-[var(--muted)]">
                        {acct.tier}
                      </span>
                      {acct.is_active && (
                        <span className="flex items-center gap-1 rounded-full bg-[var(--success)]/20 px-2 py-0.5 text-[11px] font-medium text-[var(--success)]">
                          <CheckCircle2 className="h-3 w-3" />
                          当前生效
                        </span>
                      )}
                      {cooling && (
                        <span className="rounded-full bg-[var(--warning)]/20 px-2 py-0.5 text-[11px] text-[var(--warning)]">
                          额度冷却中
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-[11.5px] text-[var(--muted)]">
                      {acct.vendor_name}
                      {acct.account_email ? ` · ${acct.account_email}` : ''} · 已调用 {acct.requests_used} 次
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDelete(acct.id)}
                    title="移除账号"
                    className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--error)]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="flex flex-wrap gap-2 text-[11px] text-[var(--muted-dim)]">
                  {acct.has_api_key && <span className="rounded bg-[var(--surface)] px-2 py-0.5">Key: {acct.api_key_masked}</span>}
                  {acct.cli_config_dir && <span className="rounded bg-[var(--surface)] px-2 py-0.5">{acct.cli_env_var}: {acct.cli_config_dir}</span>}
                  {acct.browser_profile && <span className="rounded bg-[var(--surface)] px-2 py-0.5">浏览器: {acct.browser_profile}</span>}
                  {acct.veo_model && acct.vendor.startsWith('google') && (
                    <span className="rounded bg-[var(--surface)] px-2 py-0.5">Veo: {acct.veo_model}</span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!acct.is_active && (
                    <button
                      type="button"
                      onClick={() => handleActivate(acct.id, acct.label)}
                      className="btn-iris rounded-full px-3.5 py-1 text-[11.5px]"
                    >
                      一键切换为当前号
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleExhausted(acct.id)}
                    className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] hover:border-[var(--accent)]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    <span>额度满 · 自动切下号</span>
                  </button>
                  {cooling && (
                    <button
                      type="button"
                      onClick={() => handleResetQuota(acct.id)}
                      className="flex items-center gap-1 rounded-full border border-[var(--success)]/50 px-3 py-1 text-[11.5px] text-[var(--success)]"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>已重置恢复</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/45 p-4 text-[12.5px] text-[var(--muted)]">
          暂未登记多账号。点击右上角「添加订阅账号」可为 Google/Gemini（支持 2 个以上 Pro/Ultra 号轮换）、Claude、OpenAI 建档；支持 HTTP 429 额度耗尽自动故障转移至下一可用账号。
        </div>
      )}

      {/* External AI Brain Role Assignment (10 heavy cognitive/QC roles -> Claude / Gemini / Codex) */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-[var(--text)]">
              外接 AI 大脑岗位分工（编剧 / 导演 / 视觉质检 / 选片 / 一致性复审 / 爆款拆解）
            </div>
            <div className="text-[11.5px] text-[var(--muted)]">
              所有重推理、看图审片、自动质检与跨文化改编均优先交给外接订阅 AI 大脑承担，省去本地大模型显存与训练负担；满额自动跨账号跨厂商无缝切换。
            </div>
          </div>
          <button
            type="button"
            data-testid="toggle-brain-role-routing"
            onClick={() => setShowRoleRouting((v) => !v)}
            className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
          >
            {showRoleRouting ? '收起岗位分工' : '展开 10 项岗位分工'}
          </button>
        </div>
        {showRoleRouting && (
          <div className="space-y-3 pt-1">
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {BRAIN_ROLES.map((r) => {
                const prof = agents.find((a) => String(a.role) === r.key);
                const skillCount = Number(prof?.total_loaded_skills || 1);
                const stageCount = Array.isArray(prof?.workflow_stages) ? prof.workflow_stages.length : 5;
                const isOpen = editingRole === r.key;
                return (
                  <div key={r.key} className={`space-y-2 rounded-lg border px-3 py-2.5 text-[12px] ${isOpen ? 'border-[var(--accent)] bg-[var(--accent-soft)]/35 md:col-span-2' : 'border-[var(--border-subtle)] bg-[var(--surface)]'}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="font-medium text-[var(--text)]">{r.label}</div>
                        <div className="text-[11px] text-[var(--muted)]">
                          已装载 {skillCount} 套 Skill · {stageCount} 段多步工作流
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <StudioSelect
                          value={roleRouting[r.key] || 'auto'}
                          onValueChange={(v) => handleRoleRouteChange(r.key, v)}
                          className="min-w-[180px]"
                          options={BRAIN_VENDOR_OPTS}
                        />
                        <button
                          type="button"
                          data-testid={`edit-agent-${r.key}`}
                          onClick={() => openAgentEditor(r.key)}
                          className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          {isOpen ? '收起配置' : '提示词与Skill'}
                        </button>
                      </div>
                    </div>

                    {isOpen && prof && (
                      <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="text-[var(--muted)]">岗位工作流：</span>
                          {(Array.isArray(prof.workflow_stages) ? (prof.workflow_stages as string[]) : []).map((st, idx) => (
                            <span key={st} className="rounded-full bg-[var(--bg)] px-2 py-0.5 text-[var(--text)]">
                              {idx + 1}. {st}
                            </span>
                          ))}
                        </div>
                        <div className="space-y-1">
                          <div className="text-[11.5px] font-medium text-[var(--text)]">岗位核心提示词 / 出厂 Skill 规则（可直接修改，绝不写死）</div>
                          <textarea
                            rows={6}
                            value={promptDraft}
                            onChange={(e) => setPromptDraft(e.target.value)}
                            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[11.5px] text-[var(--text)]"
                          />
                        </div>
                        <div className="space-y-1">
                          <div className="text-[11.5px] font-medium text-[var(--text)]">追加长期创作/质检偏好（可选）</div>
                          <input
                            value={customInstrDraft}
                            onChange={(e) => setCustomInstrDraft(e.target.value)}
                            placeholder="例如：优先欧美高冲突爽剧节奏；质检严查手部与字幕乱码"
                            className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[11.5px] text-[var(--text)]"
                          />
                        </div>
                        <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5">
                          <div className="text-[11.5px] font-medium text-[var(--text)]">
                            挂载自定义扩展 Skill（当前自定义：{Array.isArray(prof.custom_skills) ? prof.custom_skills.length : 0} 套）
                          </div>
                          {Array.isArray(prof.custom_skills) && (prof.custom_skills as Array<{ name: string }>).length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {(prof.custom_skills as Array<{ name: string }>).map((cs) => (
                                <span key={cs.name} className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px]">
                                  <span>{cs.name}</span>
                                  <button type="button" onClick={() => handleRemoveAgentSkill(r.key, cs.name)} className="text-[var(--danger)] hover:underline">
                                    移除
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}
                          <div className="flex flex-wrap gap-2">
                            <input
                              value={newSkillName}
                              onChange={(e) => setNewSkillName(e.target.value)}
                              placeholder="自定义 Skill 名称（如：日漫分镜规范）"
                              className="min-w-[180px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11.5px]"
                            />
                            <button
                              type="button"
                              onClick={() => handleAddAgentSkill(r.key)}
                              className="rounded-full border border-[var(--accent)] px-3 py-1 text-[11px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                            >
                              + 添加 Skill
                            </button>
                          </div>
                          <textarea
                            rows={2}
                            value={newSkillContent}
                            onChange={(e) => setNewSkillContent(e.target.value)}
                            placeholder="填写该自定义 Skill 的专业规则、检查清单或风格约束..."
                            className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2 text-[11.5px]"
                          />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap gap-2">
                            <button type="button" onClick={() => handleSaveAgentPrompt(r.key)} className="btn-iris rounded-full px-4 py-1 text-[11.5px]">
                              保存岗位配置
                            </button>
                            <button type="button" onClick={() => handleTestRunAgent(r.key)} className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1 text-[11.5px] hover:border-[var(--accent)]">
                              立即试跑工作流
                            </button>
                            <button type="button" onClick={() => handleResetAgent(r.key)} className="rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] text-[var(--muted)] hover:text-[var(--text)]">
                              恢复出厂 Skill
                            </button>
                          </div>
                          {testRunSummary && <span className="text-[11px] text-[var(--success)]">{testRunSummary}</span>}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Google Cloud GPU Benefit Bridge (Colab A100/L4/T4 + Cloud Shell) */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4 text-[12.5px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-semibold text-[var(--text)]">
            <Cloud className="h-4 w-4 text-[var(--accent)]" />
            <span>Google Colab / Cloud GPU 福利算力接入桥接（白嫖订阅赠送 GPU 算力）</span>
          </div>
          <StudioSelect
            value={policy}
            onValueChange={(v) => handlePolicyChange(v as 'local_first' | 'cloud_first' | 'hybrid')}
            className="min-w-[260px]"
            options={POLICY_OPTIONS}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            value={publicCtrlUrl}
            onChange={(e) => setPublicCtrlUrl(e.target.value)}
            placeholder="可选：主控外部 HTTPS 隧道地址（如 https://xxx.trycloudflare.com，留空默认本机地址）"
            className="min-w-[280px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
          />
          <button
            type="button"
            data-testid="settings-cloud-gpu-token-btn"
            onClick={handleGenerateCloudGpuToken}
            className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px]"
          >
            <Zap className="h-3.5 w-3.5" />
            <span>生成 Colab 算力接入令牌</span>
          </button>
          <a
            href="https://colab.research.google.com/github/ij6540948/NARRALUME-/blob/main/cloud/colab_gpu_verify.ipynb"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12px] hover:border-[var(--accent)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>在 Colab 打开算力本</span>
          </a>
        </div>

        {gpuBundle && (
          <div className="space-y-2 rounded-lg border border-[var(--accent)]/40 bg-[var(--surface)] p-3 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                一次性云端接入码：<code className="timecode font-semibold text-[var(--accent)]">{String(gpuBundle.pairing_code)}</code>
              </span>
              <button
                type="button"
                onClick={() => copyText(String(gpuBundle.colab_attach_cell || ''), '已复制 Colab 算力机启动指令')}
                className="flex items-center gap-1 rounded-full border border-[var(--border)] px-2.5 py-0.5 text-[11.5px] hover:border-[var(--accent)]"
              >
                <Copy className="h-3 w-3" />
                <span>复制接入命令</span>
              </button>
            </div>
            <pre className="whitespace-pre-wrap break-all rounded bg-[var(--bg)] p-2 text-[11px] text-[var(--muted)]">
              {String(gpuBundle.colab_attach_cell || '')}
            </pre>
            <div className="text-[11.5px] text-[var(--muted)]">{String(gpuBundle.tunnel_hint || '')}</div>
          </div>
        )}
      </div>
    </section>
  );
};
