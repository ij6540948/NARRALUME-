import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  Copy,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  Users,
  Zap,
} from 'lucide-react';

import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { formatApiError, narralumeApi } from '@/lib/api';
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
  api_base?: string;
  notes?: string;
  is_active: boolean;
  quota_status: string;
  requests_used: number;
  cooldown_until: string | null;
  auto_failover: boolean;
}

const KNOWN_VENDOR_LABELS: Record<string, string> = {
  google_gemini: 'Google / Gemini（AI Ultra / Pro · 含 Veo 与 Flow）',
  anthropic_claude: 'Anthropic / Claude（Max / Pro 订阅）',
  openai_codex: 'OpenAI / Codex（Pro / Plus 订阅）',
  openai_compatible: 'OpenAI 兼容接口（第三方中转 / 自建端点）',
  ollama: '本地 Ollama 大模型服务',
  google_cloud_gpu: 'Google Colab / Cloud GPU 算力福利账号',
};

const DEFAULT_VENDOR_OPTIONS = [
  { value: 'google_gemini', label: KNOWN_VENDOR_LABELS.google_gemini },
  { value: 'anthropic_claude', label: KNOWN_VENDOR_LABELS.anthropic_claude },
  { value: 'openai_codex', label: KNOWN_VENDOR_LABELS.openai_codex },
  { value: 'google_cloud_gpu', label: KNOWN_VENDOR_LABELS.google_cloud_gpu },
];

function extractAccountApiBase(acct: Partial<AccountItem>): string {
  if (typeof acct.api_base === 'string' && acct.api_base.trim()) return acct.api_base.trim();
  const notes = String(acct.notes || '').trim();
  if (notes) {
    if (notes.startsWith('{')) {
      try {
        const parsed = JSON.parse(notes) as Record<string, unknown>;
        const base = parsed.api_base || parsed.base_url;
        if (typeof base === 'string' && base.trim()) return base.trim();
      } catch {
        // ignore invalid json
      }
    }
    const match = notes.match(/(?:api_base|base_url)\s*[=:]\s*(https?:\/\/\S+)/i);
    if (match?.[1]) return match[1].trim().replace(/[,;"']+$/, '');
  }
  const cliDir = String(acct.cli_config_dir || '').trim();
  if (/^https?:\/\//i.test(cliDir)) return cliDir;
  return '';
}

function mergeApiBaseIntoNotes(existingNotes: string, apiBase: string): string {
  const stripped = (existingNotes || '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*(?:api_base|base_url)\s*[=:]/i.test(line))
    .join('\n')
    .trim();
  const cleanBase = apiBase.trim();
  if (!cleanBase) return stripped;
  return stripped ? `${stripped}\napi_base=${cleanBase}` : `api_base=${cleanBase}`;
}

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
  { value: 'local_first', label: '本地主力显卡优先（云端作备用/加急）' },
  { value: 'cloud_first', label: '优先使用云端订阅算力（Veo / Colab GPU）' },
  { value: 'hybrid', label: '本地与云端算力混合并行' },
];

export const CloudAccountsPanel: React.FC = () => {
  const { backendOnline, setToast, bootstrap } = useStudioStore();
  const [items, setItems] = useState<AccountItem[]>([]);
  const [vendorOptions, setVendorOptions] = useState<Array<{ value: string; label: string }>>(DEFAULT_VENDOR_OPTIONS);
  const [policy, setPolicy] = useState<'local_first' | 'cloud_first' | 'hybrid'>('local_first');
  const [adding, setAdding] = useState(false);
  const [showAdvancedAcct, setShowAdvancedAcct] = useState(false);

  // Add account form
  const [vendor, setVendor] = useState('google_gemini');
  const [label, setLabel] = useState('');
  const [email, setEmail] = useState('');
  const [tier, setTier] = useState('ultra');
  const [authMode, setAuthMode] = useState('official_cli');
  const [apiKey, setApiKey] = useState('');
  const [defaultModel, setDefaultModel] = useState('');
  const [apiBase, setApiBase] = useState('');
  const [cliConfigDir, setCliConfigDir] = useState('');
  const [browserProfile, setBrowserProfile] = useState('');
  const [gcpProjectId, setGcpProjectId] = useState('');
  const [veoModel, setVeoModel] = useState('veo-3.1-fast-generate-preview');

  // Edit existing account form
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [editTier, setEditTier] = useState('pro');
  const [editAuthMode, setEditAuthMode] = useState('official_cli');
  const [editApiKey, setEditApiKey] = useState('');
  const [editDefaultModel, setEditDefaultModel] = useState('');
  const [editApiBase, setEditApiBase] = useState('');
  const [editCliConfigDir, setEditCliConfigDir] = useState('');
  const [editBrowserProfile, setEditBrowserProfile] = useState('');
  const [editGcpProjectId, setEditGcpProjectId] = useState('');
  const [editVeoModel, setEditVeoModel] = useState('');
  const [editAutoFailover, setEditAutoFailover] = useState(true);
  const [editNotes, setEditNotes] = useState('');
  const [savingAccountEdit, setSavingAccountEdit] = useState(false);

  // Cloud GPU bridge token bundle & Specialist Agent Studio
  const [gpuBundle, setGpuBundle] = useState<Record<string, unknown> | null>(null);
  const [publicCtrlUrl, setPublicCtrlUrl] = useState('');
  const [roleRouting, setRoleRouting] = useState<Record<string, string>>({});
  const [showRoleRouting, setShowRoleRouting] = useState(false);
  const [agents, setAgents] = useState<Array<Record<string, unknown>>>([]);
  const [agentsLoading, setAgentsLoading] = useState(true);
  const [departments, setDepartments] = useState<Record<string, string>>({});
  const [activeDept, setActiveDept] = useState<string>('all');
  const [editingRole, setEditingRole] = useState<string | null>(null);
  const [addingAgent, setAddingAgent] = useState(false);
  const [newAgentRole, setNewAgentRole] = useState('');
  const [newAgentTitle, setNewAgentTitle] = useState('');
  const [newAgentDept, setNewAgentDept] = useState('creative_writing');
  const [newAgentPrompt, setNewAgentPrompt] = useState('');
  const [promptDraft, setPromptDraft] = useState('');
  const [customInstrDraft, setCustomInstrDraft] = useState('');
  const [agentEnabledDraft, setAgentEnabledDraft] = useState<boolean>(true);
  const [agentTimeoutDraft, setAgentTimeoutDraft] = useState<number>(30);
  const [agentMaxRetriesDraft, setAgentMaxRetriesDraft] = useState<number>(2);
  const [newSkillName, setNewSkillName] = useState('');
  const [newSkillContent, setNewSkillContent] = useState('');
  const [testRunSummary, setTestRunSummary] = useState<string>('');

  const BRAIN_VENDOR_OPTS = [
    { value: 'auto', label: '自动跟随当前主力订阅（满额跨家轮切）' },
    { value: 'google_gemini', label: '指定 Google Gemini 订阅' },
    { value: 'anthropic_claude', label: '指定 Anthropic Claude 订阅' },
    { value: 'openai_codex', label: '指定 OpenAI Codex 订阅' },
    { value: 'openai_compatible', label: '指定 OpenAI 兼容接口' },
    { value: 'ollama', label: '指定本地 Ollama 大模型' },
  ];

  const refresh = async () => {
    if (!backendOnline) {
      setAgentsLoading(false);
      return;
    }
    try {
      const [res, rr, ag] = await Promise.all([
        narralumeApi.listAccounts(),
        narralumeApi.getCognitionRoleRouting(),
        narralumeApi.listSpecialistAgents(),
      ]);
      setItems((res.items as unknown as AccountItem[]) || []);
      const vendorsMap = (res.vendors && typeof res.vendors === 'object' ? res.vendors : {}) as Record<
        string,
        { name?: string }
      >;
      const vendorKeys = Object.keys(vendorsMap);
      if (vendorKeys.length > 0) {
        const mergedOpts = vendorKeys.map((vk) => ({
          value: vk,
          label: KNOWN_VENDOR_LABELS[vk] || String(vendorsMap[vk]?.name || vk),
        }));
        setVendorOptions(mergedOpts);
      }
      setRoleRouting(rr.routing || {});
      setAgents(ag.items || []);
      setDepartments(ag.departments || {});
      if (res.execution_policy === 'local_first' || res.execution_policy === 'cloud_first' || res.execution_policy === 'hybrid') {
        setPolicy(res.execution_policy);
      }
    } catch (err) {
      setToast(`读取 AI 订阅账号与岗位列表失败：${formatApiError(err)}`, 'error');
    } finally {
      setAgentsLoading(false);
    }
  };

  const handleCreateCustomAgent = async () => {
    if (!backendOnline || !newAgentRole.trim() || !newAgentTitle.trim()) {
      setToast('请填写自定义岗位标识（英文下划线）与中文岗位名称', 'warning');
      return;
    }
    try {
      const created = await narralumeApi.createSpecialistAgent({
        role: newAgentRole.trim(),
        title: newAgentTitle.trim(),
        department: newAgentDept,
        system_prompt: newAgentPrompt.trim(),
      });
      setAgents((prev) => [...prev, created]);
      setAddingAgent(false);
      setNewAgentRole('');
      setNewAgentTitle('');
      setNewAgentPrompt('');
      setToast(`已新增自定义岗位 Agent：${String(created.title)}`, 'success');
    } catch (err) {
      setToast(`新建自定义岗位失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleDeleteCustomAgent = async (roleKey: string) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法移除自定义岗位', 'warning');
      return;
    }
    try {
      await narralumeApi.deleteSpecialistAgent(roleKey);
      setAgents((prev) => prev.filter((a) => String(a.role) !== roleKey));
      if (editingRole === roleKey) setEditingRole(null);
      setToast(`已移除自定义岗位：${roleKey}`, 'success');
    } catch (err) {
      setToast(`移除自定义岗位失败：${formatApiError(err)}`, 'error');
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
    setAgentEnabledDraft(found?.enabled !== false);
    const parsedTimeout = Number(found?.timeout_s);
    setAgentTimeoutDraft(Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 30);
    const parsedRetries = Number(found?.max_retries);
    setAgentMaxRetriesDraft(Number.isFinite(parsedRetries) && parsedRetries >= 0 ? parsedRetries : 2);
    setNewSkillName('');
    setNewSkillContent('');
    setTestRunSummary('');
  };

  const handleToggleAgentEnabled = async (roleKey: string, nextEnabled: boolean) => {
    if (!backendOnline) {
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? { ...a, enabled: nextEnabled } : a)));
      if (editingRole === roleKey) setAgentEnabledDraft(nextEnabled);
      setToast(nextEnabled ? '已启用该岗位（离线预览）' : '已暂停该岗位（离线预览）');
      return;
    }
    try {
      const updated = await narralumeApi.patchSpecialistAgent(roleKey, { enabled: nextEnabled });
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      if (editingRole === roleKey) setAgentEnabledDraft(updated.enabled !== false);
      setToast(nextEnabled ? `已启用岗位「${String(updated.title || roleKey)}」` : `已停用岗位「${String(updated.title || roleKey)}」`, 'success');
    } catch (err) {
      setToast(`切换岗位启用状态失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleSaveAgentPrompt = async (roleKey: string) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法保存岗位配置', 'warning');
      return;
    }
    const safeTimeout = Math.max(5, Math.min(300, Number(agentTimeoutDraft) || 30));
    const safeRetries = Math.max(0, Math.min(10, Math.round(Number(agentMaxRetriesDraft) || 0)));
    setAgentTimeoutDraft(safeTimeout);
    setAgentMaxRetriesDraft(safeRetries);
    try {
      const updated = await narralumeApi.patchSpecialistAgent(roleKey, {
        enabled: agentEnabledDraft,
        timeout_s: safeTimeout,
        max_retries: safeRetries,
        system_prompt_override: promptDraft,
        custom_instructions: customInstrDraft,
      });
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      setToast('已保存该岗位启停状态、超时重试与提示词规则', 'success');
    } catch (err) {
      setToast(`保存岗位配置失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleAddAgentSkill = async (roleKey: string) => {
    if (!backendOnline || !newSkillName.trim() || !newSkillContent.trim()) {
      setToast('请填写自定义技能名称与规则内容', 'warning');
      return;
    }
    try {
      const updated = await narralumeApi.addSpecialistAgentSkill(roleKey, newSkillName.trim(), newSkillContent.trim());
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      setNewSkillName('');
      setNewSkillContent('');
      setToast('已挂载自定义岗位 Skill', 'success');
    } catch (err) {
      setToast(`添加岗位 Skill 失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleRemoveAgentSkill = async (roleKey: string, skillName: string) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法移除 Skill', 'warning');
      return;
    }
    try {
      const updated = await narralumeApi.deleteSpecialistAgentSkill(roleKey, skillName);
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      setToast(`已移除自定义 Skill：${skillName}`, 'success');
    } catch (err) {
      setToast(`移除 Skill 失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleResetAgent = async (roleKey: string) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法恢复出厂配置', 'warning');
      return;
    }
    try {
      const updated = await narralumeApi.resetSpecialistAgent(roleKey);
      setAgents((prev) => prev.map((a) => (String(a.role) === roleKey ? updated : a)));
      setPromptDraft(String(updated.factory_skill_md || ''));
      setCustomInstrDraft('');
      setAgentEnabledDraft(updated.enabled !== false);
      setAgentTimeoutDraft(Number(updated.timeout_s ?? 30));
      setAgentMaxRetriesDraft(Number(updated.max_retries ?? 2));
      setToast('已恢复出厂专业 Skill 与默认工作流', 'success');
    } catch (err) {
      setToast(`恢复默认失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleTestRunAgent = async (roleKey: string) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法试跑岗位工作流', 'warning');
      return;
    }
    try {
      const res = await narralumeApi.testRunSpecialistAgent(roleKey);
      const skills = Array.isArray(res.loaded_skills) ? res.loaded_skills.length : 0;
      const stages = Array.isArray(res.workflow_stages) ? res.workflow_stages.length : 0;
      setTestRunSummary(`试跑完成：已装载 ${skills} 套专业 Skill、${stages} 段工作流（执行通道：${String(res.route_source || 'ready')}，提示词 ${String(res.prompt_chars || 0)} 字符）`);
    } catch (err) {
      const msg = `试跑失败：${formatApiError(err)}`;
      setTestRunSummary(msg);
      setToast(msg, 'error');
    }
  };

  const handleRoleRouteChange = async (roleKey: string, vendorVal: string) => {
    const prevVal = roleRouting[roleKey];
    setRoleRouting((prev) => ({ ...prev, [roleKey]: vendorVal }));
    if (!backendOnline) return;
    try {
      const updated = await narralumeApi.patchCognitionRoleRouting({ [roleKey]: vendorVal });
      setRoleRouting(updated.routing || {});
      setToast('已更新外接 AI 大脑岗位分工', 'success');
    } catch (err) {
      setRoleRouting((prev) => ({ ...prev, [roleKey]: prevVal || 'auto' }));
      setToast(`更新外接 AI 岗位分工失败：${formatApiError(err)}`, 'error');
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
    const cleanApiBase = apiBase.trim();
    const cleanDefaultModel = defaultModel.trim();
    const mergedNotes = mergeApiBaseIntoNotes('', cleanApiBase);
    if (!backendOnline) {
      const localItem: AccountItem = {
        id: `preview-${Date.now()}`,
        vendor,
        vendor_name: vendorOptions.find((v) => v.value === vendor)?.label || vendor,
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
        default_model: cleanDefaultModel,
        api_base: cleanApiBase,
        notes: mergedNotes,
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
      setDefaultModel('');
      setApiBase('');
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
        default_model: cleanDefaultModel,
        api_base: cleanApiBase,
        notes: mergedNotes,
        cli_config_dir: cliConfigDir.trim(),
        browser_profile: browserProfile.trim(),
        gcp_project_id: gcpProjectId.trim(),
        veo_model: veoModel.trim(),
        activate_now: true,
      });
      setLabel('');
      setEmail('');
      setApiKey('');
      setDefaultModel('');
      setApiBase('');
      setCliConfigDir('');
      setBrowserProfile('');
      setGcpProjectId('');
      setAdding(false);
      await refresh();
      await bootstrap();
      setToast('已保存并激活新账号（敏感密钥仅存本机数据库并脱敏展示）', 'success');
    } catch (err) {
      setToast(`保存账号失败：${formatApiError(err)}`, 'error');
    }
  };

  const openEditAccount = (acct: AccountItem) => {
    if (editingAccountId === acct.id) {
      setEditingAccountId(null);
      return;
    }
    setEditingAccountId(acct.id);
    setEditLabel(acct.label || '');
    setEditEmail(acct.account_email || '');
    setEditTier(acct.tier || 'pro');
    setEditAuthMode(acct.auth_mode || 'official_cli');
    setEditApiKey('');
    setEditDefaultModel(acct.default_model || '');
    setEditApiBase(extractAccountApiBase(acct));
    setEditCliConfigDir(acct.cli_config_dir || '');
    setEditBrowserProfile(acct.browser_profile || '');
    setEditGcpProjectId(acct.gcp_project_id || '');
    setEditVeoModel(acct.veo_model || '');
    setEditAutoFailover(acct.auto_failover !== false);
    setEditNotes(acct.notes || '');
  };

  const handleSaveEditAccount = async (acct: AccountItem) => {
    if (!editLabel.trim()) {
      setToast('账号别名不能为空', 'warning');
      return;
    }
    const cleanBase = editApiBase.trim();
    const nextNotes = mergeApiBaseIntoNotes(editNotes, cleanBase);
    if (!backendOnline) {
      setItems((prev) =>
        prev.map((x) =>
          x.id === acct.id
            ? {
                ...x,
                label: editLabel.trim(),
                account_email: editEmail.trim(),
                tier: editTier,
                auth_mode: editAuthMode,
                default_model: editDefaultModel.trim(),
                api_base: cleanBase,
                notes: nextNotes,
                cli_config_dir: editCliConfigDir.trim(),
                browser_profile: editBrowserProfile.trim(),
                gcp_project_id: editGcpProjectId.trim(),
                veo_model: editVeoModel.trim(),
                auto_failover: editAutoFailover,
                has_api_key: editApiKey.trim() ? true : x.has_api_key,
                api_key_masked: editApiKey.trim() ? `${editApiKey.trim().slice(0, 4)}****` : x.api_key_masked,
              }
            : x,
        ),
      );
      setEditingAccountId(null);
      setToast(`离线预览：已更新账号「${editLabel.trim()}」`, 'success');
      return;
    }
    setSavingAccountEdit(true);
    try {
      const payload: Record<string, unknown> = {
        label: editLabel.trim(),
        account_email: editEmail.trim(),
        tier: editTier,
        auth_mode: editAuthMode,
        default_model: editDefaultModel.trim(),
        api_base: cleanBase,
        notes: nextNotes,
        cli_config_dir: editCliConfigDir.trim(),
        browser_profile: editBrowserProfile.trim(),
        gcp_project_id: editGcpProjectId.trim(),
        veo_model: editVeoModel.trim(),
        auto_failover: editAutoFailover,
      };
      if (editApiKey.trim()) {
        payload.api_key = editApiKey.trim();
      }
      await narralumeApi.updateAccount(acct.id, payload);
      setEditingAccountId(null);
      setEditApiKey('');
      await refresh();
      await bootstrap();
      setToast(`已更新账号「${editLabel.trim()}」配置`, 'success');
    } catch (err) {
      setToast(`更新账号失败：${formatApiError(err)}`, 'error');
    } finally {
      setSavingAccountEdit(false);
    }
  };

  const handleActivate = async (id: string, name: string) => {
    if (!backendOnline) {
      setItems((prev) => {
        const target = prev.find((x) => x.id === id);
        return prev.map((x) => (target && x.vendor === target.vendor ? { ...x, is_active: x.id === id } : x));
      });
      setToast(`已切换至「${name}」`, 'success');
      return;
    }
    try {
      await narralumeApi.activateAccount(id);
      await refresh();
      await bootstrap();
      setToast(`已秒切至「${name}」（零重启立即生效）`, 'success');
    } catch (err) {
      setToast(`切换账号失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleExhausted = async (id: string) => {
    if (!backendOnline) {
      setToast('离线模式：启动主控端后可标记冷却并自动切至下一备用账号', 'warning');
      return;
    }
    try {
      const res = await narralumeApi.markAccountExhausted(id, 10, true);
      await refresh();
      await bootstrap();
      setToast(res.message, 'success');
    } catch (err) {
      setToast(`标记额度满并切换失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleResetQuota = async (id: string) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法重置账号配额状态', 'warning');
      return;
    }
    try {
      await narralumeApi.resetAccountQuota(id);
      await refresh();
      await bootstrap();
      setToast('已恢复该账号为可用状态', 'success');
    } catch (err) {
      setToast(`重置账号状态失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleDelete = async (id: string) => {
    if (!backendOnline) {
      setItems((prev) => prev.filter((x) => x.id !== id));
      if (editingAccountId === id) setEditingAccountId(null);
      setToast('已移除本地预览账号', 'success');
      return;
    }
    try {
      await narralumeApi.deleteAccount(id);
      if (editingAccountId === id) setEditingAccountId(null);
      await refresh();
      await bootstrap();
      setToast('已移除该账号配置', 'success');
    } catch (err) {
      setToast(`移除账号失败：${formatApiError(err)}`, 'error');
    }
  };

  const handlePolicyChange = async (next: 'local_first' | 'cloud_first' | 'hybrid') => {
    const prevPolicy = policy;
    setPolicy(next);
    try {
      if (backendOnline) {
        await narralumeApi.setCloudGpuPolicy(next);
      }
      setToast(`已切换算力优先策略：${POLICY_OPTIONS.find((p) => p.value === next)?.label}`, 'success');
    } catch (err) {
      setPolicy(prevPolicy);
      setToast(`切换算力优先策略失败：${formatApiError(err)}`, 'error');
    }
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
    try {
      const bundle = await narralumeApi.issueCloudGpuToken(publicCtrlUrl.trim() || undefined);
      setGpuBundle(bundle);
      setToast('已签发 Google Colab / 云端 GPU 算力机一键接入指令', 'success');
    } catch (err) {
      setToast(`生成云端接入码失败：${formatApiError(err)}`, 'error');
    }
  };

  const copyText = (txt: string, msg: string) => {
    navigator.clipboard?.writeText(txt).catch(() => {});
    setToast(msg);
  };

  return (
    <section data-testid="settings-cloud-accounts-panel" className="surface-card space-y-5 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]">
            <Users className="h-4 w-4 text-[var(--accent)]" />
            <span>AI 订阅多账号池</span>
          </div>
          <p className="mt-1 text-[12.5px] text-[var(--muted)]">
            统一管理 Google / Gemini、Claude、OpenAI 多组订阅账号，额度用尽时一键切换或自动轮换至下一可用账号。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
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
            <StudioSelect value={vendor} onValueChange={setVendor} className="w-full" options={vendorOptions} />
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
          <div className="space-y-1 md:col-span-2">
            <div className="text-[var(--muted)]">官方 API Key（可选，留空默认直走订阅通道）</div>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="留空即可纯走订阅；填写后可作为满额备用通道"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">默认推理模型（可选，留空自动匹配厂商推荐）</div>
            <input
              data-testid="account-default-model-input"
              value={defaultModel}
              onChange={(e) => setDefaultModel(e.target.value)}
              placeholder="例如：gemini/gemini-2.5-pro、gpt-4.1 或 qwen2.5:14b"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          <div className="space-y-1">
            <div className="text-[var(--muted)]">自定义接口地址（OpenAI 兼容 / 本地 Ollama 端点，可选）</div>
            <input
              data-testid="account-api-base-input"
              value={apiBase}
              onChange={(e) => setApiBase(e.target.value)}
              placeholder="例如：http://127.0.0.1:11434/v1 或 https://your-gateway/v1"
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[var(--text)]"
            />
          </div>
          <div className="md:col-span-2">
            <button
              type="button"
              onClick={() => setShowAdvancedAcct((v) => !v)}
              className="text-[11.5px] font-medium text-[var(--accent)] hover:underline"
            >
              {showAdvancedAcct ? '收起高级 CLI / 浏览器 / GCP 参数' : '展开高级参数（独立 CLI 目录 / 浏览器配置 / Veo 模型，一般无需填写）'}
            </button>
          </div>
          {showAdvancedAcct && (
            <>
              <div className="space-y-1">
                <div className="text-[var(--muted)]">订阅 CLI 独立配置目录（可选，多号同机秒切）</div>
                <input
                  value={cliConfigDir}
                  onChange={(e) => setCliConfigDir(e.target.value)}
                  placeholder="例如：C:\Users\你\.narralume\profiles\google-ultra-1"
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
              <div className="space-y-1 md:col-span-2">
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
            </>
          )}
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
            const resolvedBase = extractAccountApiBase(acct);
            const isEditingAcct = editingAccountId === acct.id;
            return (
              <div
                key={acct.id}
                className={`space-y-2 rounded-xl border p-4 text-[12.5px] ${
                  isEditingAcct ? 'md:col-span-2 ' : ''
                }${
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
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      data-testid={`edit-account-${acct.id}`}
                      onClick={() => openEditAccount(acct)}
                      title="编辑账号配置"
                      className={`rounded-lg p-1 ${
                        isEditingAcct
                          ? 'bg-[var(--accent)]/15 text-[var(--accent)]'
                          : 'text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--accent)]'
                      }`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(acct.id)}
                      title="移除账号"
                      className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--surface)] hover:text-[var(--error)]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2 text-[11px] text-[var(--muted-dim)]">
                  {acct.default_model && <span className="rounded bg-[var(--surface)] px-2 py-0.5">模型: {acct.default_model}</span>}
                  {resolvedBase && <span className="rounded bg-[var(--surface)] px-2 py-0.5">接口: {resolvedBase}</span>}
                  {acct.has_api_key && <span className="rounded bg-[var(--surface)] px-2 py-0.5">Key: {acct.api_key_masked}</span>}
                  {acct.cli_config_dir && <span className="rounded bg-[var(--surface)] px-2 py-0.5">{acct.cli_env_var}: {acct.cli_config_dir}</span>}
                  {acct.browser_profile && <span className="rounded bg-[var(--surface)] px-2 py-0.5">浏览器: {acct.browser_profile}</span>}
                  {acct.veo_model && acct.vendor.startsWith('google') && (
                    <span className="rounded bg-[var(--surface)] px-2 py-0.5">Veo: {acct.veo_model}</span>
                  )}
                </div>

                {isEditingAcct && (
                  <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--surface)] p-3 text-[12px] md:grid-cols-2">
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--muted)]">账号别名</div>
                      <input
                        value={editLabel}
                        onChange={(e) => setEditLabel(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--muted)]">绑定邮箱 / 备注</div>
                      <input
                        value={editEmail}
                        onChange={(e) => setEditEmail(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--muted)]">订阅等级</div>
                      <StudioSelect value={editTier} onValueChange={setEditTier} className="w-full" options={TIER_OPTIONS} />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--muted)]">认证接入方式</div>
                      <StudioSelect value={editAuthMode} onValueChange={setEditAuthMode} className="w-full" options={AUTH_MODE_OPTIONS} />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--muted)]">默认推理模型</div>
                      <input
                        value={editDefaultModel}
                        onChange={(e) => setEditDefaultModel(e.target.value)}
                        placeholder="例如：gemini/gemini-2.5-pro、gpt-4.1、qwen2.5:14b"
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--muted)]">自定义接口地址（OpenAI 兼容 / Ollama）</div>
                      <input
                        value={editApiBase}
                        onChange={(e) => setEditApiBase(e.target.value)}
                        placeholder="http://127.0.0.1:11434/v1 或 https://..."
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                      />
                    </div>
                    <div className="space-y-1 md:col-span-2">
                      <div className="text-[11px] text-[var(--muted)]">更新访问密钥（留空则保持当前密钥不变）</div>
                      <input
                        type="password"
                        value={editApiKey}
                        onChange={(e) => setEditApiKey(e.target.value)}
                        placeholder={acct.has_api_key ? `当前已存：${acct.api_key_masked}（留空不改）` : '留空即可纯走订阅'}
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--muted)]">CLI 独立配置目录</div>
                      <input
                        value={editCliConfigDir}
                        onChange={(e) => setEditCliConfigDir(e.target.value)}
                        className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                      />
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--muted)]">浏览器配置 / Veo 模型</div>
                      <div className="flex gap-2">
                        <input
                          value={editBrowserProfile}
                          onChange={(e) => setEditBrowserProfile(e.target.value)}
                          placeholder="浏览器配置"
                          className="w-1/2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                        />
                        <input
                          value={editVeoModel}
                          onChange={(e) => setEditVeoModel(e.target.value)}
                          placeholder="Veo 模型"
                          className="w-1/2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 md:col-span-2">
                      <label className="flex items-center gap-2 text-[11.5px] text-[var(--text)]">
                        <StudioSwitch checked={editAutoFailover} onCheckedChange={setEditAutoFailover} />
                        <span>满额自动轮切至同厂商健康备用号</span>
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingAccountId(null)}
                          className="rounded-full border border-[var(--border)] px-3.5 py-1 text-[11.5px]"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          data-testid={`save-account-${acct.id}`}
                          disabled={savingAccountEdit}
                          onClick={() => void handleSaveEditAccount(acct)}
                          className="btn-iris rounded-full px-4 py-1 text-[11.5px] disabled:opacity-50"
                        >
                          {savingAccountEdit ? '保存中…' : '保存修改'}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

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
          暂未添加 AI 订阅账号。点击右上角「添加订阅账号」可为 Google / Gemini、Claude、OpenAI 建档，额度用尽时自动轮换至下一可用账号。
        </div>
      )}

      {/* External AI Brain Full-Studio 30-Agent Role Assignment & Custom Agent Workbench */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-[var(--text)]">
              全工种外接 AI 岗位与 Agent 工作台（内置 {agents.length || 30} 岗 · 开箱自动调度 · 支持自定义增删）
            </div>
            <div className="text-[11.5px] text-[var(--muted)]">
              默认全自动运行无需配置：策划/编剧/分镜/视觉/配音/剪辑/爆款复创/好坏片自动质检分流均优先由外接订阅 AI 大脑承担，满额自动跨账号跨厂商轮切。
            </div>
          </div>
          <button
            type="button"
            data-testid="toggle-brain-role-routing"
            onClick={() => setShowRoleRouting((v) => !v)}
            className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
          >
            {showRoleRouting ? '收起岗位工作台' : `展开 ${agents.length || 30} 项 AI 岗位`}
          </button>
        </div>
        {showRoleRouting && (
          <div className="space-y-3 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setActiveDept('all')}
                  className={`rounded-full px-2.5 py-1 text-[11px] ${activeDept === 'all' ? 'bg-[var(--accent)] text-[var(--on-accent)]' : 'border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'}`}
                >
                  全部 ({agentsLoading && agents.length === 0 ? '加载中…' : agents.length})
                </button>
                {Object.entries(departments).map(([dk, dl]) => (
                  <button
                    key={dk}
                    type="button"
                    onClick={() => setActiveDept(dk)}
                    className={`rounded-full px-2.5 py-1 text-[11px] ${activeDept === dk ? 'bg-[var(--accent)] text-[var(--on-accent)]' : 'border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'}`}
                  >
                    {dl} ({agents.filter((a) => String(a.department) === dk).length})
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setAddingAgent((v) => !v)}
                className="rounded-full border border-[var(--accent)] px-3 py-1 text-[11px] text-[var(--accent)] hover:bg-[var(--accent-soft)]"
              >
                {addingAgent ? '取消新建' : '+ 新建自定义岗位 Agent'}
              </button>
            </div>

            {addingAgent && (
              <div className="grid grid-cols-1 gap-2 rounded-lg border border-[var(--accent)]/50 bg-[var(--surface)] p-3 text-[12px] md:grid-cols-3">
                <input
                  value={newAgentRole}
                  onChange={(e) => setNewAgentRole(e.target.value)}
                  placeholder="岗位英文标识（如 anime_fight_director）"
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[11.5px]"
                />
                <input
                  value={newAgentTitle}
                  onChange={(e) => setNewAgentTitle(e.target.value)}
                  placeholder="中文岗位名（如 动漫动作打戏分镜师）"
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[11.5px]"
                />
                <select
                  value={newAgentDept}
                  onChange={(e) => setNewAgentDept(e.target.value)}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--text)]"
                >
                  {Object.entries(departments).map(([dk, dl]) => (
                    <option key={dk} value={dk}>
                      {dl}
                    </option>
                  ))}
                </select>
                <textarea
                  rows={2}
                  value={newAgentPrompt}
                  onChange={(e) => setNewAgentPrompt(e.target.value)}
                  placeholder="填写该自定义岗位的核心职责、工作流规则与输出要求..."
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2 text-[11.5px] md:col-span-3"
                />
                <div className="flex justify-end md:col-span-3">
                  <button type="button" onClick={handleCreateCustomAgent} className="btn-iris rounded-full px-4 py-1 text-[11.5px]">
                    保存并启用新岗位
                  </button>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {agents
                .filter((prof) => activeDept === 'all' || String(prof.department) === activeDept)
                .map((prof) => {
                  const roleKey = String(prof.role);
                  const skillCount = Number(prof.total_loaded_skills || 1);
                  const stageCount = Array.isArray(prof.workflow_stages) ? prof.workflow_stages.length : 5;
                  const isOpen = editingRole === roleKey;
                  const isCustom = Boolean(prof.is_custom_agent);
                  const isEnabled = prof.enabled !== false;
                  const agentTimeout = Number(prof.timeout_s ?? 30);
                  const agentRetries = Number(prof.max_retries ?? 2);
                  return (
                    <div key={roleKey} className={`space-y-2 rounded-lg border px-3 py-2.5 text-[12px] ${isOpen ? 'border-[var(--accent)] bg-[var(--accent-soft)]/35 md:col-span-2' : 'border-[var(--border-subtle)] bg-[var(--surface)]'} ${!isEnabled ? 'opacity-75' : ''}`}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-1.5 font-medium text-[var(--text)]">
                            <span>{String(prof.title || roleKey)}</span>
                            <span className="rounded bg-[var(--bg)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">{String(prof.department_label || '')}</span>
                            {!isEnabled && (
                              <span className="rounded bg-[var(--error)]/15 px-1.5 py-0.5 text-[10px] text-[var(--error)]">已停用</span>
                            )}
                          </div>
                          <div className="text-[11px] text-[var(--muted)]">
                            已装载 {skillCount} 套 Skill · {stageCount} 段多步工作流 · 超时 {agentTimeout}s · 重试 {agentRetries} 次
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <StudioSwitch
                            checked={isEnabled}
                            onCheckedChange={(checked) => void handleToggleAgentEnabled(roleKey, checked)}
                            aria-label={`启用或停用 ${String(prof.title || roleKey)}`}
                          />
                          <StudioSelect
                            value={roleRouting[roleKey] || 'auto'}
                            onValueChange={(v) => handleRoleRouteChange(roleKey, v)}
                            className="min-w-[170px]"
                            options={BRAIN_VENDOR_OPTS}
                          />
                          <button
                            type="button"
                            data-testid={`edit-agent-${roleKey}`}
                            onClick={() => openAgentEditor(roleKey)}
                            className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                          >
                            {isOpen ? '收起配置' : '提示词与Skill'}
                          </button>
                          {isCustom && (
                            <button
                              type="button"
                              onClick={() => handleDeleteCustomAgent(roleKey)}
                              className="rounded-full border border-[var(--error)]/40 px-2 py-1 text-[11px] text-[var(--error)]"
                            >
                              删
                            </button>
                          )}
                        </div>
                      </div>

                      {isOpen && (
                        <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                          <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2.5 sm:grid-cols-3">
                            <label className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--text)]">
                              <span>启用该岗位自动参与协作</span>
                              <StudioSwitch checked={agentEnabledDraft} onCheckedChange={setAgentEnabledDraft} />
                            </label>
                            <label className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--text)]">
                              <span className="text-[var(--muted)]">单次超时 (秒)</span>
                              <input
                                type="number"
                                data-testid={`agent-timeout-${roleKey}`}
                                min={5}
                                max={300}
                                step={5}
                                value={agentTimeoutDraft}
                                onChange={(e) => setAgentTimeoutDraft(Number(e.target.value))}
                                className="timecode w-20 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-right text-[11.5px] text-[var(--text)]"
                              />
                            </label>
                            <label className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--text)]">
                              <span className="text-[var(--muted)]">失败最大重试</span>
                              <input
                                type="number"
                                data-testid={`agent-max-retries-${roleKey}`}
                                min={0}
                                max={10}
                                step={1}
                                value={agentMaxRetriesDraft}
                                onChange={(e) => setAgentMaxRetriesDraft(Number(e.target.value))}
                                className="timecode w-20 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-right text-[11.5px] text-[var(--text)]"
                              />
                            </label>
                          </div>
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
                                    <button type="button" onClick={() => handleRemoveAgentSkill(roleKey, cs.name)} className="text-[var(--error)] hover:underline">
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
                                onClick={() => handleAddAgentSkill(roleKey)}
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
                              <button type="button" onClick={() => handleSaveAgentPrompt(roleKey)} className="btn-iris rounded-full px-4 py-1 text-[11.5px]">
                                保存岗位配置
                              </button>
                              <button type="button" onClick={() => handleTestRunAgent(roleKey)} className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1 text-[11.5px] hover:border-[var(--accent)]">
                                立即试跑工作流
                              </button>
                              {!isCustom && (
                                <button type="button" onClick={() => handleResetAgent(roleKey)} className="rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] text-[var(--muted)] hover:text-[var(--text)]">
                                  恢复出厂 Skill
                                </button>
                              )}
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

      {/* Cloud GPU Extension Bridge (Google Colab / Cloud GPU) */}
      <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4 text-[12.5px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 font-semibold text-[var(--text)]">
            <Cloud className="h-4 w-4 text-[var(--accent)]" />
            <span>云端扩展算力桥接（Google Colab / Cloud GPU）</span>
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
            placeholder="可选：填写远程主控访问地址（局域网或本机使用可留空）"
            className="min-w-[280px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
          />
          <button
            type="button"
            data-testid="settings-cloud-gpu-token-btn"
            onClick={handleGenerateCloudGpuToken}
            className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px]"
          >
            <Zap className="h-3.5 w-3.5" />
            <span>生成云端接入码</span>
          </button>
          <a
            href="https://colab.research.google.com/github/ij6540948/NARRALUME-/blob/main/cloud/colab_gpu_verify.ipynb"
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12px] hover:border-[var(--accent)]"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span>打开云端算力工作簿</span>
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
