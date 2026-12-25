export type ProductionScope =
  | 'single_specialty'
  | 'single_shot'
  | 'single_clip'
  | 'single_video'
  | 'single_episode'
  | 'selected_episodes'
  | 'full_series'
  | 'multi_series_queue'
  | 'batch_variants';

export type CreationSource =
  | 'original'
  | 'existing_script'
  | 'unfinished_script'
  | 'novel_split'
  | 'single_reference'
  | 'reference_series'
  | 'viral_structure'
  | 'multi_reference'
  | 'overseas_localize'
  | 'existing_project_recipe';

export type ProductionStrategy =
  | 'script_first'
  | 'progressive_creation'
  | 'low_cost_validation'
  | 'partial_trial'
  | 'pilot_then_scale'
  | 'rolling_writing'
  | 'rolling_production'
  | 'efficiency_first'
  | 'quality_first'
  | 'multi_variant'
  | 'verified_recipe_direct';

export interface ScenarioPreset {
  id: string;
  label: string;
  summary: string;
  scope: ProductionScope;
  source: CreationSource;
  strategy: ProductionStrategy;
  pilotGateAfter: number;
  aspect: string;
  durationSeconds: number;
}

export const WORKBENCH_PRESETS: ScenarioPreset[] = [
  { id: 'fast_variants', label: '快反变体', summary: '爆款结构快速产出多版本并行试水', scope: 'batch_variants', source: 'viral_structure', strategy: 'multi_variant', pilotGateAfter: 0, aspect: '9:16', durationSeconds: 30 },
  { id: 'single_episode', label: '单集精拍', summary: '原创或完整剧本高质精磨出品', scope: 'single_episode', source: 'original', strategy: 'quality_first', pilotGateAfter: 1, aspect: '9:16', durationSeconds: 60 },
  { id: 'full_series', label: '整剧连拍', summary: '长篇小说拆集后试制确认再量产', scope: 'full_series', source: 'novel_split', strategy: 'pilot_then_scale', pilotGateAfter: 1, aspect: '9:16', durationSeconds: 90 },
  { id: 'viral_adapt', label: '爆款结构改编', summary: '提取节奏与情绪曲线渐进式重构', scope: 'single_video', source: 'viral_structure', strategy: 'progressive_creation', pilotGateAfter: 0, aspect: '9:16', durationSeconds: 45 },
  { id: 'golden_direct', label: '黄金配方直拍', summary: '复用已验证高转化配方直接开工', scope: 'single_episode', source: 'existing_project_recipe', strategy: 'verified_recipe_direct', pilotGateAfter: 0, aspect: '9:16', durationSeconds: 45 },
  { id: 'overseas_dub', label: '海外本土化', summary: '多集跨语种表达与译制节奏适配', scope: 'selected_episodes', source: 'overseas_localize', strategy: 'efficiency_first', pilotGateAfter: 1, aspect: '9:16', durationSeconds: 60 },
];

export const SCOPE_ITEMS: Array<{ id: ProductionScope; label: string; primary?: boolean }> = [
  { id: 'single_specialty', label: '单项专业任务' },
  { id: 'single_shot', label: '单镜头', primary: true },
  { id: 'single_clip', label: '单片段' },
  { id: 'single_video', label: '单条视频', primary: true },
  { id: 'single_episode', label: '单集', primary: true },
  { id: 'selected_episodes', label: '指定多集', primary: true },
  { id: 'full_series', label: '整部剧', primary: true },
  { id: 'multi_series_queue', label: '多剧排队连拍' },
  { id: 'batch_variants', label: '批量变体与多版本', primary: true },
];

export const SOURCE_ITEMS: Array<{ id: CreationSource; label: string; primary?: boolean }> = [
  { id: 'original', label: '原创创意', primary: true },
  { id: 'existing_script', label: '已有完整剧本' },
  { id: 'unfinished_script', label: '未完成剧本续写' },
  { id: 'novel_split', label: '小说与长篇改编', primary: true },
  { id: 'single_reference', label: '单条参考作品' },
  { id: 'reference_series', label: '整部参考剧', primary: true },
  { id: 'viral_structure', label: '爆款结构改编', primary: true },
  { id: 'multi_reference', label: '多参考融合' },
  { id: 'overseas_localize', label: '翻拍与海外本土化' },
  { id: 'existing_project_recipe', label: '已有工程与黄金配方', primary: true },
];

export const STRATEGY_ITEMS: Array<{ id: ProductionStrategy; label: string; policyPreset: string; primary?: boolean }> = [
  { id: 'script_first', label: '完整剧本先行', policyPreset: 'script_first', primary: true },
  { id: 'progressive_creation', label: '渐进式创作', policyPreset: 'progressive', primary: true },
  { id: 'low_cost_validation', label: '低成本方向验证', policyPreset: 'low_cost_probe' },
  { id: 'partial_trial', label: '部分试稿', policyPreset: 'partial_trial' },
  { id: 'pilot_then_scale', label: '样片确认后量产', policyPreset: 'pilot_scale', primary: true },
  { id: 'rolling_writing', label: '滚动编剧', policyPreset: 'rolling_writing' },
  { id: 'rolling_production', label: '滚动制作', policyPreset: 'rolling_production' },
  { id: 'efficiency_first', label: '效率优先', policyPreset: 'speed', primary: true },
  { id: 'quality_first', label: '精品优先', policyPreset: 'quality', primary: true },
  { id: 'multi_variant', label: '多版本并行', policyPreset: 'variants' },
  { id: 'verified_recipe_direct', label: '已验证配方直拍', policyPreset: 'golden_recipe', primary: true },
];
