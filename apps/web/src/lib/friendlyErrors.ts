/**
 * Commercial-grade novice-friendly copy & error sanitizer.
 * Translates raw runtime exceptions, ComfyUI loader/node names, backend engine chains,
 * and internal beat-role enum keys into calm, clear Chinese guidance for creators.
 */

const BEAT_ROLE_LABELS: Record<string, string> = {
  golden_3s_hook: '黄金 3 秒钩子',
  hook_3s: '黄金 3 秒钩子',
  hook: '开场钩子',
  setup: '开场建立',
  inciting_incident: '冲突引爆',
  beat_escalation: '冲突递进',
  escalation: '张力升级',
  midpoint: '中段转折',
  plot_reversal: '核心反转',
  reversal: '剧情反转',
  twist: '意外反转',
  climax: '高潮爆发',
  climax_cta: '高潮与追更收尾',
  cta: '结尾行动号召',
  emotional_payoff: '情绪落点',
  resolution: '结局收束',
  scene: '核心场次',
};

export function formatBeatRoleZh(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '核心场次';
  const cleaned = s.replace(/^\[|\]$/g, '').trim();
  const key = cleaned.toLowerCase();
  if (BEAT_ROLE_LABELS[key]) return BEAT_ROLE_LABELS[key];
  return cleaned.replace(
    /\[(golden_3s_hook|beat_escalation|plot_reversal|climax_cta|emotional_payoff|inciting_incident|setup|hook_3s)\]/gi,
    (_m, k: string) => BEAT_ROLE_LABELS[k.toLowerCase()] || k,
  );
}

export function sanitizeRawEnumText(raw?: string | null): string {
  const s = String(raw || '');
  if (!s) return '';
  return s.replace(
    /\[?(golden_3s_hook|beat_escalation|plot_reversal|climax_cta|emotional_payoff|inciting_incident|hook_3s)\]?/gi,
    (_m, k: string) => BEAT_ROLE_LABELS[k.toLowerCase()] || k,
  );
}

export function formatFriendlyEngineLabel(raw?: string | null): string {
  const s = String(raw || '').toLowerCase();
  if (!s) return '智能视听引擎';
  if (s.includes('whisper')) return '语音识别字幕引擎';
  if (s.includes('auto_editor') || s.includes('auto-editor')) return '智能节奏粗剪引擎';
  if (s.includes('pyscenedetect') && s.includes('silence')) return '智能镜头与停顿识别';
  if (s.includes('pyscenedetect')) return '智能分镜切点识别';
  if (s.includes('existing_subtitles') && s.includes('silence')) return '字幕对齐与静音识别';
  if (s.includes('existing_subtitles')) return '工程字幕对齐';
  if (s.includes('silence')) return '智能音频停顿识别';
  return '智能视听引擎';
}

export function formatFriendlyJobError(rawInput?: string | null, fallback = '任务暂未完成，请检查模型与算力机状态后重试'): string {
  const raw = String(rawInput || '').trim();
  if (!raw) return fallback;

  // Extract missing model file names cleanly, stripping RuntimeError / WAITING_MODEL / (UNETLoader) jargon
  if (/WAITING_MODEL|缺少.*模型|safetensors|model.*not.*found|missing.*model|checkpoint/i.test(raw)) {
    const fileMatches = raw.match(/[A-Za-z0-9._-]+\.(?:safetensors|ckpt|pth|pt|onnx|bin|gguf)/gi) || [];
    const uniqueFiles = Array.from(new Set(fileMatches));
    if (uniqueFiles.length > 0) {
      const preview = uniqueFiles.slice(0, 3).join('、') + (uniqueFiles.length > 3 ? ` 等 ${uniqueFiles.length} 个文件` : '');
      return `算力机尚未下载所需模型文件（${preview}），请前往「设置 → 模型与能力组合」一键下载后重试。`;
    }
    return '算力机尚未安装当前功能所需的模型文件，请前往「设置 → 模型与能力组合」下载后重试。';
  }

  if (/WAITING_NODE|缺少必需节点/i.test(raw)) {
    return '本地绘图引擎缺少该功能所需的扩展组件，请先更新算力机引擎环境后重试。';
  }

  if (/WAITING_ENGINE|未就绪|ConnectError|Connection refused/i.test(raw)) {
    return '本地渲染引擎暂未启动或连接中断，请确认算力机引擎运行正常后重试。';
  }

  if (/WAITING_DEVICE|等待.*算力|等待.*显卡|等待.*辅助机/i.test(raw)) {
    return raw
      .replace(/aux_cuda\s*/gi, '语音辅助')
      .replace(/video\s*\(50xx\)\s*/gi, '主力显卡')
      .replace(/50\s*系主力显卡/g, '主力显卡')
      .replace(/\(video_[^)]+\.json\)/gi, '')
      .replace(/Qwen-Image-Layered\s*/gi, '')
      .replace(/Wan2\.1\s*InfiniteTalk\s*/gi, '')
      .trim();
  }

  if (/CONSENT_REQUIRED|授权确认/i.test(raw)) {
    return '请先勾选肖像或品牌合法授权确认，并填写授权主体后再提交。';
  }

  // Generic cleanup of Python exception prefixes and ComfyUI loader node names
  const cleaned = raw
    .replace(/^(?:RuntimeError|ValueError|PermissionError|TimeoutError|HTTPException)\s*:\s*/gi, '')
    .replace(/\bWAITING_[A-Z_]+\s*:\s*/g, '')
    .replace(/\s*\((?:UNETLoader|VAELoader|CLIPLoader|CheckpointLoaderSimple|LoraLoaderModelOnly|AudioEncoderLoader|ModelPatchLoader|CLIPVisionLoader)\)/gi, '')
    .trim();

  return cleaned || fallback;
}
