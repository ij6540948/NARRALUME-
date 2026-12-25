export type UiLocale = 'zh' | 'en';

const LOCALE_KEY = 'narralume-locale';

export function loadInitialLocale(): UiLocale {
  if (typeof window === 'undefined') return 'zh';
  return window.localStorage.getItem(LOCALE_KEY) === 'en' ? 'en' : 'zh';
}

export function persistLocale(locale: UiLocale): void {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(LOCALE_KEY, locale);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
  }
}

export const UI_DICT: Record<UiLocale, Record<string, string>> = {
  zh: {
    nav_home: '首页',
    nav_create: '创作',
    nav_projects: '项目',
    nav_viral: '爆款复刻',
    nav_media: '素材',
    nav_media_global: '资产库',
    nav_wall: '监控墙',
    nav_studio: '工作台',
    hero_headline: '把脑海里的光影，拍成一部电影',
    hero_subtitle: '一句话直出剧本、分镜、配音与电影级多轨成片 · 全程可视化并随时人工接管精调',
    start_create: '开始创作',
    start_now: '立即开始',
    continue_editing: '继续制作',
    recommended_badge: '已推荐',
    composer_placeholder: '描述你想拍的故事、镜头画面或商业短片；也可以直接上传图片/视频/音频或点击下方教学样板开始……',
    nav_tools: '工坊',
    nav_packs: '参考包',
    nav_global: '出海',
    nav_ai_team: 'AI团队',
    nav_compute: '算力',
    nav_settings: '设置',
    account_switch: '账号切换',
    mode_guided: '引导制作',
    mode_assisted: 'AI 辅助',
    mode_manual: '专业手动',
    mode_auto: '自动成片',
    export_btn: '导出',
    history_title: '项目版本历史',
    task_center: '任务中心',
    command_palette: '快捷命令面板',
    shortcuts_help: '快捷键与新手引导',
    search_placeholder: '搜索项目、素材或创意...',
    assets_tab: '本地素材库',
    packs_tab: '参考资产包',
    radar_tab: '热点雷达',
    breakdown_tab: '双片逐镜拆解',
    adapt_tab: '跨文化变体与回流',
    grid_view: '网格视图',
    list_view: '列表视图',
    upload_media: '上传视频 / 图片 / 音频',
    fullscreen_preview: '全屏预览',
    popout_window: '独立窗口预览',
    auto_tag: 'AI 智能打标',
    batch_selected: '已选素材',
    copy_to_project: '跨项目复用',
    project_instructions: '项目长期创作指令',
  },
  en: {
    nav_home: 'Home',
    nav_create: 'Create',
    nav_projects: 'Projects',
    nav_viral: 'Viral Studio',
    nav_media: 'Library',
    nav_media_global: 'Assets',
    nav_wall: 'Monitor Wall',
    nav_studio: 'Studio',
    hero_headline: 'Turn the cinema in your mind into a real film',
    hero_subtitle: 'One prompt to script, storyboard, voices, and multi-track master — transparent & editable at every step',
    start_create: 'Start Creating',
    start_now: 'Start Now',
    continue_editing: 'Resume',
    recommended_badge: 'Recommended',
    composer_placeholder: 'Describe your story, scene, or commercial short; or drop an image/video/audio or pick a template below...',
    nav_tools: 'Tools',
    nav_packs: 'Refs',
    nav_global: 'Global',
    nav_ai_team: 'Agents',
    nav_compute: 'GPUs',
    nav_settings: 'Settings',
    account_switch: 'Accounts',
    mode_guided: 'Guided',
    mode_assisted: 'AI Assisted',
    mode_manual: 'Pro Editor',
    mode_auto: 'Auto Film',
    export_btn: 'Export',
    history_title: 'Revision History',
    task_center: 'Task Queue',
    command_palette: 'Command Palette',
    shortcuts_help: 'Shortcuts & Guide',
    search_placeholder: 'Search projects, assets, or ideas...',
    assets_tab: 'Media Library',
    packs_tab: 'Reference Packs',
    radar_tab: 'Trend Radar',
    breakdown_tab: 'Shot Breakdown',
    adapt_tab: 'Adapt & Batch',
    grid_view: 'Grid',
    list_view: 'List',
    upload_media: 'Upload Video / Image / Audio',
    fullscreen_preview: 'Fullscreen',
    popout_window: 'Pop-out Window',
    auto_tag: 'AI Auto-Tag',
    batch_selected: 'Selected',
    copy_to_project: 'Reuse in Project',
    project_instructions: 'Project Creative Instructions',
  },
};

export function tUi(locale: UiLocale, key: string): string {
  return UI_DICT[locale]?.[key] ?? UI_DICT.zh[key] ?? key;
}
