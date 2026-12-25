export type ProductionScope =
  | 'single_shot'
  | 'single_video'
  | 'single_episode'
  | 'selected_episodes'
  | 'full_series'
  | 'multi_series_queue'
  | 'batch_variants';

export type CreationSource =
  | 'original'
  | 'existing_script'
  | 'novel_split'
  | 'single_reference'
  | 'reference_series'
  | 'viral_structure'
  | 'multi_reference'
  | 'overseas_localize';

export type ProductionStrategy =
  | 'script_first'
  | 'rolling_progressive'
  | 'pilot_then_scale'
  | 'efficiency_first'
  | 'quality_first'
  | 'multi_variant';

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
  { id: 'fast_variants', label: '快反变体', summary: '爆款结构快速产出多版本试水', scope: 'batch_variants', source: 'viral_structure', strategy: 'multi_variant', pilotGateAfter: 0, aspect: '9:16', durationSeconds: 30 },
  { id: 'single_episode', label: '单集精拍', summary: '原创或单集剧本高质精磨', scope: 'single_episode', source: 'original', strategy: 'quality_first', pilotGateAfter: 1, aspect: '9:16', durationSeconds: 60 },
  { id: 'full_series', label: '整剧连拍', summary: '长篇小说拆集后试制确认再量产', scope: 'full_series', source: 'novel_split', strategy: 'pilot_then_scale', pilotGateAfter: 1, aspect: '9:16', durationSeconds: 90 },
  { id: 'viral_adapt', label: '爆款结构改编', summary: '提取节奏与情绪曲线原创重构', scope: 'single_video', source: 'viral_structure', strategy: 'rolling_progressive', pilotGateAfter: 0, aspect: '9:16', durationSeconds: 45 },
  { id: 'multi_blend', label: '多参考融合', summary: '汇集多条爆款长处融合出品', scope: 'batch_variants', source: 'multi_reference', strategy: 'multi_variant', pilotGateAfter: 0, aspect: '9:16', durationSeconds: 45 },
  { id: 'overseas_dub', label: '海外本土化', summary: '多集跨语种表达与节奏适配', scope: 'selected_episodes', source: 'overseas_localize', strategy: 'efficiency_first', pilotGateAfter: 1, aspect: '9:16', durationSeconds: 60 },
];

export const SCOPE_ITEMS: Array<{ id: ProductionScope; label: string }> = [
  { id: 'single_shot', label: '单镜头' },
  { id: 'single_video', label: '单条视频' },
  { id: 'single_episode', label: '单集' },
  { id: 'selected_episodes', label: '指定多集' },
  { id: 'full_series', label: '整部剧' },
  { id: 'multi_series_queue', label: '多剧排队' },
  { id: 'batch_variants', label: '批量变体' },
];

export const SOURCE_ITEMS: Array<{ id: CreationSource; label: string }> = [
  { id: 'original', label: '原创' },
  { id: 'existing_script', label: '已有剧本' },
  { id: 'novel_split', label: '长篇小说拆集' },
  { id: 'single_reference', label: '单条参考' },
  { id: 'reference_series', label: '整部参考剧' },
  { id: 'viral_structure', label: '爆款结构改编' },
  { id: 'multi_reference', label: '多参考融合' },
  { id: 'overseas_localize', label: '海外译制' },
];

export const STRATEGY_ITEMS: Array<{ id: ProductionStrategy; label: string; policyPreset: string }> = [
  { id: 'script_first', label: '完整剧本先行', policyPreset: 'script_first' },
  { id: 'rolling_progressive', label: '渐进式滚动创作', policyPreset: 'balanced' },
  { id: 'pilot_then_scale', label: '样片确认后量产', policyPreset: 'pilot_scale' },
  { id: 'efficiency_first', label: '效率优先', policyPreset: 'speed' },
  { id: 'quality_first', label: '精品优先', policyPreset: 'quality' },
  { id: 'multi_variant', label: '多版本变体', policyPreset: 'variants' },
];
