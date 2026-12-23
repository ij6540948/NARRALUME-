import { shotAt, totalSeconds, resolveDims, clamp } from "./model.js";
import { fixWebmDuration } from "@fix-webm-duration/fix";
import sheet from "./assets/coast-contact-sheet.png?inline";
export const demoSheet = sheet;
export function loadImage(src) {
  return new Promise((resolve, reject) => {
    let i = new Image();
    i.onload = () => resolve(i);
    i.onerror = () => reject(new Error("图片无法解码"));
    i.src = src;
  });
}
function loadVideo(src) {
  return new Promise((resolve, reject) => {
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    v.onloadeddata = () => resolve(v);
    v.onerror = () => reject(new Error("浏览器不支持此视频编码"));
    v.src = src;
    v.load();
  });
}
export async function prepareMedia(assets, urls) {
  let map = new Map();
  let ds = null;
  const results = await Promise.all(
    assets.map(async (a) => {
      try {
        if (a.builtIn) {
          ds = ds || loadImage(sheet);
          let image = await ds;
          return [
            a.id,
            { element: image, kind: "image", quadrant: a.quadrant },
          ];
        }
        if (a.kind === "audio") return null;
        let src = urls[a.id];
        if (!src) return null;
        return [
          a.id,
          {
            element:
              a.kind === "video" ? await loadVideo(src) : await loadImage(src),
            kind: a.kind,
          },
        ];
      } catch (e) {
        return null;
      }
    }),
  );
  for (const r of results) if (r) map.set(...r);
  return map;
}
function drawCover(ctx, img, w, h, crop, motion, progress) {
  const iw = img.videoWidth || img.naturalWidth || img.width,
    ih = img.videoHeight || img.naturalHeight || img.height;
  if (!iw || !ih) return;
  let sx = 0,
    sy = 0,
    sw = iw,
    sh = ih;
  if (Number.isInteger(crop)) {
    sw = iw / 2;
    sh = ih / 2;
    sx = (crop % 2) * sw;
    sy = Math.floor(crop / 2) * sh;
  }
  const scale = Math.max(w / sw, h / sh),
    zoom =
      motion === "slow-in"
        ? 1 + progress * 0.12
        : motion === "slow-out"
          ? 1.12 - progress * 0.12
          : motion === "pan-right" || motion === "pan-left"
            ? 1.12
            : 1;
  const dw = sw * scale * zoom,
    dh = sh * scale * zoom;
  let dx = (w - dw) / 2,
    dy = (h - dh) / 2;
  if (motion === "pan-right") dx += (0.5 - progress) * (dw - w);
  if (motion === "pan-left") dx += (progress - 0.5) * (dw - w);
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}
function wrap(ctx, txt, max) {
  const lines = [];
  let line = "";
  for (let c of txt) {
    if (ctx.measureText(line + c).width > max && line) {
      lines.push(line);
      line = c;
    } else line += c;
  }
  if (line) lines.push(line);
  return lines;
}
export function paintFrame(canvas, p, media, t, activeVideo) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width,
    h = canvas.height;
  ctx.fillStyle = "#11151b";
  ctx.fillRect(0, 0, w, h);
  const info = shotAt(p, t);
  if (!info) return;
  const { shot, local } = info;
  let a = media.get(shot.assetId);
  if (a) {
    if (a.kind === "video") {
      const v = a.element;
      const target = Math.max(
        0,
        Math.min(
          (v.duration || local) - 0.033,
          (shot.sourceStart || 0) + local,
        ),
      );
      if (
        Number.isFinite(target) &&
        Math.abs(v.currentTime - target) > 0.25 &&
        !v.seeking
      )
        v.currentTime = target;
    }
    if (a.element.readyState === undefined || a.element.readyState >= 2)
      drawCover(
        ctx,
        a.element,
        w,
        h,
        a.quadrant,
        shot.motion,
        local / shot.duration,
      );
  } else {
    ctx.fillStyle = "#7b8593";
    ctx.font = "500 " + Math.round(h * 0.036) + "px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("尚未添加画面", w / 2, h / 2);
  }
  if (shot.caption) {
    const size = Math.max(16, Math.round(h * 0.047));
    ctx.font = "600 " + size + "px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    const lines = wrap(ctx, shot.caption, w * 0.85).slice(0, 3),
      gap = size * 1.18;
    lines.forEach((line, i) => {
      const y = h * 0.91 - (lines.length - 1 - i) * gap;
      ctx.lineWidth = Math.max(3, size * 0.12);
      ctx.strokeStyle = "rgba(0,0,0,.8)";
      ctx.strokeText(line, w / 2, y);
      ctx.fillStyle = "#fff";
      ctx.fillText(line, w / 2, y);
    });
  }
}
export function syncVideos(project, media, t, playing) {
  const entry = shotAt(project, t);
  const active = entry ? media.get(entry.shot.assetId) : null;
  for (const a of media.values()) {
    if (a.kind !== "video") continue;
    const v = a.element;
    if (a !== active || !playing) {
      if (!v.paused) v.pause();
      continue;
    }
    const target = Math.max(0, (entry.shot.sourceStart || 0) + entry.local);
    if (Number.isFinite(v.duration) && target >= v.duration - 0.04) {
      v.pause();
      continue;
    }
    if (Math.abs(v.currentTime - target) > 0.25 && !v.seeking)
      v.currentTime = target;
    if (v.paused && !v.seeking) v.play().catch(() => {});
  }
}
export async function renderMovie({
  project,
  media,
  quality = 720,
  fps = 24,
  musicUrl,
  signal,
  onProgress = () => {},
}) {
  if (!window.MediaRecorder || !HTMLCanvasElement.prototype.captureStream)
    throw new Error("当前浏览器不支持本地视频导出，请使用 Chrome 或 Edge。");
  if (project.shots.some((s) => !s.assetId || !media.has(s.assetId)))
    throw new Error("请为每个镜头添加可解码的画面后再导出。");
  const duration = totalSeconds(project);
  if (duration <= 0 || duration > 600)
    throw new Error("本地渲染支持 1–600 秒；更长成片请接入后端渲染引擎。");
  let canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = resolveDims(project.ratio, quality);
  paintFrame(canvas, project, media, 0);
  const stream = canvas.captureStream(fps);
  let ac, source;
  let recorder;
  let raf = 0;
  let aborted = false;
  try {
    if (musicUrl) {
      ac = new AudioContext();
      await ac.resume();
      const b = await fetch(musicUrl).then((r) => r.arrayBuffer());
      const decoded = await ac.decodeAudioData(b);
      source = ac.createBufferSource();
      source.buffer = decoded;
      const gain = ac.createGain();
      gain.gain.value = project.musicVolume ?? 0.65;
      const dest = ac.createMediaStreamDestination();
      source.connect(gain).connect(dest);
      for (const track of dest.stream.getAudioTracks()) stream.addTrack(track);
    }
    const format = [
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
    ].find((m) => MediaRecorder.isTypeSupported(m));
    if (!format) throw new Error("浏览器不支持 WebM 编码。");
    recorder = new MediaRecorder(stream, {
      mimeType: format,
      videoBitsPerSecond:
        quality >= 1080 ? 10000000 : quality >= 720 ? 6000000 : 3000000,
    });
    const chunks = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    const stop = () => {
      if (recorder.state !== "inactive") recorder.stop();
    };
    const completed = new Promise((res, rej) => {
      recorder.onstop = () =>
        aborted
          ? rej(new Error("导出已取消"))
          : res(new Blob(chunks, { type: "video/webm" }));
      recorder.onerror = (e) => rej(e.error || new Error("编码失败"));
    });
    const cancel = () => {
      aborted = true;
      cancelAnimationFrame(raf);
      stop();
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) throw new Error("导出已取消");
    recorder.start(250);
    if (source) source.start();
    const start = performance.now();
    function tick(now) {
      const elapsed = Math.min(duration, (now - start) / 1000);
      syncVideos(project, media, elapsed, elapsed < duration);
      paintFrame(canvas, project, media, elapsed);
      onProgress(elapsed / duration);
      if (elapsed >= duration) {
        stop();
        return;
      }
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    const output = await completed;
    signal?.removeEventListener("abort", cancel);
    if (output.size === 0) throw new Error("编码器没有生成有效视频");
    return await fixWebmDuration(output, duration * 1000, { logger: false });
  } finally {
    syncVideos(project, media, 0, false);
    cancelAnimationFrame(raf);
    if (recorder && recorder.state !== "inactive") recorder.stop();
    try {
      source?.stop();
    } catch {}
    stream.getTracks().forEach((t) => t.stop());
    if (ac) await ac.close();
  }
}
