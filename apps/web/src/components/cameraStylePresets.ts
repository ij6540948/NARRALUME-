export type CameraMotionId =
  | 'dolly_in'
  | 'dolly_out'
  | 'pan'
  | 'truck'
  | 'orbit'
  | 'follow'
  | 'overhead'
  | 'static';

export interface CameraMotionPreset {
  id: CameraMotionId;
  labelKey: string;
  label: string;
  hintKey: string;
  hint: string;
  promptPhrase: string;
}

export interface VisualStyleSwatch {
  id: string;
  labelKey: string;
  label: string;
  hintKey: string;
  hint: string;
  tokenA: string;
  tokenB: string;
  promptPhrase: string;
  lookMatchKeywords: string[];
}

export const CAMERA_MOTION_PRESETS: readonly CameraMotionPreset[] = [
  { id: 'dolly_in', labelKey: 'cameraStyle.motion.dolly_in', label: '推镜头', hintKey: 'cameraStyle.hint.dolly_in', hint: '镜头前推聚焦情绪', promptPhrase: '镜头平稳前推靠近主体' },
  { id: 'dolly_out', labelKey: 'cameraStyle.motion.dolly_out', label: '拉镜头', hintKey: 'cameraStyle.hint.dolly_out', hint: '缓缓后拉展开环境', promptPhrase: '镜头缓慢后拉交代周围空间' },
  { id: 'pan', labelKey: 'cameraStyle.motion.pan', label: '摇镜头', hintKey: 'cameraStyle.hint.pan', hint: '定点横摇扫视景别', promptPhrase: '固定机位平稳水平横摇扫过场景' },
  { id: 'truck', labelKey: 'cameraStyle.motion.truck', label: '移镜头', hintKey: 'cameraStyle.hint.truck', hint: '平行横移丝滑运镜', promptPhrase: '镜头沿轨道横向平移推进视差' },
  { id: 'orbit', labelKey: 'cameraStyle.motion.orbit', label: '环绕', hintKey: 'cameraStyle.hint.orbit', hint: '弧线环绕立体呈现', promptPhrase: '镜头围绕主体平稳弧线环绕' },
  { id: 'follow', labelKey: 'cameraStyle.motion.follow', label: '跟拍', hintKey: 'cameraStyle.hint.follow', hint: '贴身随行动态节奏', promptPhrase: '手持稳定跟拍随主体向前移动' },
  { id: 'overhead', labelKey: 'cameraStyle.motion.overhead', label: '俯拍', hintKey: 'cameraStyle.hint.overhead', hint: '高空俯瞰交代格局', promptPhrase: '高位俯拍展现整体动线与空间关系' },
  { id: 'static', labelKey: 'cameraStyle.motion.static', label: '固定', hintKey: 'cameraStyle.hint.static', hint: '稳重构图专注表演', promptPhrase: '固定三脚架沉稳构图专注画面表演' },
] as const;

export const VISUAL_STYLE_SWATCHES: readonly VisualStyleSwatch[] = [
  { id: 'cinematic_realism', labelKey: 'cameraStyle.style.cinematic_realism', label: '写实电影', hintKey: 'cameraStyle.styleHint.cinematic_realism', hint: '自然景深与克制影调', tokenA: 'var(--swatch-cinema-a)', tokenB: 'var(--swatch-cinema-b)', promptPhrase: '写实电影质感，自然柔光与层次景深', lookMatchKeywords: ['写实', '电影', '真实'] },
  { id: 'urban_night', labelKey: 'cameraStyle.style.urban_night', label: '都市夜色', hintKey: 'cameraStyle.styleHint.urban_night', hint: '深蓝夜幕与冷暖街灯', tokenA: 'var(--swatch-night-a)', tokenB: 'var(--swatch-night-b)', promptPhrase: '都市夜景冷暖光影，湿润反光质感', lookMatchKeywords: ['夜', '都市', '暗调'] },
  { id: 'ink_wash', labelKey: 'cameraStyle.style.ink_wash', label: '水墨国风', hintKey: 'cameraStyle.styleHint.ink_wash', hint: '留白意境与墨韵层次', tokenA: 'var(--swatch-ink-a)', tokenB: 'var(--swatch-ink-b)', promptPhrase: '东方水墨国风，宣纸留白与淡雅晕染', lookMatchKeywords: ['水墨', '国风', '国画'] },
  { id: 'warm_film', labelKey: 'cameraStyle.style.warm_film', label: '暖光胶片', hintKey: 'cameraStyle.styleHint.warm_film', hint: '怀旧颗粒与柔和逆光', tokenA: 'var(--swatch-warm-a)', tokenB: 'var(--swatch-warm-b)', promptPhrase: '复古胶片暖色影调，细腻颗粒与逆光轮廓', lookMatchKeywords: ['胶片', '复古', '暖'] },
  { id: 'cyber_neon', labelKey: 'cameraStyle.style.cyber_neon', label: '清冷霓虹', hintKey: 'cameraStyle.styleHint.cyber_neon', hint: '高反差青蓝未来感', tokenA: 'var(--swatch-neon-a)', tokenB: 'var(--swatch-neon-b)', promptPhrase: '未来都市青蓝霓虹光影，利落高反差构图', lookMatchKeywords: ['赛博', '霓虹', '科幻'] },
  { id: 'fresh_daylight', labelKey: 'cameraStyle.style.fresh_daylight', label: '清透日光', hintKey: 'cameraStyle.styleHint.fresh_daylight', hint: '明快通透空气感', tokenA: 'var(--swatch-fresh-a)', tokenB: 'var(--swatch-fresh-b)', promptPhrase: '通透自然日光，明快清新的空气感影调', lookMatchKeywords: ['清新', '日系', '日光'] },
  { id: 'doc_cool', labelKey: 'cameraStyle.style.doc_cool', label: '纪实冷调', hintKey: 'cameraStyle.styleHint.doc_cool', hint: '真实克制纪录片味', tokenA: 'var(--swatch-doc-a)', tokenB: 'var(--swatch-doc-b)', promptPhrase: '纪实纪录片风格，自然环境光与真实质感', lookMatchKeywords: ['纪实', '纪录', '冷调'] },
  { id: 'stylized_anime', labelKey: 'cameraStyle.style.stylized_anime', label: '精致动画', hintKey: 'cameraStyle.styleHint.stylized_anime', hint: '清晰线条与通透赛璐珞', tokenA: 'var(--swatch-anime-a)', tokenB: 'var(--swatch-anime-b)', promptPhrase: '精致二维剧场版动画质感，干净光影分层', lookMatchKeywords: ['动画', '二次元', '漫画'] },
] as const;
