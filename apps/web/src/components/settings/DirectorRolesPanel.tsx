import React, { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Plus, Save, UserCog } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, type DirectorRoleConfig } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const BTN = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const DOC_LABELS: Record<string, string> = {
  'request.json': '项目需求卡', 'story.txt': '故事正文', 'outline.json': '分集大纲', 'script.json': '分场剧本',
  'cast.json': '角色设定', 'art.json': '美术风格', 'storyboard.json': '分镜脚本', 'technical_facts.json': '技术探针事实',
  'film_review.json': '成片审片记录', 'trends.json': '热点趋势库', 'reference.md': '参考拆解', 'recipe.json': '爆款配方', keyframes: '关键帧图像',
};

const formatDocChip = (doc: string) => DOC_LABELS[doc.trim()] ?? sanitizeVisibleText(doc.trim().replace(/\.json$/i, ''));
const parseDocs = (raw: string) => raw.split(/[,，\n]+/).map((s) => s.trim()).filter(Boolean);

interface RoleDraft {
  id: string; name: string; prompt_template: string; skill_ref: string;
  workflow_ref: string; model_slot: string; input_docs_text: string; output_schema: string; enabled: boolean;
}
const EMPTY: RoleDraft = { id: '', name: '', prompt_template: '', skill_ref: '', workflow_ref: 'director.plan', model_slot: 'external_custom', input_docs_text: 'story.txt, outline.json', output_schema: 'QualityReport', enabled: true };
const toDraft = (r: DirectorRoleConfig): RoleDraft => ({
  id: r.id, name: r.name, prompt_template: r.prompt_template ?? '', skill_ref: r.skill_ref ?? '',
  workflow_ref: r.workflow_ref ?? '', model_slot: r.model_slot ?? '', input_docs_text: (r.input_docs ?? []).join(', '),
  output_schema: r.output_schema ?? '', enabled: Boolean(r.enabled),
});

/** Pure config-driven AI director/production role management center (提11). */
export const DirectorRolesPanel: React.FC = () => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { setToast } = useStudioStore();
  const rolesQuery = useQuery({ queryKey: ['director-roles'], queryFn: narralumeApi.listDirectorRoles });
  const roles = rolesQuery.data?.items ?? [];

  const [selectedId, setSelectedId] = useState('');
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<RoleDraft>(EMPTY);

  useEffect(() => {
    if (creating) return;
    const current = roles.find((r) => r.id === selectedId) ?? roles[0];
    if (current) { setSelectedId(current.id); setDraft(toDraft(current)); }
  }, [roles, selectedId, creating]);

  const saveMutation = useMutation({
    mutationFn: () => {
      const body = {
        name: draft.name.trim(), prompt_template: draft.prompt_template.trim(), skill_ref: draft.skill_ref.trim(),
        workflow_ref: draft.workflow_ref.trim(), model_slot: draft.model_slot.trim(),
        input_docs: parseDocs(draft.input_docs_text), output_schema: draft.output_schema.trim(), enabled: draft.enabled,
      };
      return creating ? narralumeApi.createDirectorRole({ id: draft.id.trim(), ...body }) : narralumeApi.updateDirectorRole(selectedId, body);
    },
    onSuccess: async (saved) => {
      setCreating(false);
      setSelectedId(saved.id);
      setDraft(toDraft(saved));
      await cache.invalidateQueries({ queryKey: ['director-roles'] });
      setToast(t('directorRoles.saved', { name: saved.name, defaultValue: '岗位配置「{{name}}」已保存并生效' }));
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => narralumeApi.updateDirectorRole(id, { enabled }),
    onSuccess: async (saved) => {
      await cache.invalidateQueries({ queryKey: ['director-roles'] });
      setToast(saved.enabled ? `已启用「${saved.name}」` : `已停用「${saved.name}」`);
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const pickRole = (role: DirectorRoleConfig) => { setCreating(false); setSelectedId(role.id); setDraft(toDraft(role)); };
  const activeRole = creating ? null : roles.find((r) => r.id === selectedId) ?? null;

  return (
    <div data-testid="director-roles-panel" className="space-y-4 text-[13px] text-[var(--text)]">
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex items-center gap-2.5">
          <UserCog className="h-4.5 w-4.5 text-[var(--accent)]" aria-hidden="true" />
          <div>
            <p className="font-medium text-[var(--text)]">{t('directorRoles.bannerTitle', { defaultValue: '全岗位纯配置驱动，调整即生效' })}</p>
            <p className="text-[12px] text-[var(--muted)]">{t('directorRoles.bannerHint', { defaultValue: '随时修改各岗位职责模板、技能参考、模型槽位与输入资料，或新增自定义岗位。' })}</p>
          </div>
        </div>
        <button type="button" data-testid="director-role-add-btn" onClick={() => { setCreating(true); setDraft(EMPTY); }} className={BTN}>
          <Plus className="h-3.5 w-3.5" aria-hidden="true" /><span>{t('directorRoles.addRole', { defaultValue: '新增自定义岗位' })}</span>
        </button>
      </div>

      {rolesQuery.error && <p role="alert" className="rounded-xl border border-[var(--error)]/50 bg-[var(--error-soft)] px-4 py-3 text-[var(--error)]">{sanitizeVisibleText((rolesQuery.error as Error).message)}</p>}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        <div className="surface-card space-y-1.5 p-3">
          <p className="px-2 pb-1 text-[12px] font-medium text-[var(--muted)]">{t('directorRoles.listHeading', { count: roles.length, defaultValue: '已配置岗位（{{count}}）' })}</p>
          {rolesQuery.isLoading && <p className="flex items-center gap-2 px-2 py-3 text-[12.5px] text-[var(--muted)]"><Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /><span>{t('common.loading', { defaultValue: '正在加载…' })}</span></p>}
          <ul className="space-y-1">
            {roles.map((role) => (
              <li key={role.id} data-testid={`director-role-item-${role.id}`} className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 transition-colors ${!creating && selectedId === role.id ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-transparent hover:bg-[var(--surface-hover)]'}`}>
                <button type="button" onClick={() => pickRole(role)} className="min-w-0 flex-1 text-left">
                  <span className="block truncate font-medium text-[var(--text)]">{sanitizeVisibleText(role.name)}</span>
                  <span className="mt-0.5 block truncate text-[11.5px] text-[var(--muted)]">{role.builtin ? '内置岗位' : '自定义岗位'}</span>
                </button>
                <StudioSwitch ariaLabel={`开关岗位 ${role.name}`} testId={`director-role-toggle-${role.id}`} checked={Boolean(role.enabled)} onCheckedChange={(enabled) => toggleMutation.mutate({ id: role.id, enabled })} />
              </li>
            ))}
          </ul>
        </div>

        <form data-testid="director-role-editor" onSubmit={(e) => { e.preventDefault(); if (draft.name.trim() && (!creating || draft.id.trim())) saveMutation.mutate(); }} className="surface-card space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <div>
              <h3 className="text-[15.5px] font-semibold text-[var(--text)]">{creating ? t('directorRoles.createTitle', { defaultValue: '新建自定义岗位' }) : sanitizeVisibleText(activeRole?.name || '岗位配置')}</h3>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">{creating ? t('directorRoles.createHint', { defaultValue: '填入唯一编号与岗位职责，保存即可生效。' }) : `岗位编号：${activeRole?.id ?? ''}`}</p>
            </div>
            <label className="inline-flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
              <span>{draft.enabled ? '已启用' : '已停用'}</span>
              <StudioSwitch testId="role-enabled-switch" ariaLabel="启用该岗位" checked={draft.enabled} onCheckedChange={(enabled) => setDraft((d) => ({ ...d, enabled }))} />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {creating && <label className="space-y-1"><span className="text-[12px] text-[var(--muted)]">岗位编号（字母/数字/下划线）*</span><input required data-testid="role-id-input" pattern="^[a-zA-Z0-9._-]+$" value={draft.id} onChange={(e) => setDraft((d) => ({ ...d, id: e.target.value }))} placeholder="例如：lighting_director" className={FIELD} /></label>}
            <label className="space-y-1"><span className="text-[12px] text-[var(--muted)]">岗位名称 *</span><input required data-testid="role-name-input" value={draft.name} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} placeholder="例如：灯光指导" className={FIELD} /></label>
            <label className="space-y-1"><span className="text-[12px] text-[var(--muted)]">绑定模型槽位</span><input data-testid="role-model-slot-input" value={draft.model_slot} onChange={(e) => setDraft((d) => ({ ...d, model_slot: e.target.value }))} placeholder="例如：external_director" className={FIELD} /></label>
            <label className="space-y-1"><span className="text-[12px] text-[var(--muted)]">关联工作流环节</span><input value={draft.workflow_ref} onChange={(e) => setDraft((d) => ({ ...d, workflow_ref: e.target.value }))} placeholder="例如：director.plan" className={FIELD} /></label>
            <label className="space-y-1"><span className="text-[12px] text-[var(--muted)]">输出结构约定</span><input value={draft.output_schema} onChange={(e) => setDraft((d) => ({ ...d, output_schema: e.target.value }))} placeholder="例如：ShotList / Script / QualityReport" className={FIELD} /></label>
          </div>

          <label className="block space-y-1"><span className="text-[12px] text-[var(--muted)]">参考技能文档路径</span><input value={draft.skill_ref} onChange={(e) => setDraft((d) => ({ ...d, skill_ref: e.target.value }))} placeholder="例如：vendor/shuohao-skills/skills/novel-storyboard/SKILL.md" className={FIELD} /></label>

          <div className="space-y-2">
            <label className="block space-y-1"><span className="text-[12px] text-[var(--muted)]">输入资料列表（逗号分隔）</span><input value={draft.input_docs_text} onChange={(e) => setDraft((d) => ({ ...d, input_docs_text: e.target.value }))} placeholder="story.txt, outline.json" className={FIELD} /></label>
            {parseDocs(draft.input_docs_text).length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {parseDocs(draft.input_docs_text).map((doc) => (
                  <span key={doc} className="rounded-md border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2 py-0.5 text-[11.5px] text-[var(--muted)]">{formatDocChip(doc)}</span>
                ))}
              </div>
            )}
          </div>

          <label className="block space-y-1">
            <span className="text-[12px] text-[var(--muted)]">岗位职责与提示词模板</span>
            <textarea rows={4} data-testid="role-prompt-input" value={draft.prompt_template} onChange={(e) => setDraft((d) => ({ ...d, prompt_template: e.target.value }))} placeholder="写明这个岗位的判断标准、执行边界与产出要求…" className={FIELD} />
          </label>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
            <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--muted)]"><Check className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" /><span>所有修改落盘到用户配置，不改核心程序</span></span>
            <div className="flex gap-2">
              {creating && roles.length > 0 && <button type="button" onClick={() => pickRole(roles[0])} className={BTN}>{t('common.cancel', { defaultValue: '取消' })}</button>}
              <button type="submit" data-testid="director-role-save-btn" disabled={saveMutation.isPending || !draft.name.trim() || (creating && !draft.id.trim())} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-4 text-[12.5px] font-medium disabled:opacity-50">
                {saveMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>{creating ? t('directorRoles.createSubmit', { defaultValue: '创建岗位' }) : t('directorRoles.saveSubmit', { defaultValue: '保存岗位配置' })}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
