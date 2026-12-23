export const uid = () =>
  globalThis.crypto?.randomUUID?.() ||
  Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
export const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
export const totalSeconds = (p) =>
  p.shots.reduce((n, s) => n + Number(s.duration || 0), 0);
export const secondsLabel = (s) => {
  s = Math.max(0, Math.floor(s));
  return (
    String(Math.floor(s / 60)).padStart(2, "0") +
    ":" +
    String(s % 60).padStart(2, "0")
  );
};
export const ratios = {
  "16:9": [1280, 720],
  "9:16": [720, 1280],
  "1:1": [720, 720],
  "2.39:1": [1720, 720],
};
export const styles = [
  "电影质感",
  "自然纪实",
  "产品广告",
  "梦幻叙事",
  "极简美学",
  "动画插画",
];
export const demoShots = [
  {
    title: "海岸线的序幕",
    description: "广角航拍：沿着山海之间蜿蜒的公路向前移动，暮色与海浪交错。",
    duration: 4,
    motion: "slow-in",
    assetId: "demo-0",
    caption: "",
  },
  {
    title: "启程",
    description: "中景：穿红褐色冲锋衣的旅行者背对镜头，沿海边小路缓步前行。",
    duration: 4,
    motion: "pan-right",
    assetId: "demo-1",
    caption: "去远方，寻找自己。",
  },
  {
    title: "一瞬的静谧",
    description: "侧脸特写：海风吹动发丝，雨滴落在衣襟，目光看向地平线。",
    duration: 4,
    motion: "slow-out",
    assetId: "demo-2",
    caption: "",
  },
  {
    title: "新的黎明",
    description: "远景：金色阳光洒落在海面上，旅行者的剪影静立在崖边。",
    duration: 4,
    motion: "slow-in",
    assetId: "demo-3",
    caption: "远方，仍有光。",
  },
];
export const demoAssets = Array.from({ length: 4 }, (_, i) => ({
  id: "demo-" + i,
  name: ["暮色公路", "海边旅行者", "风中的侧脸", "海上黎明"][i],
  kind: "image",
  builtIn: true,
  quadrant: i,
  mime: "image/png",
  createdAt: 0,
}));
export function newShot(over = {}) {
  return {
    id: uid(),
    title: "新镜头",
    description: "",
    duration: 4,
    assetId: null,
    motion: "slow-in",
    caption: "",
    sourceStart: 0,
    ...over,
  };
}
export function createProject({
  idea = "",
  title = "",
  ratio = "16:9",
  duration = 16,
  style = "电影质感",
  sample = false,
  mode = "guided",
} = {}) {
  let shots = sample ? demoShots.map((s) => newShot(s)) : [];
  if (!sample) {
    let count = Math.max(1, Math.min(12, Math.ceil(duration / 5)));
    const base = Math.floor(duration / count);
    let spare = duration - base * count;
    const titles = [
      "开场 · 建立场景",
      "主体 · 展开故事",
      "细节 · 展示重点",
      "转折 · 推进情节",
      "结尾 · 留下记忆",
    ];
    shots = Array.from({ length: count }, (_, i) =>
      newShot({
        title: titles[Math.min(i, titles.length - 1)],
        description:
          i === 0 ? idea : "根据作品主题描述这一镜头的画面、动作和镜头。",
        duration: base + (spare-- > 0 ? 1 : 0),
      }),
    );
  }
  return {
    id: uid(),
    title:
      title ||
      (sample ? "海岸尽头的光" : idea.trim().slice(0, 28) || "未命名作品"),
    idea: sample ? "一段关于远方、海风与新生的电影旅行短片。" : idea,
    ratio,
    style,
    mode,
    shots,
    musicId: null,
    musicVolume: 0.65,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    remoteId: null,
    revision: 0,
  };
}
export function moveShot(shots, from, to) {
  if (
    from === to ||
    from < 0 ||
    to < 0 ||
    from >= shots.length ||
    to >= shots.length
  )
    return shots;
  const r = [...shots];
  r.splice(to, 0, r.splice(from, 1)[0]);
  return r;
}
export function shotAt(p, time) {
  let pos = 0;
  for (let index = 0; index < p.shots.length; index++) {
    const shot = p.shots[index],
      end = pos + shot.duration;
    if (time < end || index === p.shots.length - 1)
      return {
        shot,
        index,
        local: clamp(time - pos, 0, shot.duration),
        start: pos,
      };
    pos = end;
  }
  return null;
}
export function patchProject(p, patch) {
  return {
    ...p,
    ...patch,
    updatedAt: Date.now(),
    revision: (p.revision || 0) + 1,
  };
}
export function resolveDims(ratio, quality) {
  const target = Number(quality) || 720;
  const [w, h] = ratios[ratio] || ratios["16:9"];
  const short = Math.min(w, h);
  if(target===2160 && ratio==="2.39:1")return [3840,Math.round((3840*h/w)/2)*2];
  return [
    Math.max(2, Math.round(((w / short) * target) / 2) * 2),
    Math.max(2, Math.round(((h / short) * target) / 2) * 2),
  ];
}
export function validateProject(p) {
  if (
    !p ||
    typeof p.title !== "string" ||
    !Array.isArray(p.shots) ||
    !p.shots.length ||
    p.shots.length > 200 ||
    !ratios[p.ratio]
  )
    throw new Error("项目文件格式不正确");
  const seen = new Set();
  for (const s of p.shots) {
    if (
      !s.id ||
      seen.has(s.id) ||
      !Number.isFinite(s.duration) ||
      s.duration < 1 ||
      s.duration > 60
    )
      throw new Error("镜头时长或编号无效");
    seen.add(s.id);
  }
  return p;
}
export function assetKind(file) {
  const mime = file.type || "";
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  throw new Error("请导入图片、视频或音频文件");
}
