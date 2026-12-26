// ../../../scratch/narralume/scripts/openreel_edit_bridge.mjs
import fs from "node:fs";

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/graphics/types.ts
var DEFAULT_SHAPE_STYLE = {
  fill: {
    type: "solid",
    color: "#3b82f6",
    opacity: 1
  },
  stroke: {
    color: "#1d4ed8",
    width: 2,
    opacity: 1
  }
};

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/text/types.ts
var DEFAULT_TEXT_STYLE = {
  fontFamily: "Inter",
  fontSize: 48,
  fontWeight: "bold",
  fontStyle: "normal",
  color: "#ffffff",
  strokeColor: "#111827",
  strokeWidth: 2,
  textAlign: "center",
  verticalAlign: "middle",
  lineHeight: 1.2,
  letterSpacing: 0
};

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/text/rich-text.ts
var RUN_STYLE_KEYS = [
  "fontFamily",
  "fontWeight",
  "fontStyle",
  "fontSize",
  "color",
  "fill",
  "letterSpacing",
  "baselineShift",
  "underline",
  "smallCaps",
  "ligatures",
  "tabularFigures"
];
function sameValue(a, b) {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}
function sameRunStyle(a, b) {
  return RUN_STYLE_KEYS.every((key) => sameValue(a[key], b[key]));
}
function compactRunStyle(style) {
  const out = {};
  for (const key of RUN_STYLE_KEYS) if (style[key] !== void 0) out[key] = style[key];
  return out;
}
function isEmptyRunStyle(style) {
  return RUN_STYLE_KEYS.every((key) => style[key] === void 0);
}
function normalizeRuns(runs) {
  const out = [];
  for (const run of runs) {
    if (run.text.length === 0) continue;
    const style = compactRunStyle(run.style);
    const last = out[out.length - 1];
    if (last && sameRunStyle(last.style, style)) out[out.length - 1] = { text: last.text + run.text, style: last.style };
    else out.push({ text: run.text, style });
  }
  return out;
}
var runsText = (runs) => runs.map((run) => run.text).join("");
function runsForText(text, runs) {
  if (!runs || runs.length === 0) return text.length ? [{ text, style: {} }] : [];
  const current = runsText(runs);
  if (current === text) return normalizeRuns(runs);
  return editRuns(runs, text);
}
function hasRunOverrides(runs) {
  return !!runs && runs.some((run) => !isEmptyRunStyle(run.style));
}
function sliceRuns(runs, start, end2) {
  const out = [];
  let offset = 0;
  for (const run of runs) {
    const runEnd = offset + run.text.length;
    const a = Math.max(start, offset);
    const b = Math.min(end2, runEnd);
    if (a < b) out.push({ text: run.text.slice(a - offset, b - offset), style: run.style });
    offset = runEnd;
  }
  return out;
}
function editRuns(runs, newText) {
  const oldText = runsText(runs);
  if (oldText === newText) return normalizeRuns(runs);
  if (newText.length === 0) return [];
  if (oldText.length === 0) return [{ text: newText, style: {} }];
  let prefix = 0;
  const maxPrefix = Math.min(oldText.length, newText.length);
  while (prefix < maxPrefix && oldText[prefix] === newText[prefix]) prefix++;
  let suffix2 = 0;
  const maxSuffix = Math.min(oldText.length, newText.length) - prefix;
  while (suffix2 < maxSuffix && oldText[oldText.length - 1 - suffix2] === newText[newText.length - 1 - suffix2]) suffix2++;
  const inserted = newText.slice(prefix, newText.length - suffix2);
  const head = sliceRuns(runs, 0, prefix);
  const tail = sliceRuns(runs, oldText.length - suffix2, oldText.length);
  const styleSource = head.length ? head[head.length - 1] : sliceRuns(runs, 0, 1)[0];
  const middle = inserted ? [{ text: inserted, style: styleSource?.style ?? {} }] : [];
  return normalizeRuns([...head, ...middle, ...tail]);
}
function scaleRuns(runs, k) {
  if (k === 1) return runs.slice();
  const round2 = (value) => Math.round(value * 1e3) / 1e3;
  return runs.map((run) => ({
    text: run.text,
    style: {
      ...run.style,
      ...run.style.fontSize !== void 0 ? { fontSize: round2(run.style.fontSize * k) } : {},
      ...run.style.letterSpacing !== void 0 ? { letterSpacing: round2(run.style.letterSpacing * k) } : {},
      ...run.style.baselineShift !== void 0 ? { baselineShift: round2(run.style.baselineShift * k) } : {}
    }
  }));
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/graphic-templates/types.ts
var GRAPHIC_DESIGN_WIDTH = 1920;
var GRAPHIC_LAYER_MEMBER_KEY = "graphicInstanceId";
var GRAPHIC_LAYER_ID_KEY = "graphicLayerId";
var GRAPHIC_MIN_HOLD = 0.1;

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/graphic-templates/expand.ts
var graphicMemberId = (instanceId, layerId) => `${instanceId}__${layerId}`;
var finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
var round = (value) => Math.round(value * 1e6) / 1e6;
function defaultParamValues(template) {
  const values = {};
  for (const parameter of template.parameters) values[parameter.id] = parameter.defaultValue;
  return values;
}
function coerceParamValue(parameter, raw2) {
  switch (parameter.type) {
    case "text":
      return typeof raw2 === "string" ? raw2.slice(0, 2e3) : void 0;
    case "font":
      return typeof raw2 === "string" && raw2.length > 0 && raw2.length <= 100 ? raw2 : void 0;
    case "color":
      return typeof raw2 === "string" && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%]+\))$/i.test(raw2.trim()) ? raw2.trim() : void 0;
    case "checkbox":
      return typeof raw2 === "boolean" ? raw2 : void 0;
    case "number":
    case "slider": {
      if (typeof raw2 !== "number" || !Number.isFinite(raw2)) return void 0;
      const min = parameter.min ?? -1e5;
      const max = parameter.max ?? 1e5;
      return Math.min(max, Math.max(min, raw2));
    }
    case "position": {
      const point = raw2;
      if (!point || typeof point.x !== "number" || typeof point.y !== "number") return void 0;
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return void 0;
      return { x: point.x, y: point.y };
    }
  }
}
function resolveParamValues(template, values) {
  const resolved = defaultParamValues(template);
  for (const parameter of template.parameters) {
    if (!values || !Object.prototype.hasOwnProperty.call(values, parameter.id)) continue;
    const coerced = coerceParamValue(parameter, values[parameter.id]);
    if (coerced !== void 0) resolved[parameter.id] = coerced;
  }
  return resolved;
}
function applyParameters(template, values) {
  const resolved = resolveParamValues(template, values);
  const layers = new Map(template.layers.map((layer) => [layer.id, layer]));
  for (const parameter of template.parameters) {
    const value = resolved[parameter.id];
    for (const target of parameter.targets) {
      const layer = layers.get(target.layerId);
      if (!layer) continue;
      layers.set(layer.id, applyProperty(layer, target.property, value));
    }
  }
  return template.layers.map((layer) => layers.get(layer.id) ?? layer);
}
function applyProperty(layer, property, value) {
  const num = typeof value === "number" ? value : void 0;
  const str = typeof value === "string" ? value : void 0;
  switch (property) {
    case "text":
      return layer.text && str !== void 0 ? { ...layer, text: { ...layer.text, text: str, ...layer.text.runs ? { runs: editRuns(layer.text.runs, str) } : {} } } : layer;
    case "textColor":
      return layer.text && str !== void 0 ? { ...layer, text: { ...layer.text, style: { ...layer.text.style, color: str } } } : layer;
    case "fontFamily":
      return layer.text && str !== void 0 ? { ...layer, text: { ...layer.text, style: { ...layer.text.style, fontFamily: str } } } : layer;
    case "fontSize":
      return layer.text && num !== void 0 ? { ...layer, text: { ...layer.text, style: { ...layer.text.style, fontSize: num } } } : layer;
    case "fontWeight":
      return layer.text && num !== void 0 ? { ...layer, text: { ...layer.text, style: { ...layer.text.style, fontWeight: num } } } : layer;
    case "fill":
      return layer.shape && str !== void 0 ? { ...layer, shape: { ...layer.shape, style: {
        ...layer.shape.style,
        fill: { ...layer.shape.style.fill ?? DEFAULT_SHAPE_STYLE.fill, type: "solid", color: str, gradient: void 0 }
      } } } : layer;
    case "strokeColor":
      return layer.shape && str !== void 0 ? { ...layer, shape: { ...layer.shape, style: {
        ...layer.shape.style,
        stroke: { ...layer.shape.style.stroke ?? DEFAULT_SHAPE_STYLE.stroke, color: str }
      } } } : layer;
    case "strokeWidth":
      return layer.shape && num !== void 0 ? { ...layer, shape: { ...layer.shape, style: {
        ...layer.shape.style,
        stroke: { ...layer.shape.style.stroke ?? DEFAULT_SHAPE_STYLE.stroke, width: num }
      } } } : layer;
    case "tint":
      return layer.svg && str !== void 0 ? { ...layer, svg: { ...layer.svg, tintColor: str } } : layer;
    case "visible":
      return typeof value === "boolean" ? { ...layer, visible: value } : layer;
    case "x":
      return num !== void 0 ? { ...layer, x: num } : layer;
    case "y":
      return num !== void 0 ? { ...layer, y: num } : layer;
    case "position":
      return typeof value === "object" ? { ...layer, x: value.x, y: value.y } : layer;
    case "width":
      return num !== void 0 ? { ...layer, width: Math.max(1, num) } : layer;
    case "height":
      return num !== void 0 ? { ...layer, height: Math.max(1, num) } : layer;
    case "opacity":
      return num !== void 0 ? { ...layer, opacity: Math.min(1, Math.max(0, num)) } : layer;
    case "rotation":
      return num !== void 0 ? { ...layer, rotation: num } : layer;
    default:
      return layer;
  }
}
var motionSpan = (motion) => motion && motion.type !== "none" ? Math.max(0, motion.delay) + Math.max(0, motion.duration) : 0;
function rawSpan(layer) {
  let intro = 0;
  let outro = 0;
  for (const key of layer.keyframes ?? []) {
    if (key.anchor === "start") intro = Math.max(intro, key.time);
    else outro = Math.max(outro, -key.time);
  }
  const animation = layer.textAnimation;
  if (animation && animation.preset !== "none") {
    intro = Math.max(intro, animation.inDuration);
    outro = Math.max(outro, animation.outDuration);
  }
  return { intro, outro };
}
function protectedDurations(template) {
  let intro = Math.max(0, template.introDuration ?? 0);
  let outro = Math.max(0, template.outroDuration ?? 0);
  for (const layer of template.layers) {
    const raw2 = rawSpan(layer);
    intro = Math.max(intro, motionSpan(layer.motionIn), raw2.intro);
    outro = Math.max(outro, motionSpan(layer.motionOut), raw2.outro);
  }
  return { intro, outro, minDuration: round(intro + outro + GRAPHIC_MIN_HOLD) };
}
var clampGraphicDuration = (template, duration) => Math.max(protectedDurations(template).minDuration, finite(duration, template.duration));
function designFrame(frame) {
  const scale = frame.width / GRAPHIC_DESIGN_WIDTH;
  return { width: GRAPHIC_DESIGN_WIDTH, height: frame.height / scale, scale };
}
function resolveLayerBoxes(layers, frame) {
  const design = designFrame(frame);
  const byId = new Map(layers.map((layer) => [layer.id, layer]));
  const boxes = /* @__PURE__ */ new Map();
  const visiting = /* @__PURE__ */ new Set();
  const baseHeight = 1080;
  const resolve = (layer) => {
    const cached = boxes.get(layer.id);
    if (cached) return cached;
    const w = Math.max(0, layer.width);
    const h = Math.max(0, layer.height);
    let cx = layer.x - GRAPHIC_DESIGN_WIDTH / 2 + design.width / 2;
    let cy = layer.y - baseHeight / 2 + design.height / 2;
    if (!visiting.has(layer.id)) {
      visiting.add(layer.id);
      const target = (pin, axis) => {
        if (pin.to === "frame") return axis === "h" ? { start: 0, end: design.width } : { start: 0, end: design.height };
        const other = byId.get(pin.to);
        if (!other || other.id === layer.id) return axis === "h" ? { start: 0, end: design.width } : { start: 0, end: design.height };
        const box2 = resolve(other);
        return axis === "h" ? { start: box2.cx - box2.w / 2, end: box2.cx + box2.w / 2 } : { start: box2.cy - box2.h / 2, end: box2.cy + box2.h / 2 };
      };
      const horizontal = layer.pin?.horizontal;
      if (horizontal) {
        const span = target(horizontal, "h");
        if (horizontal.edge === "start") cx = span.start + horizontal.offset + w / 2;
        else if (horizontal.edge === "end") cx = span.end - horizontal.offset - w / 2;
        else cx = (span.start + span.end) / 2 + horizontal.offset;
      }
      const vertical = layer.pin?.vertical;
      if (vertical) {
        const span = target(vertical, "v");
        if (vertical.edge === "start") cy = span.start + vertical.offset + h / 2;
        else if (vertical.edge === "end") cy = span.end - vertical.offset - h / 2;
        else cy = (span.start + span.end) / 2 + vertical.offset;
      }
      visiting.delete(layer.id);
    }
    const box = { cx, cy, w, h };
    boxes.set(layer.id, box);
    return box;
  };
  for (const layer of layers) resolve(layer);
  return boxes;
}
function motionKeyframes(motion, direction, rest, layerKind, design, duration, boxW, boxH) {
  if (!motion || motion.type === "none" || motion.duration <= 0) return [];
  const easing = motion.easing ?? (direction === "in" ? "easeOutCubic" : "easeInCubic");
  const dist = motion.distance ?? 80;
  const dx = dist / design.width;
  const dy = dist / design.height;
  const hidden = {
    x: rest.x,
    y: rest.y,
    sx: rest.sx,
    sy: rest.sy,
    opacity: rest.opacity
  };
  const wipe = layerKind === "shape" || layerKind === "svg" || layerKind === "image";
  switch (motion.type) {
    case "fade":
      hidden.opacity = 0;
      break;
    case "slide-left":
      hidden.x = rest.x + dx;
      hidden.opacity = 0;
      break;
    case "slide-right":
      hidden.x = rest.x - dx;
      hidden.opacity = 0;
      break;
    case "slide-up":
      hidden.y = rest.y + dy;
      hidden.opacity = 0;
      break;
    case "slide-down":
      hidden.y = rest.y - dy;
      hidden.opacity = 0;
      break;
    case "scale":
      hidden.sx = rest.sx * 0.6;
      hidden.sy = rest.sy * 0.6;
      hidden.opacity = 0;
      break;
    case "wipe-right":
    case "wipe-left": {
      if (!wipe) {
        hidden.opacity = 0;
        break;
      }
      const half = boxW / design.width / 2;
      hidden.sx = 0;
      hidden.x = motion.type === "wipe-right" ? rest.x - half : rest.x + half;
      break;
    }
    case "wipe-down":
    case "wipe-up": {
      if (!wipe) {
        hidden.opacity = 0;
        break;
      }
      const half = boxH / design.height / 2;
      hidden.sy = 0;
      hidden.y = motion.type === "wipe-down" ? rest.y - half : rest.y + half;
      break;
    }
  }
  const start = direction === "in" ? Math.max(0, motion.delay) : duration - Math.max(0, motion.delay) - motion.duration;
  const end2 = start + motion.duration;
  const from = direction === "in" ? hidden : rest;
  const to = direction === "in" ? rest : hidden;
  const out = [];
  const push = (property, a, b) => {
    if (Math.abs(a - b) < 1e-9) return;
    if (direction === "in" && start > 0) out.push({ time: 0, property, value: round(a), easing: "linear" });
    out.push({ time: round(start), property, value: round(a), easing });
    out.push({ time: round(end2), property, value: round(b), easing: "linear" });
    if (direction === "out" && end2 < duration) out.push({ time: round(duration), property, value: round(b), easing: "linear" });
  };
  push("position.x", from.x, to.x);
  push("position.y", from.y, to.y);
  push("scale.x", from.sx, to.sx);
  push("scale.y", from.sy, to.sy);
  push("opacity", from.opacity, to.opacity);
  return out;
}
function mergeKeyframes(clipId, intro, outro, rest) {
  const restValue = {
    "position.x": rest.x,
    "position.y": rest.y,
    "scale.x": rest.sx,
    "scale.y": rest.sy,
    opacity: rest.opacity
  };
  const properties = new Set([...intro, ...outro].map((spec) => spec.property));
  const merged = [];
  let n = 0;
  for (const property of [...properties].sort()) {
    const ins = intro.filter((spec) => spec.property === property);
    const outs = outro.filter((spec) => spec.property === property);
    const track = [...ins];
    if (ins.length === 0 && outs.length > 0) track.push({ time: 0, property, value: restValue[property], easing: "linear" });
    track.push(...outs);
    track.sort((a, b) => a.time - b.time);
    for (const spec of track) merged.push({ id: `${clipId}__kf${n++}`, ...spec });
  }
  return merged;
}
function layerKeyframes(clipId, layer, kind, rest, design, duration, boxW, boxH) {
  const raw2 = (layer.keyframes ?? []).filter((key) => Number.isFinite(key.time) && Number.isFinite(key.value));
  const rawProps = new Set(raw2.map((key) => key.property));
  const intro = motionKeyframes(layer.motionIn, "in", rest, kind, design, duration, boxW, boxH).filter((spec) => !rawProps.has(spec.property));
  const outro = motionKeyframes(layer.motionOut, "out", rest, kind, design, duration, boxW, boxH).filter((spec) => !rawProps.has(spec.property));
  const merged = mergeKeyframes(clipId, intro, outro, rest);
  if (raw2.length === 0) return merged;
  const timed = raw2.map((key) => ({
    ...key,
    at: Math.min(duration, Math.max(0, key.anchor === "start" ? key.time : duration + key.time))
  })).sort((a, b) => a.at - b.at);
  return [
    ...merged,
    ...timed.map((key, index) => ({
      id: `${clipId}__rk${index}`,
      time: round(key.at),
      property: key.property,
      value: round(key.value),
      easing: key.easing
    }))
  ];
}
var svgDataUrl = (src) => src;
function imageSvg(src, aspect) {
  const height = 1e3;
  const width = Math.max(1, Math.round(height * (Number.isFinite(aspect) && aspect > 0 ? aspect : 1)));
  const safe = svgDataUrl(src).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><image href="${safe}" xlink:href="${safe}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet"/></svg>`,
    width,
    height
  };
}
function buildTransform(rest, rotation) {
  return {
    position: { x: round(rest.x), y: round(rest.y) },
    scale: { x: round(rest.sx), y: round(rest.sy) },
    rotation,
    anchor: { x: 0.5, y: 0.5 },
    opacity: round(rest.opacity)
  };
}
var KEYFRAMABLE_PROPERTIES = /* @__PURE__ */ new Set(["opacity", "rotation", "x", "y"]);
function isKeyframableParameter(parameter) {
  return (parameter.type === "number" || parameter.type === "slider") && parameter.targets.length > 0 && parameter.targets.every((target) => KEYFRAMABLE_PROPERTIES.has(target.property));
}
function injectParamKeyframes(template, layers, instance, frame) {
  const keyed = instance.paramKeyframes;
  if (!keyed) return layers;
  const design = designFrame(frame);
  const extra = /* @__PURE__ */ new Map();
  let boxes;
  for (const parameter of template.parameters) {
    const keys = keyed[parameter.id];
    if (!keys?.length || !isKeyframableParameter(parameter)) continue;
    const sorted = [...keys].filter((key) => Number.isFinite(key.time) && Number.isFinite(key.value)).sort((a, b) => a.time - b.time);
    for (const target of parameter.targets) {
      const layer = layers.find((item) => item.id === target.layerId);
      if (!layer) continue;
      const list = extra.get(layer.id) ?? [];
      for (const key of sorted) {
        const time = Math.max(0, key.time);
        if (target.property === "opacity") {
          list.push({ time, anchor: "start", property: "opacity", value: Math.min(1, Math.max(0, key.value)), easing: key.easing });
        } else if (target.property === "rotation") {
          list.push({ time, anchor: "start", property: "rotation", value: key.value, easing: key.easing });
        } else {
          boxes ??= resolveLayerBoxes(layers, frame);
          const box = boxes.get(layer.id);
          if (!box) continue;
          const horizontal = target.property === "x";
          const rest = horizontal ? layer.x : layer.y;
          const align = layer.text?.style.textAlign;
          const alignShift = horizontal && layer.kind === "text" ? align === "left" ? -box.w / 2 : align === "right" ? box.w / 2 : 0 : 0;
          const centre = (horizontal ? box.cx : box.cy) + alignShift + (key.value - rest);
          list.push({
            time,
            anchor: "start",
            property: horizontal ? "position.x" : "position.y",
            value: centre / (horizontal ? design.width : design.height),
            easing: key.easing
          });
        }
      }
      extra.set(layer.id, list);
    }
  }
  if (extra.size === 0) return layers;
  return layers.map((layer) => {
    const more = extra.get(layer.id);
    if (!more?.length) return layer;
    const owned = new Set(more.map((key) => key.property));
    return { ...layer, keyframes: [...(layer.keyframes ?? []).filter((key) => !owned.has(key.property)), ...more] };
  });
}
function expandGraphicInstance(instance, frame) {
  if (instance.bake) return { textClips: [], shapeClips: [], svgClips: [] };
  const layers = injectParamKeyframes(
    instance.template,
    applyParameters(instance.template, instance.values),
    instance,
    frame
  );
  const design = designFrame(frame);
  const boxes = resolveLayerBoxes(layers, frame);
  const textClips = [];
  const shapeClips = [];
  const svgClips = [];
  const duration = Math.max(0.01, instance.duration);
  const shapeSize = Math.min(frame.width, frame.height) * 0.15;
  for (const layer of layers) {
    if (!layer.visible) continue;
    const box = boxes.get(layer.id);
    if (!box) continue;
    const id = graphicMemberId(instance.id, layer.id);
    const metadata = { [GRAPHIC_LAYER_MEMBER_KEY]: instance.id, [GRAPHIC_LAYER_ID_KEY]: layer.id };
    const base = {
      id,
      trackId: instance.trackId,
      startTime: instance.startTime,
      duration,
      metadata
    };
    const cxN = box.cx / design.width;
    const cyN = box.cy / design.height;
    const opacity = Math.min(1, Math.max(0, layer.opacity));
    if (layer.kind === "text" && layer.text) {
      const style = {
        ...DEFAULT_TEXT_STYLE,
        strokeColor: void 0,
        strokeWidth: void 0,
        ...layer.text.style,
        fontSize: round(finite(layer.text.style.fontSize ?? DEFAULT_TEXT_STYLE.fontSize, 48) * design.scale),
        // Every length in the style is in design pixels: scale with the frame.
        ...layer.text.style.strokeWidth ? { strokeWidth: round(layer.text.style.strokeWidth * design.scale) } : {},
        ...layer.text.style.letterSpacing ? { letterSpacing: round(layer.text.style.letterSpacing * design.scale) } : {},
        ...layer.text.style.shadowBlur ? { shadowBlur: round(layer.text.style.shadowBlur * design.scale) } : {},
        ...layer.text.style.shadowOffsetX ? { shadowOffsetX: round(layer.text.style.shadowOffsetX * design.scale) } : {},
        ...layer.text.style.shadowOffsetY ? { shadowOffsetY: round(layer.text.style.shadowOffsetY * design.scale) } : {},
        verticalAlign: "middle"
      };
      const align = style.textAlign === "left" || style.textAlign === "right" ? style.textAlign : "center";
      const textCx = align === "left" ? box.cx - box.w / 2 : align === "right" ? box.cx + box.w / 2 : box.cx;
      const rest = { x: textCx / design.width, y: cyN, sx: 1, sy: 1, opacity };
      const animation = layer.textAnimation;
      textClips.push({
        ...base,
        text: layer.text.text,
        style,
        ...layer.text.runs && hasRunOverrides(layer.text.runs) ? { runs: scaleRuns(runsForText(layer.text.text, layer.text.runs), design.scale) } : {},
        transform: buildTransform(rest, layer.rotation),
        keyframes: layerKeyframes(id, layer, "text", rest, design, duration, box.w, box.h),
        ...animation && animation.preset !== "none" ? {
          animation: {
            preset: animation.preset,
            params: animation.params ?? {},
            inDuration: animation.inDuration,
            outDuration: animation.outDuration,
            ...animation.stagger !== void 0 ? { stagger: animation.stagger } : {},
            ...animation.unit ? { unit: animation.unit } : {}
          }
        } : {}
      });
      continue;
    }
    if (layer.kind === "shape" && layer.shape) {
      const style = {
        ...DEFAULT_SHAPE_STYLE,
        ...layer.shape.style,
        fill: { ...DEFAULT_SHAPE_STYLE.fill, ...layer.shape.style.fill },
        stroke: { ...DEFAULT_SHAPE_STYLE.stroke, width: 0, ...layer.shape.style.stroke }
      };
      const rest = {
        x: cxN,
        y: cyN,
        sx: shapeSize > 0 ? box.w * design.scale / shapeSize : 1,
        sy: shapeSize > 0 ? box.h * design.scale / shapeSize : 1,
        opacity
      };
      shapeClips.push({
        ...base,
        type: "shape",
        shapeType: layer.shape.shapeType,
        style,
        transform: buildTransform(rest, layer.rotation),
        keyframes: layerKeyframes(id, layer, "shape", rest, design, duration, box.w, box.h)
      });
      continue;
    }
    if (layer.kind === "svg" && layer.svg || layer.kind === "image" && layer.image) {
      let svgContent;
      let vbW;
      let vbH;
      let tint;
      if (layer.kind === "svg" && layer.svg) {
        svgContent = layer.svg.svgContent;
        vbW = Math.max(1, layer.svg.viewBoxWidth);
        vbH = Math.max(1, layer.svg.viewBoxHeight);
        tint = layer.svg.tintColor;
      } else if (layer.image) {
        const wrapped = imageSvg(layer.image.src, layer.image.aspect);
        svgContent = wrapped.svg;
        vbW = wrapped.width;
        vbH = wrapped.height;
      } else continue;
      const aspect = vbW / vbH;
      const baseW = aspect > 1 ? frame.width : frame.height * aspect;
      const baseH = aspect > 1 ? frame.width / aspect : frame.height;
      const rest = {
        x: cxN,
        y: cyN,
        sx: box.w * design.scale / baseW,
        sy: box.h * design.scale / baseH,
        opacity
      };
      svgClips.push({
        ...base,
        type: "svg",
        svgContent,
        viewBox: { minX: 0, minY: 0, width: vbW, height: vbH },
        preserveAspectRatio: "xMidYMid",
        ...tint ? { colorStyle: { colorMode: "replace", tintColor: tint, tintOpacity: 1 } } : {},
        transform: buildTransform(rest, layer.rotation),
        keyframes: layerKeyframes(id, layer, layer.kind, rest, design, duration, box.w, box.h)
      });
    }
  }
  return { textClips, shapeClips, svgClips };
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/graphic-templates/instances.ts
var memberOf = (clip) => {
  const value = clip.metadata?.[GRAPHIC_LAYER_MEMBER_KEY];
  return typeof value === "string" ? value : void 0;
};
var memberIdCache = /* @__PURE__ */ new WeakMap();
function expectedMemberIds(instance, frame) {
  const cached = memberIdCache.get(instance);
  if (cached && cached.w === frame.width && cached.h === frame.height) return cached.ids;
  const expanded = expandGraphicInstance(instance, frame);
  const ids = new Set([...expanded.textClips, ...expanded.shapeClips, ...expanded.svgClips].map((clip) => clip.id));
  memberIdCache.set(instance, { w: frame.width, h: frame.height, ids });
  return ids;
}
function stripMembers(project, instanceIds) {
  if (instanceIds.size === 0) return project;
  const keep = (list) => list?.filter((clip) => {
    const owner = memberOf(clip);
    return !owner || !instanceIds.has(owner) || !clip.id.startsWith(`${owner}__`);
  });
  return {
    ...project,
    textClips: keep(project.textClips),
    shapeClips: keep(project.shapeClips),
    svgClips: keep(project.svgClips)
  };
}
function appendExpanded(project, expanded) {
  return {
    ...project,
    textClips: [...project.textClips ?? [], ...expanded.textClips],
    shapeClips: [...project.shapeClips ?? [], ...expanded.shapeClips],
    svgClips: [...project.svgClips ?? [], ...expanded.svgClips]
  };
}
function reconcileGraphicInstances(project) {
  const instances = project.graphicInstances;
  if (!instances?.length) return project;
  const byId = /* @__PURE__ */ new Map();
  for (const list of [project.textClips, project.shapeClips, project.svgClips]) {
    for (const clip of list ?? []) if (memberOf(clip)) byId.set(clip.id, clip);
  }
  let next = project;
  let changed = false;
  const kept = instances.map((instance) => {
    const expected = expectedMemberIds(instance, project.settings);
    const own = [...expected].map((id) => byId.get(id)).filter((clip) => !!clip);
    if (own.length === 0) return instance;
    const first = own[0];
    const together = own.every((clip) => clip.startTime === first.startTime && clip.duration === first.duration && clip.trackId === first.trackId);
    const inSync = together && first.startTime === instance.startTime && first.duration === instance.duration && first.trackId === instance.trackId;
    if (inSync && own.length === expected.size) return instance;
    const adopted = together ? {
      ...instance,
      startTime: Math.max(0, first.startTime),
      trackId: first.trackId,
      duration: clampGraphicDuration(instance.template, first.duration)
    } : instance;
    next = stripMembers(next, /* @__PURE__ */ new Set([instance.id]));
    next = appendExpanded(next, expandGraphicInstance(adopted, project.settings));
    changed = true;
    return adopted;
  });
  return changed ? { ...next, graphicInstances: kept } : project;
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/video/speed-engine.ts
var SPEED_MIN = 0.1;
var SPEED_MAX = 20;

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/audio/audio-effect-routing.ts
var getPanFromAudioEffects = (effects) => {
  const panEffect = effects.find(
    (effect) => effect.type === "pan" && typeof effect.params.value === "number"
  );
  if (!panEffect) {
    return 0;
  }
  return Math.max(
    -1,
    Math.min(1, panEffect.params.value)
  );
};

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/audio/clip-audio-resolution.ts
var LINK_TOLERANCE_SECONDS = 0.01;
var getClipAudioTrackIndex = (clip) => {
  const sourceTrackIndex = clip.metadata?.sourceAudioTrackIndex;
  return typeof sourceTrackIndex === "number" && Number.isFinite(sourceTrackIndex) ? sourceTrackIndex : clip.audioTrackIndex ?? 0;
};
var isAlignedLinkedClip = (clip, candidate) => candidate.id !== clip.id && (candidate.mediaId === clip.mediaId || candidate.metadata?.separatedFromClipId === clip.id || clip.metadata?.separatedFromClipId === candidate.id || candidate.metadata?.separatedFromClipId === (clip.metadata?.splitSourceClipId ?? clip.id) || clip.metadata?.separatedFromClipId === (candidate.metadata?.splitSourceClipId ?? candidate.id)) && getClipAudioTrackIndex(candidate) === getClipAudioTrackIndex(clip) && Math.abs(candidate.startTime - clip.startTime) < LINK_TOLERANCE_SECONDS && Math.abs(candidate.inPoint - clip.inPoint) < LINK_TOLERANCE_SECONDS;
var getLinkedAudioClips = (clip, timeline) => {
  const linkedClips = [];
  for (const track of timeline.tracks) {
    if (track.id === clip.trackId) {
      continue;
    }
    for (const candidate of track.clips) {
      if (isAlignedLinkedClip(clip, candidate)) {
        linkedClips.push({ clip: candidate, track });
      }
    }
  }
  return linkedClips;
};
var resolveClipBaseVolumeAutomation = (clip, timeline) => {
  const directAutomation = clip.automation?.volume ?? [];
  if (directAutomation.length > 0) {
    return directAutomation;
  }
  const linkedClip = getLinkedAudioClips(clip, timeline).find(
    (entry) => (entry.clip.automation?.volume?.length ?? 0) > 0
  );
  return linkedClip?.clip.automation?.volume ?? [];
};

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/editing/clip-fragments.ts
var finite2 = (value) => Number.isFinite(value);
var clock = (offset, duration) => ({ offset, duration });
function fragmentFade(clip, offset) {
  const fade = clip.fade;
  if (!fade || !fade.fadeIn && !fade.fadeOut) return fade;
  const local = clock(0, clip.duration), origin = fade.origin ?? local;
  const inClock = "fadeIn" in origin && origin.fadeIn === false ? local : origin;
  const outClock = "fadeOut" in origin && origin.fadeOut === false ? local : "out" in origin ? origin.out ?? origin : origin;
  const incoming = clock(inClock.offset + offset, inClock.duration);
  const outgoing = clock(outClock.offset + offset, outClock.duration);
  return {
    fadeIn: fade.fadeIn,
    fadeOut: fade.fadeOut,
    origin: {
      ...incoming,
      ...outgoing.offset !== incoming.offset || outgoing.duration !== incoming.duration ? { out: outgoing } : {}
    }
  };
}
function fragmentAutomation(points, offset, duration, base, minimum, maximum) {
  if (!points) return void 0;
  const clamp = (value) => Math.max(minimum, Math.min(maximum, value));
  const sorted = points.filter(
    (point) => finite2(point.time) && point.time >= 0 && finite2(point.value)
  ).map((point) => ({ ...point, value: clamp(point.value) })).sort((a, b) => a.time - b.time);
  if (!sorted.length) return [];
  const sample = (time) => {
    let previous = { time: 0, value: clamp(base) };
    for (const point of sorted) {
      if (point.time <= time) {
        previous = point;
        continue;
      }
      const span = point.time - previous.time;
      return span > 0 ? previous.value + (point.value - previous.value) * Math.max(0, (time - previous.time) / span) : point.value;
    }
    return previous.value;
  };
  return [
    { time: 0, value: sample(offset) },
    ...sorted.filter((point) => point.time > offset && point.time < offset + duration).map((point) => ({ ...point, time: point.time - offset })),
    { time: duration, value: sample(offset + duration) }
  ];
}
function suffix(id, pieceId, index) {
  return `${id.slice(0, 48)}:${pieceId}:${index}`;
}
function ownerMetadata(metadata, beforeId, afterId) {
  return metadata?.templateSource?.ownerClipId === beforeId ? {
    ...metadata,
    templateSource: { ...metadata.templateSource, ownerClipId: afterId }
  } : metadata;
}
function createClipFragment(clip, slice, id, project) {
  const offset = slice.fromTime - clip.startTime, end2 = offset + slice.duration;
  if (![offset, end2, slice.startTime, slice.duration].every(finite2) || slice.startTime < 0 || slice.duration <= 0)
    throw new Error("The clip fragment has invalid timing.");
  const rate = Math.abs(clip.speed ?? 1);
  if (!finite2(rate) || rate < SPEED_MIN || rate > SPEED_MAX)
    throw new Error("The clip has an invalid playback speed.");
  const generated = project.mediaLibrary.items.find((media) => media.id === clip.mediaId)?.type === "image" || !!clip.metadata?.motionClip;
  const sourceEnd = generated ? clip.inPoint + clip.duration * rate : clip.outPoint;
  const nonlinear = !!clip.speedKeyframes?.length || !!clip.freezeFrames?.length;
  const sourceRate = nonlinear ? 1 : rate, reversed = !nonlinear && (clip.reversed || (clip.speed ?? 1) < 0);
  const mediaDuration = project.mediaLibrary.items.find(
    (media) => media.id === clip.mediaId
  )?.metadata.duration;
  const sourceLimit = generated ? Infinity : typeof mediaDuration === "number" && finite2(mediaDuration) && mediaDuration > 0 ? mediaDuration : sourceEnd;
  const sample = (time) => {
    if (time === 0) return reversed ? sourceEnd : clip.inPoint;
    if (time === clip.duration) return reversed ? clip.inPoint : sourceEnd;
    return Math.max(
      0,
      Math.min(
        sourceLimit,
        reversed ? sourceEnd - time * sourceRate : clip.inPoint + time * sourceRate
      )
    );
  };
  const first = sample(offset), last = sample(end2), sameId = id === clip.id;
  const volumePoints = resolveClipBaseVolumeAutomation(clip, project.timeline);
  const automation = clip.automation || volumePoints.length ? {
    ...clip.automation,
    ...volumePoints.length || clip.automation?.volume ? {
      volume: fragmentAutomation(
        volumePoints,
        offset,
        slice.duration,
        clip.volume,
        0,
        4
      )
    } : {},
    ...clip.automation?.pan ? {
      pan: fragmentAutomation(
        clip.automation.pan,
        offset,
        slice.duration,
        getPanFromAudioEffects(clip.audioEffects),
        -1,
        1
      )
    } : {}
  } : void 0;
  const keys = clip.keyframes.map((key, i) => ({
    ...key,
    id: sameId ? key.id : suffix(key.id, id, i),
    time: key.time - offset
  }));
  const effects = (items) => sameId ? items : items.map((effect, i) => ({
    ...effect,
    id: suffix(effect.id, id, i),
    metadata: ownerMetadata(effect.metadata, clip.id, id)
  }));
  const metadata = {
    ...ownerMetadata(clip.metadata, clip.id, id),
    splitSourceClipId: clip.metadata?.splitSourceClipId ?? clip.id
  };
  const { objectRemoval: _ownRemoval, ...rest } = clip;
  return {
    ...sameId ? clip : rest,
    id,
    startTime: slice.startTime,
    duration: slice.duration,
    inPoint: Math.min(first, last),
    outPoint: Math.max(first, last),
    metadata,
    keyframes: keys,
    effects: effects(clip.effects),
    audioEffects: effects(clip.audioEffects),
    ...clip.fade ? { fade: fragmentFade(clip, offset) } : {},
    ...automation ? { automation } : {},
    ...clip.emphasisAnimation ? {
      emphasisAnimation: {
        ...clip.emphasisAnimation,
        startTime: (clip.emphasisAnimation.startTime ?? 0) - offset
      }
    } : {}
  };
}
function hash(value) {
  let result = 2166136261;
  for (let i = 0; i < value.length; i++)
    result = Math.imul(result ^ value.charCodeAt(i), 16777619);
  return (result >>> 0).toString(16);
}
function prepareClipSplit(project, clipId, time, operationId) {
  const track = project.timeline.tracks.find(
    (track2) => track2.clips.some((clip2) => clip2.id === clipId)
  );
  const clip = track?.clips.find((clip2) => clip2.id === clipId);
  if (!clip || !track)
    throw new Error("The source clip is no longer available.");
  if (track.locked)
    throw new Error("Unlock the source track before splitting.");
  if (!finite2(time) || time <= clip.startTime || time >= clip.startTime + clip.duration)
    throw new Error("Split time must be inside the source clip.");
  const rightClipId = `split-${hash(operationId)}-${hash(clip.id)}`;
  const ownerIds = [
    ...project.timeline.tracks.flatMap((track2) => track2.clips),
    ...project.textClips ?? [],
    ...project.shapeClips ?? [],
    ...project.svgClips ?? [],
    ...project.stickerClips ?? [],
    ...project.nestedInstances ?? [],
    ...project.adjustmentLayers ?? []
  ];
  if (ownerIds.some((item) => item.id === rightClipId))
    throw new Error("The split piece ID is already in use.");
  const index = track.clips.indexOf(clip), offset = time - clip.startTime;
  const left = createClipFragment(
    clip,
    {
      startTime: clip.startTime,
      duration: offset,
      fromTime: clip.startTime,
      inserted: false
    },
    clip.id,
    project
  );
  const right = createClipFragment(
    clip,
    {
      startTime: time,
      duration: clip.duration - offset,
      fromTime: time,
      inserted: false
    },
    rightClipId,
    project
  );
  const edits = [
    {
      kind: "media",
      id: clip.id,
      trackId: track.id,
      index,
      before: clip,
      after: left
    },
    {
      kind: "media",
      id: right.id,
      trackId: track.id,
      index: index + 1,
      before: null,
      after: right
    }
  ];
  track.transitions.forEach((transition, i) => {
    const outgoing = transition.clipAId === clip.id && (transition.clipBId || transition.edge !== "in");
    if (!outgoing && transition.clipAId !== clip.id && transition.clipBId !== clip.id)
      return;
    const target = outgoing ? right : left;
    const next = {
      ...transition,
      ...outgoing ? { clipAId: right.id } : {},
      duration: Math.min(transition.duration, target.duration)
    };
    if (next.clipAId !== transition.clipAId || next.duration !== transition.duration)
      edits.push({
        kind: "transition",
        id: transition.id,
        trackId: track.id,
        index: i,
        before: transition,
        after: next
      });
  });
  project.nestedInstances?.forEach((instance, i) => {
    if (instance.id !== clip.id) return;
    for (const [n, item] of [left, right].entries())
      edits.push({
        kind: "nested",
        id: item.id,
        trackId: track.id,
        index: i + n,
        before: n ? null : instance,
        after: {
          ...instance,
          id: item.id,
          startTime: item.startTime,
          duration: item.duration,
          inPoint: item.inPoint,
          outPoint: item.outPoint
        }
      });
  });
  project.masks?.forEach((mask, i) => {
    if (mask.clipId !== clip.id) return;
    const id = suffix(mask.id, right.id, i);
    edits.push({
      kind: "mask",
      id,
      trackId: track.id,
      index: i + 1,
      before: null,
      after: {
        ...mask,
        id,
        clipId: right.id,
        keyframes: mask.keyframes.map((key, k) => ({
          ...key,
          id: suffix(key.id, right.id, k)
        }))
      }
    });
  });
  project.particleEffects?.forEach((effect, i) => {
    if (effect.clipId !== clip.id) return;
    const id = suffix(effect.id, right.id, i);
    edits.push({
      kind: "particle",
      id,
      trackId: track.id,
      index: i + 1,
      before: null,
      after: {
        ...effect,
        id,
        seedId: effect.seedId ?? effect.id,
        clipId: right.id,
        clipStartTime: (effect.clipStartTime ?? clip.startTime) + offset
      }
    });
  });
  return { label: "Split clip", delta: 0, edits, rightClipId };
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/editing/sync-lock.ts
var EPS = 1e-6;
var OVERLAY_FIELDS = [
  "textClips",
  "shapeClips",
  "svgClips",
  "stickerClips",
  "adjustmentLayers",
  "motionInstances"
];
var isSyncLocked = (track) => track.syncLock !== false;
function isDerivedMulticamAudioTrack(project, track) {
  if (track.clips.length === 0) return false;
  return track.clips.every((clip) => {
    const id = clip.metadata?.multicamAudio;
    return typeof id === "string" && project.multicamSources?.some((s) => s.id === id && s.audio.mode === "fixed") === true;
  });
}
function syncFollowerTrackIds(project, editTrackIds) {
  const edit = new Set(editTrackIds);
  return project.timeline.tracks.filter(
    (track) => !track.locked && isSyncLocked(track) && !edit.has(track.id) && !isDerivedMulticamAudioTrack(project, track)
  ).map((track) => track.id);
}
var SyncLockBlockedError = class extends Error {
  trackId;
  trackName;
  start;
  end;
  constructor(track, start, end2) {
    const range = `${start.toFixed(2)}s-${end2.toFixed(2)}s`;
    super(
      `Sync Lock blocked this edit: "${track.name}" has content between ${range}. Move it, or turn off Sync Lock on "${track.name}".`
    );
    this.name = "SyncLockBlockedError";
    this.trackId = track.id;
    this.trackName = track.name;
    this.start = start;
    this.end = end2;
  }
};
function trackSpans(project, trackId) {
  const spans = [];
  const track = project.timeline.tracks.find((t) => t.id === trackId);
  for (const clip of track?.clips ?? []) spans.push(clip);
  for (const field of OVERLAY_FIELDS) {
    const items = project[field] ?? [];
    for (const item of items) if (item.trackId === trackId) spans.push(item);
  }
  return spans;
}
function findSyncBlocker(project, trackIds, start, end2) {
  const wanted = new Set(trackIds);
  for (const track of project.timeline.tracks) {
    if (!wanted.has(track.id)) continue;
    const blocked = trackSpans(project, track.id).some(
      (span) => span.startTime < end2 - EPS && span.startTime + span.duration > start + EPS
    );
    if (blocked) return track;
  }
  return null;
}
function assertRangeEmptyOnTracks(project, trackIds, start, end2) {
  const blocker = findSyncBlocker(project, trackIds, start, end2);
  if (blocker) throw new SyncLockBlockedError(blocker, start, end2);
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/editing/premiere-edits.ts
var EPS2 = 1e-6;
var ADJACENT = 1e-3;
var end = (item) => item.startTime + item.duration;
function splitAt(work, trackIds, time, operationId, counter) {
  let current = work;
  for (const trackId of trackIds) {
    const track = current.timeline.tracks.find((t) => t.id === trackId);
    if (!track) continue;
    for (const clip of track.clips) {
      if (clip.startTime < time - EPS2 && end(clip) > time + EPS2) {
        const plan = prepareClipSplit(
          current,
          clip.id,
          time,
          `${operationId}:${counter.n++}`
        );
        current = applyTimelineToolEdits(current, plan.edits);
      }
    }
  }
  return splitOverlays(current, trackIds, time, operationId, counter);
}
function splitOverlays(work, trackIds, time, operationId, counter) {
  const tracks2 = new Set(trackIds);
  let next = null;
  for (const field of Object.values(collections)) {
    const items = work[field] ?? [];
    if (!items.some(
      (item) => tracks2.has(item.trackId) && item.startTime < time - EPS2 && end(item) > time + EPS2
    ))
      continue;
    const result = [];
    for (const item of items) {
      if (!tracks2.has(item.trackId) || item.startTime >= time - EPS2 || end(item) <= time + EPS2) {
        result.push(item);
        continue;
      }
      const offset = time - item.startTime;
      const right = resizeKeys(
        {
          ...structuredClone(item),
          id: `${item.id.slice(0, 48)}:split:${operationId}:${counter.n++}`,
          startTime: time
        },
        item.duration - offset
      );
      result.push(resizeKeys(item, offset), right);
    }
    next = { ...next ?? work, [field]: result };
  }
  return next ?? work;
}
function collapse(time, start, stop) {
  if (time <= start) return time;
  return time >= stop ? time - (stop - start) : start;
}
function remapWords(subtitle, map) {
  if (!subtitle.words) return {};
  const words = subtitle.words.map((word) => ({
    ...word,
    startTime: map(word.startTime),
    endTime: map(word.endTime)
  })).filter((word) => word.endTime - word.startTime > EPS2);
  const changed = words.length !== subtitle.words.length;
  return {
    words,
    ...changed && words.length ? { text: words.map((word) => word.text).join(" ") } : {}
  };
}
var allTracksRipple = (project, rippled) => {
  const set = new Set(rippled);
  return project.timeline.tracks.every((track) => set.has(track.id));
};
function closeMarker(marker, start, stop) {
  const duration = marker.duration ?? 0;
  const end2 = marker.time + duration;
  if (duration <= EPS2) {
    if (marker.time < start - EPS2) return [marker];
    if (marker.time >= stop - EPS2) return [{ ...marker, time: collapse(marker.time, start, stop) }];
    return [];
  }
  if (end2 <= start + EPS2) return [marker];
  if (marker.time >= stop - EPS2) return [{ ...marker, time: collapse(marker.time, start, stop) }];
  if (marker.time >= start - EPS2 && end2 <= stop + EPS2) return [];
  const newTime = Math.min(marker.time, start);
  const newEnd = end2 > stop + EPS2 ? collapse(end2, start, stop) : start;
  return [{ ...marker, time: newTime, duration: newEnd - newTime }];
}
function openTimelineGap(work, at, length, operationId, moveCaptions = true) {
  const markers = work.timeline.markers.map((marker) => {
    if (marker.time >= at - EPS2) return { ...marker, time: marker.time + length };
    if (marker.duration && marker.time + marker.duration > at + EPS2)
      return { ...marker, duration: marker.duration + length };
    return marker;
  });
  const subtitles = !moveCaptions ? work.timeline.subtitles : work.timeline.subtitles.flatMap((subtitle) => {
    if (subtitle.endTime <= at + EPS2) return [subtitle];
    if (subtitle.startTime >= at - EPS2)
      return [
        {
          ...subtitle,
          startTime: subtitle.startTime + length,
          endTime: subtitle.endTime + length,
          ...subtitle.words ? {
            words: subtitle.words.map((word) => ({
              ...word,
              startTime: word.startTime + length,
              endTime: word.endTime + length
            }))
          } : {}
        }
      ];
    const words = subtitle.words?.length ? subtitle.words : void 0;
    const tokens = words ? null : subtitle.text.split(/\s+/).filter(Boolean);
    let before = words?.filter(
      (word) => (word.startTime + word.endTime) / 2 < at
    );
    let after = words?.filter(
      (word) => (word.startTime + word.endTime) / 2 >= at
    );
    let leftText = null;
    let rightText = null;
    if (tokens) {
      const fraction = (at - subtitle.startTime) / (subtitle.endTime - subtitle.startTime);
      const cut = Math.min(
        tokens.length,
        Math.max(0, Math.round(tokens.length * fraction))
      );
      const keepLeft = tokens.length < 2 || cut === 0 || cut === tokens.length ? fraction >= 0.5 : null;
      if (keepLeft === true) leftText = subtitle.text;
      else if (keepLeft === false) rightText = subtitle.text;
      else {
        leftText = tokens.slice(0, cut).join(" ");
        rightText = tokens.slice(cut).join(" ");
      }
    } else {
      if (!before?.length) before = void 0;
      if (!after?.length) after = void 0;
    }
    const hasLeft = tokens ? leftText !== null : !!before;
    const hasRight = tokens ? rightText !== null : !!after;
    const result = [];
    if (hasLeft)
      result.push({
        ...subtitle,
        endTime: at,
        ...before ? {
          words: before.map((word) => ({
            ...word,
            endTime: Math.min(word.endTime, at)
          })),
          text: before.map((word) => word.text).join(" ")
        } : { text: leftText ?? subtitle.text }
      });
    if (hasRight)
      result.push({
        ...subtitle,
        id: hasLeft ? `${subtitle.id.slice(0, 48)}:split:${operationId}` : subtitle.id,
        startTime: at + length,
        endTime: subtitle.endTime + length,
        ...after ? {
          words: after.map((word) => ({
            ...word,
            startTime: Math.max(word.startTime, at) + length,
            endTime: word.endTime + length
          })),
          text: after.map((word) => word.text).join(" ")
        } : { text: rightText ?? subtitle.text }
      });
    return result;
  });
  return { ...work, timeline: { ...work.timeline, markers, subtitles } };
}
function upperBound(values, x) {
  let lo = 0, hi = values.length;
  while (lo < hi) {
    const mid = lo + hi >> 1;
    if (values[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
function removeTimelineSpans(work, ranges, moveCaptions = true) {
  if (!ranges.length) return work;
  const asc = [...ranges].sort((a, b) => a.start - b.start);
  const stops = asc.map((r) => r.stop - EPS2);
  const starts = asc.map((r) => r.start);
  const prefix = [0];
  for (const r of asc) prefix.push(prefix[prefix.length - 1] + (r.stop - r.start));
  const mapTime = (time) => {
    const done = upperBound(stops, time);
    const shift = prefix[done];
    const next = asc[done];
    if (next && time > next.start && time < next.stop - EPS2) return next.start - shift;
    return time - shift;
  };
  const markers = work.timeline.markers.flatMap((marker) => {
    const left = upperBound(stops, marker.time);
    const reach = upperBound(starts, marker.time + (marker.duration ?? 0) + EPS2);
    let current = [marker];
    for (let i = reach - 1; i >= left; i--)
      current = current.flatMap((m) => closeMarker(m, asc[i].start, asc[i].stop));
    const shift = prefix[left];
    return shift === 0 ? current : current.map((m) => ({ ...m, time: m.time - shift }));
  });
  const subtitles = !moveCaptions ? work.timeline.subtitles : work.timeline.subtitles.flatMap((subtitle) => {
    const startTime = mapTime(subtitle.startTime), endTime = mapTime(subtitle.endTime);
    if (endTime - startTime <= EPS2) return [];
    if (startTime === subtitle.startTime && endTime === subtitle.endTime && !subtitle.words)
      return [subtitle];
    return [{ ...subtitle, startTime, endTime, ...remapWords(subtitle, mapTime) }];
  });
  return { ...work, timeline: { ...work.timeline, markers, subtitles } };
}
function openTimelineGaps(work, gaps, operationId, moveCaptions = true) {
  if (!gaps.length) return work;
  const asc = [...gaps].sort((a, b) => a.at - b.at);
  const ats = asc.map((g) => g.at);
  const prefix = [0];
  for (const g of asc) prefix.push(prefix[prefix.length - 1] + g.length);
  const straddled = moveCaptions && work.timeline.subtitles.some((subtitle) => {
    const first = upperBound(ats, subtitle.startTime + EPS2);
    return first < asc.length && asc[first].at < subtitle.endTime - EPS2;
  });
  if (straddled) {
    let sequential = work;
    for (const g of [...asc].reverse())
      sequential = openTimelineGap(sequential, g.at, g.length, operationId, moveCaptions);
    return sequential;
  }
  const markers = work.timeline.markers.map((marker) => {
    const shiftIndex = upperBound(ats, marker.time + EPS2);
    const shift = prefix[shiftIndex];
    let duration = marker.duration;
    if (duration) {
      const stretched = upperBound(ats, marker.time + duration - EPS2) - shiftIndex;
      if (stretched > 0)
        duration += prefix[shiftIndex + stretched] - prefix[shiftIndex];
    }
    return shift === 0 && duration === marker.duration ? marker : { ...marker, time: marker.time + shift, ...duration !== void 0 ? { duration } : {} };
  });
  const subtitles = !moveCaptions ? work.timeline.subtitles : work.timeline.subtitles.map((subtitle) => {
    const shift = prefix[upperBound(ats, subtitle.startTime + EPS2)];
    if (shift === 0) return subtitle;
    return {
      ...subtitle,
      startTime: subtitle.startTime + shift,
      endTime: subtitle.endTime + shift,
      ...subtitle.words ? {
        words: subtitle.words.map((word) => ({
          ...word,
          startTime: word.startTime + shift,
          endTime: word.endTime + shift
        }))
      } : {}
    };
  });
  return { ...work, timeline: { ...work.timeline, markers, subtitles } };
}
function shiftAfter(work, trackIds, from, delta) {
  return shiftAfterBatch(work, trackIds, [{ from, delta }]);
}
function shiftAfterBatch(work, trackIds, steps) {
  const tracks2 = new Set(trackIds);
  const sorted = [...steps].sort((a, b) => a.from - b.from);
  if (!sorted.length || !tracks2.size) return work;
  const froms = sorted.map((s) => s.from - EPS2);
  const prefix = [];
  let sum = 0;
  for (const step of sorted) prefix.push(sum += step.delta);
  const offsetAt = (time) => {
    let lo = 0, hi = froms.length;
    while (lo < hi) {
      const mid = lo + hi >> 1;
      if (froms[mid] <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo === 0 ? null : prefix[lo - 1];
  };
  const moved = /* @__PURE__ */ new Map();
  const shiftItem = (item) => {
    const offset = offsetAt(item.startTime);
    if (offset === null) return item;
    const startTime = Math.max(0, item.startTime + offset);
    moved.set(item.id, offset);
    return { ...item, startTime };
  };
  const next = {
    ...work,
    timeline: {
      ...work.timeline,
      tracks: work.timeline.tracks.map((track) => {
        if (!tracks2.has(track.id)) return track;
        let changed = false;
        const clips = track.clips.map((clip) => {
          const result = shiftItem(clip);
          if (result !== clip) changed = true;
          return result;
        });
        return changed ? { ...track, clips } : track;
      })
    }
  };
  for (const field of Object.values(collections)) {
    const items = work[field] ?? [];
    if (!items.some((item) => item.trackId && tracks2.has(item.trackId))) continue;
    let changed = false;
    const shifted = items.map((item) => {
      if (!item.trackId || !tracks2.has(item.trackId)) return item;
      const result = shiftItem(item);
      if (result !== item) changed = true;
      return result;
    });
    if (changed) Object.assign(next, { [field]: shifted });
  }
  if (next.nestedInstances?.some((item) => moved.has(item.id)))
    next.nestedInstances = next.nestedInstances.map(
      (item) => moved.has(item.id) ? { ...item, startTime: Math.max(0, item.startTime + moved.get(item.id)) } : item
    );
  if (next.particleEffects?.some((effect) => moved.has(effect.clipId)))
    next.particleEffects = next.particleEffects.map(
      (effect) => moved.has(effect.clipId) && typeof effect.clipStartTime === "number" ? { ...effect, clipStartTime: Math.max(0, effect.clipStartTime + moved.get(effect.clipId)) } : effect
    );
  return next;
}
function adjacent(a, b) {
  return !!a && !!b && Math.abs(end(a) - b.startTime) <= ADJACENT;
}
function pruneTransitions(work, reference) {
  const referenceTracks = new Map(
    reference.timeline.tracks.map((track) => [track.id, track])
  );
  return {
    ...work,
    timeline: {
      ...work.timeline,
      tracks: work.timeline.tracks.map((track) => {
        const before = referenceTracks.get(track.id);
        const clips = new Map(track.clips.map((clip) => [clip.id, clip]));
        const previous = new Map(
          (before?.clips ?? []).map((clip) => [clip.id, clip])
        );
        const transitions = track.transitions.filter((t) => {
          const a = clips.get(t.clipAId);
          if (!a) return false;
          if (t.clipBId === void 0) return true;
          const b = clips.get(t.clipBId);
          if (!b) return false;
          return adjacent(a, b) || !adjacent(previous.get(t.clipAId), previous.get(t.clipBId));
        });
        return transitions.length === track.transitions.length ? track : { ...track, transitions };
      })
    }
  };
}
function same(a, b) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}
function diffList(kind, trackOf, before, after) {
  const edits = [];
  const oldItems = before ?? [], newItems = after ?? [];
  const afterById = new Map(newItems.map((item) => [item.id, item]));
  const beforeIds = new Set(oldItems.map((item) => item.id));
  oldItems.forEach((item, index) => {
    const next = afterById.get(item.id) ?? null;
    if (next && same(item, next)) return;
    edits.push({
      kind,
      id: item.id,
      trackId: trackOf(item) ?? "",
      index,
      before: item,
      after: next
    });
  });
  newItems.forEach((item, index) => {
    if (beforeIds.has(item.id)) return;
    edits.push({
      kind,
      id: item.id,
      trackId: trackOf(item) ?? "",
      index,
      before: null,
      after: item
    });
  });
  return edits;
}
function diffPlan(original, work, label) {
  const edits = [];
  const ownerTrack = /* @__PURE__ */ new Map();
  for (const project of [original, work])
    for (const track of project.timeline.tracks)
      for (const clip of track.clips) ownerTrack.set(clip.id, track.id);
  work.timeline.tracks.forEach((track, index) => {
    if (original.timeline.tracks.some((t) => t.id === track.id)) return;
    edits.push({
      kind: "track",
      id: track.id,
      trackId: track.id,
      index,
      before: null,
      after: { ...track, clips: [], transitions: [] }
    });
  });
  for (const [kind, field] of [
    ["marker", "markers"],
    ["subtitle", "subtitles"]
  ])
    edits.push(
      ...diffList(
        kind,
        () => void 0,
        original.timeline[field],
        work.timeline[field]
      )
    );
  for (const track of work.timeline.tracks) {
    const old = original.timeline.tracks.find((t) => t.id === track.id);
    edits.push(
      ...diffList("media", () => track.id, old?.clips, track.clips),
      ...diffList(
        "transition",
        () => track.id,
        old?.transitions,
        track.transitions
      )
    );
  }
  for (const [kind, field] of Object.entries(collections))
    edits.push(
      ...diffList(
        kind,
        (item) => item.trackId,
        original[field],
        work[field]
      )
    );
  for (const [kind, field] of Object.entries(ownedCollections))
    edits.push(
      ...diffList(
        kind,
        (item) => item.trackId ?? (item.clipId ? ownerTrack.get(item.clipId) : void 0),
        original[field],
        work[field]
      )
    );
  return { label, delta: 0, edits };
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/editing/ripple-delete.ts
var EPS3 = 1e-6;
function removeClipsById(work, ids) {
  const next = {
    ...work,
    timeline: {
      ...work.timeline,
      tracks: work.timeline.tracks.map(
        (track) => track.clips.some((clip) => ids.has(clip.id)) ? { ...track, clips: track.clips.filter((clip) => !ids.has(clip.id)) } : track
      )
    }
  };
  if (next.nestedInstances?.some((item) => ids.has(item.id)))
    next.nestedInstances = next.nestedInstances.filter((item) => !ids.has(item.id));
  for (const field of ["masks", "particleEffects"]) {
    const items = work[field] ?? [];
    if (items.some((item) => item.clipId && ids.has(item.clipId)))
      Object.assign(next, {
        [field]: items.filter((item) => !(item.clipId && ids.has(item.clipId)))
      });
  }
  return next;
}
function mergeRanges(ranges) {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start < last.end - EPS3) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}
function planRippleDelete(project, clipIds, _operationId) {
  return diffPlan(project, rippleDeleteWork(project, clipIds), "Ripple delete");
}
function rippleDeleteWork(project, clipIds) {
  if (!clipIds.length) throw new Error("There is nothing to delete.");
  const owners = /* @__PURE__ */ new Map();
  const trackOf = /* @__PURE__ */ new Map();
  for (const track of project.timeline.tracks)
    for (const clip of track.clips) {
      owners.set(clip.id, clip);
      trackOf.set(clip.id, track.id);
    }
  const clips = [...new Set(clipIds)].map((id) => {
    const clip = owners.get(id);
    if (!clip) throw new Error("The clip to delete no longer exists.");
    const track = project.timeline.tracks.find((t) => t.id === trackOf.get(id));
    if (track?.locked) throw new Error("Unlock the target track before editing.");
    return clip;
  });
  const editTracks = new Set(clips.map((clip) => trackOf.get(clip.id)));
  const followers = syncFollowerTrackIds(project, editTracks);
  const end2 = (clip) => clip.startTime + clip.duration;
  let work = project;
  const intervals = mergeRanges(
    clips.map((clip) => ({ start: clip.startTime, end: end2(clip) }))
  ).sort((a, b) => b.start - a.start);
  for (const interval of intervals) {
    if (followers.length)
      assertRangeEmptyOnTracks(work, followers, interval.start, interval.end);
  }
  work = removeClipsById(work, new Set(clips.map((clip) => clip.id)));
  const ownSteps = /* @__PURE__ */ new Map();
  for (const clip of clips) {
    const steps = ownSteps.get(trackOf.get(clip.id)) ?? [];
    steps.push({ from: end2(clip), delta: -clip.duration });
    ownSteps.set(trackOf.get(clip.id), steps);
  }
  for (const [trackId, steps] of ownSteps) work = shiftAfterBatch(work, [trackId], steps);
  work = shiftAfterBatch(
    work,
    followers,
    intervals.map((interval) => ({ from: interval.end, delta: -(interval.end - interval.start) }))
  );
  work = removeTimelineSpans(
    work,
    intervals.map((interval) => ({ start: interval.start, stop: interval.end })),
    false
  );
  return pruneTransitions(work, project);
}
function planRemoveGaps(project, trackId, _operationId) {
  const track = project.timeline.tracks.find((t) => t.id === trackId);
  if (!track) throw new Error("The target track no longer exists.");
  if (track.locked) throw new Error("Unlock the target track before editing.");
  const spans = mergeRanges(
    trackSpans(project, trackId).map((s) => ({ start: s.startTime, end: s.startTime + s.duration }))
  );
  const gaps = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start - cursor > EPS3) gaps.push({ start: cursor, end: span.start });
    cursor = Math.max(cursor, span.end);
  }
  const followers = syncFollowerTrackIds(project, [trackId]);
  let work = project;
  for (const gap of gaps.reverse()) {
    if (followers.length) assertRangeEmptyOnTracks(work, followers, gap.start, gap.end);
    work = shiftAfter(work, [trackId, ...followers], gap.end, -(gap.end - gap.start));
  }
  return diffPlan(project, work, "Remove gaps");
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/timeline/project-duration.ts
function timedEnd(item) {
  const startTime = Number.isFinite(item.startTime) ? item.startTime : 0;
  const duration = Number.isFinite(item.duration) ? item.duration : 0;
  return Math.max(0, startTime) + Math.max(0, duration);
}
function calculateProjectDuration(project) {
  let maxEnd = 0;
  const scoped = (project.sequences?.length ?? 0) > 1;
  const trackIds = new Set(project.timeline.tracks.map((track) => track.id));
  const clipIds = new Set(project.timeline.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
  const include = (items, by = "track") => {
    for (const item of items ?? []) {
      if (scoped) {
        if (by === "clip" ? !clipIds.has(item.id ?? "") : item.trackId !== void 0 && !trackIds.has(item.trackId)) continue;
      }
      maxEnd = Math.max(maxEnd, timedEnd(item));
    }
  };
  for (const track of project.timeline.tracks) include(track.clips);
  include(project.textClips);
  include(project.shapeClips);
  include(project.svgClips);
  include(project.stickerClips);
  include(project.adjustmentLayers);
  include(project.nestedInstances, "clip");
  include(project.motionInstances);
  for (const subtitle of project.timeline.subtitles ?? []) {
    const endTime = Number.isFinite(subtitle.endTime) ? subtitle.endTime : 0;
    maxEnd = Math.max(maxEnd, Math.max(0, endTime));
  }
  return maxEnd;
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/editing/timeline-tool-edit.ts
var timelineLists = {
  marker: "markers",
  subtitle: "subtitles"
};
var collections = {
  text: "textClips",
  shape: "shapeClips",
  svg: "svgClips",
  sticker: "stickerClips",
  adjustment: "adjustmentLayers",
  motion: "motionInstances"
};
var ownedCollections = { nested: "nestedInstances", mask: "masks", particle: "particleEffects" };
function resizeKeys(item, duration) {
  if (!("keyframes" in item)) return { ...item, duration };
  return {
    ...item,
    duration,
    keyframes: item.keyframes.map(
      (key) => key.id.startsWith("kf-exit-") ? {
        ...key,
        time: Math.max(
          0,
          Math.min(duration, duration + key.time - item.duration)
        )
      } : key
    )
  };
}
function applyTimelineToolEdits(project, edits) {
  const replace = (items, changes) => {
    const map = new Map(changes.map((edit) => [edit.id, edit.after]));
    const result = items.flatMap(
      (item) => map.has(item.id) ? map.get(item.id) ? [map.get(item.id)] : [] : [item]
    );
    for (const edit of changes.filter((edit2) => !edit2.before && edit2.after).sort((a, b) => a.index - b.index))
      result.splice(Math.min(result.length, edit.index), 0, edit.after);
    return result;
  };
  const trackEdits = edits.filter((edit) => edit.kind === "track");
  const baseTracks = trackEdits.length ? replace(project.timeline.tracks, trackEdits) : project.timeline.tracks;
  const next = {
    ...project,
    modifiedAt: Date.now(),
    timeline: {
      ...project.timeline,
      tracks: baseTracks.map((track) => {
        const media = edits.filter(
          (edit) => edit.kind === "media" && edit.trackId === track.id
        );
        const transitions = edits.filter(
          (edit) => edit.kind === "transition" && edit.trackId === track.id
        );
        return media.length || transitions.length ? {
          ...track,
          clips: media.length ? replace(track.clips, media) : track.clips,
          transitions: transitions.length ? replace(track.transitions, transitions) : track.transitions
        } : track;
      })
    }
  };
  for (const [kind, field] of Object.entries(collections)) {
    const changes = edits.filter((edit) => edit.kind === kind);
    if (changes.length)
      Object.assign(next, {
        [field]: replace(
          project[field] ?? [],
          changes
        )
      });
  }
  for (const [kind, field] of Object.entries(timelineLists)) {
    const changes = edits.filter((edit) => edit.kind === kind);
    if (changes.length)
      Object.assign(next.timeline, {
        [field]: replace(
          project.timeline[field] ?? [],
          changes
        )
      });
  }
  for (const [kind, field] of Object.entries(ownedCollections)) {
    const changes = edits.filter((edit) => edit.kind === kind);
    if (changes.length) Object.assign(next, { [field]: replace(project[field] ?? [], changes) });
  }
  if (next.nestedInstances) {
    const explicitInstances = new Set(edits.filter((edit) => edit.kind === "nested").map((edit) => edit.id));
    const clips = new Map(
      edits.filter((edit) => edit.kind === "media" && edit.after).map((edit) => [edit.id, edit.after])
    );
    Object.assign(next, {
      nestedInstances: next.nestedInstances.map((instance) => {
        if (explicitInstances.has(instance.id)) return instance;
        const clip = clips.get(instance.id);
        return clip ? {
          ...instance,
          startTime: clip.startTime,
          duration: clip.duration,
          inPoint: clip.inPoint,
          outPoint: clip.outPoint
        } : instance;
      })
    });
  }
  const reconciled = reconcileGraphicInstances(next);
  Object.assign(reconciled.timeline, { duration: calculateProjectDuration(reconciled) });
  return reconciled;
}

// ../../../scratch/narralume/vendor/openreel-video/packages/core/src/editing/clip-speed-edit.ts
var EPS4 = 1e-6;
var MIN_DURATION = 1e-3;
var clampSpeed = (value) => Math.min(SPEED_MAX, Math.max(SPEED_MIN, value));
function resolveClipRate(clip, edit) {
  const span = clip.outPoint - clip.inPoint;
  if (!(span > EPS4)) return null;
  if (edit.speed != null) return clampSpeed(edit.speed);
  if (edit.duration != null) return clampSpeed(span / Math.max(MIN_DURATION, edit.duration));
  if (edit.durationScale != null)
    return clampSpeed(span / Math.max(MIN_DURATION, clip.duration * edit.durationScale));
  return null;
}
function planClipSpeedEdit(project, clipIds, edit, options, operationId) {
  const label = options.ripple ? "Speed/duration (ripple)" : "Speed/duration";
  for (const value of [edit.speed, edit.duration, edit.durationScale])
    if (value != null && (!Number.isFinite(value) || value <= 0))
      throw new Error("Speed and duration must be positive numbers.");
  const wanted = new Set(clipIds);
  const changes = [];
  let found = 0;
  for (const track of project.timeline.tracks) {
    for (const clip of track.clips) {
      if (!wanted.has(clip.id)) continue;
      found++;
      if (track.locked) throw new Error("Unlock the target track before editing.");
      const rate = resolveClipRate(clip, edit);
      const retimes = rate != null;
      if (retimes && (clip.speedKeyframes?.length || clip.freezeFrames?.length))
        throw new Error("Remove speed ramps and freeze frames before changing speed or duration.");
      const duration = retimes ? (clip.outPoint - clip.inPoint) / rate : clip.duration;
      const next = {
        ...resizeKeys(clip, duration),
        ...retimes ? { speed: rate } : {},
        ...edit.reversed != null ? { reversed: edit.reversed } : {},
        ...edit.maintainPitch != null ? { pitchCorrection: edit.maintainPitch } : {}
      };
      const same2 = Math.abs(next.duration - clip.duration) < EPS4 && (next.speed ?? 1) === (clip.speed ?? 1) && (next.reversed ?? false) === (clip.reversed ?? false) && (next.pitchCorrection ?? true) === (clip.pitchCorrection ?? true);
      if (!same2) changes.push({ trackId: track.id, before: clip, after: next, delta: next.duration - clip.duration });
    }
  }
  if (!found) throw new Error("Select at least one clip.");
  if (!changes.length) return { label, delta: 0, edits: [] };
  changes.sort((a, b) => b.before.startTime - a.before.startTime);
  const retimed = changes.filter((c) => Math.abs(c.delta) > EPS4);
  if (!options.ripple) {
    for (const c of retimed) {
      if (c.delta <= 0) continue;
      const track = project.timeline.tracks.find((t) => t.id === c.trackId);
      const end2 = c.before.startTime + c.before.duration;
      const newEnd = c.after.startTime + c.after.duration;
      const wall = track.clips.find(
        (o) => o.id !== c.before.id && o.startTime >= end2 - EPS4 && o.startTime < newEnd - EPS4
      );
      if (wall)
        throw new Error("The slower clip would overlap the next clip. Turn on ripple to shift trailing clips.");
    }
  }
  const editTracks = [...new Set(changes.map((c) => c.trackId))];
  const followers = options.ripple ? syncFollowerTrackIds(project, editTracks) : [];
  const groups = [];
  if (options.ripple) {
    for (const c of [...retimed].sort((a, b) => a.before.startTime - b.before.startTime)) {
      const start = c.before.startTime;
      const end2 = start + c.before.duration;
      const last = groups[groups.length - 1];
      if (last && start < last.end - EPS4) {
        last.end = Math.max(last.end, end2);
        last.delta = Math.sign(last.delta) === Math.sign(c.delta) ? Math.sign(c.delta) * Math.min(Math.abs(last.delta), Math.abs(c.delta)) : 0;
      } else groups.push({ start, end: end2, delta: c.delta });
    }
    for (const g of groups)
      if (g.delta < -EPS4 && followers.length)
        assertRangeEmptyOnTracks(project, followers, g.end + g.delta, g.end);
  }
  const replacements = new Map(changes.map((c) => [c.before.id, c.after]));
  let work = {
    ...project,
    timeline: {
      ...project.timeline,
      tracks: project.timeline.tracks.map(
        (t) => editTracks.includes(t.id) ? { ...t, clips: t.clips.map((clip) => replacements.get(clip.id) ?? clip) } : t
      )
    }
  };
  if (options.ripple) {
    const stepsByTrack = /* @__PURE__ */ new Map();
    for (const c of retimed) {
      const steps = stepsByTrack.get(c.trackId) ?? [];
      steps.push({ from: c.before.startTime + c.before.duration, delta: c.delta });
      stepsByTrack.set(c.trackId, steps);
    }
    for (const [trackId, steps] of stepsByTrack) work = shiftAfterBatch(work, [trackId], steps);
    const counter = { n: 0 };
    const moveCaptions = allTracksRipple(project, [...editTracks, ...followers]);
    const live = [...groups].reverse().filter((g) => Math.abs(g.delta) > EPS4);
    if (followers.length) {
      for (const g of live) if (g.delta > 0) work = splitAt(work, followers, g.end, operationId, counter);
      work = shiftAfterBatch(work, followers, live.map((g) => ({ from: g.end, delta: g.delta })));
    }
    work = openTimelineGaps(
      work,
      live.filter((g) => g.delta > 0).map((g) => ({ at: g.end, length: g.delta })),
      operationId,
      moveCaptions
    );
    work = removeTimelineSpans(
      work,
      live.filter((g) => g.delta < 0).map((g) => ({ start: g.end + g.delta, stop: g.end })),
      moveCaptions
    );
  }
  return diffPlan(project, pruneTransitions(work, project), label);
}

// ../../../scratch/narralume/scripts/openreel_edit_bridge.mjs
function toOpenReelProject(tracks2, fps2) {
  return {
    id: "narralume-backend-or-bridge",
    name: "NARRALUME",
    createdAt: 0,
    modifiedAt: 0,
    settings: { width: 1920, height: 1080, frameRate: fps2, sampleRate: 48e3, channels: 2 },
    mediaLibrary: { items: [] },
    timeline: {
      duration: 3600,
      markers: [],
      subtitles: [],
      tracks: tracks2.map((t) => ({
        id: t.id,
        type: t.kind === "audio" ? "audio" : "video",
        name: t.name || t.id,
        locked: Boolean(t.locked),
        muted: Boolean(t.muted),
        hidden: false,
        syncLock: false,
        transitions: [],
        clips: (t.clips || []).map((c) => {
          const startF = Number(c.timeline_start_frame || 0);
          const durF = Math.max(1, Number(c.timeline_duration_frames || 24));
          const srcF = Number(c.source_pts || 0);
          return {
            id: String(c.id),
            mediaId: String(c.asset_id || ""),
            trackId: String(t.id),
            startTime: startF / fps2,
            duration: durF / fps2,
            inPoint: srcF / fps2,
            outPoint: (srcF + durF) / fps2,
            effects: [],
            audioEffects: [],
            transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, opacity: 1 },
            volume: 1,
            keyframes: []
          };
        })
      }))
    }
  };
}
function fromOpenReelProject(orProj, originalTracks, fps2, splitParentId = "") {
  const origById = /* @__PURE__ */ new Map();
  for (const t of originalTracks) {
    for (const c of t.clips || []) origById.set(String(c.id), c);
  }
  return originalTracks.map((origTrack) => {
    const updated = orProj.timeline.tracks.find((ut) => ut.id === origTrack.id);
    if (!updated) return origTrack;
    const nextClips = (updated.clips || []).map((oc) => {
      const base = origById.get(String(oc.id));
      const startFrame = Math.max(0, Math.round(oc.startTime * fps2));
      const durFrames = Math.max(1, Math.round(oc.duration * fps2));
      const srcPts = Math.max(0, Math.round((oc.inPoint ?? 0) * fps2));
      const speedPatch = typeof oc.speed === "number" && Number.isFinite(oc.speed) ? { speed: { num: Math.round(oc.speed * 100), den: 100, rate: oc.speed, reverse: Boolean(base?.speed?.reverse) } } : {};
      if (base) {
        return { ...base, timeline_start_frame: startFrame, timeline_duration_frames: durFrames, source_pts: srcPts, ...speedPatch };
      }
      const parent = (splitParentId ? origById.get(String(splitParentId)) : null) || origById.get(String(oc.id).replace(/-b$/, "")) || (origTrack.clips || []).find((c) => String(c.asset_id || "") === String(oc.mediaId || ""));
      const parentSpeedPatch = typeof oc.speed === "number" && Number.isFinite(oc.speed) ? { speed: { num: Math.round(oc.speed * 100), den: 100, rate: oc.speed, reverse: Boolean(parent?.speed?.reverse) } } : {};
      return {
        ...parent || {},
        id: String(oc.id),
        asset_id: String(oc.mediaId || parent?.asset_id || ""),
        timeline_start_frame: startFrame,
        timeline_duration_frames: durFrames,
        source_pts: srcPts,
        ...parentSpeedPatch
      };
    });
    return { ...origTrack, clips: nextClips };
  });
}
var raw = fs.readFileSync(0, "utf8");
var req = JSON.parse(raw || "{}");
var fps = Math.max(1, Number(req.fps || 24));
var tracks = Array.isArray(req.tracks) ? req.tracks : [];
var payload = req.payload || {};
var command = String(req.command || "");
var nextTracks = tracks;
if (command === "split_clip") {
  const cid = String(payload.clip_id || "");
  const splitSec = Number(payload.split_frame ?? payload.frame ?? 0) / fps;
  const orProj = toOpenReelProject(tracks, fps);
  const plan = prepareClipSplit(orProj, cid, splitSec, `${cid}-b`);
  const nextProj = applyTimelineToolEdits(orProj, plan.edits);
  nextTracks = fromOpenReelProject(nextProj, tracks, fps, cid);
} else if (command === "delete_clip") {
  const cid = String(payload.clip_id || "");
  const ripple = Boolean(payload.ripple);
  if (ripple) {
    const orProj = toOpenReelProject(tracks, fps);
    const plan = planRippleDelete(orProj, [cid], `ripple-${cid}`);
    const nextProj = applyTimelineToolEdits(orProj, plan.edits);
    nextTracks = fromOpenReelProject(nextProj, tracks, fps);
  } else {
    nextTracks = tracks.map((t) => t.locked ? t : { ...t, clips: (t.clips || []).filter((c) => String(c.id) !== cid) });
  }
} else if (command === "retime_clip") {
  const cid = String(payload.clip_id || "");
  const rawSp = payload.speed ?? payload.rate ?? 1;
  const parsedSp = typeof rawSp === "object" && rawSp !== null ? Number(rawSp.rate ?? Number(rawSp.num || 1) / Math.max(1, Number(rawSp.den || 1))) : Number(rawSp);
  const rate = Math.max(0.25, Math.min(4, Number.isFinite(parsedSp) && parsedSp > 0 ? parsedSp : 1));
  const orProj = toOpenReelProject(tracks, fps);
  const plan = planClipSpeedEdit(orProj, [cid], { speed: rate }, { ripple: Boolean(payload.ripple) }, `speed-${cid}`);
  const nextProj = applyTimelineToolEdits(orProj, plan.edits);
  nextTracks = fromOpenReelProject(nextProj, tracks, fps);
} else if (command === "remove_gaps") {
  const tid = String(payload.track_id || "V1");
  const orProj = toOpenReelProject(tracks, fps);
  const plan = planRemoveGaps(orProj, tid, `gaps-${tid}`);
  const nextProj = applyTimelineToolEdits(orProj, plan.edits);
  nextTracks = fromOpenReelProject(nextProj, tracks, fps);
} else {
  process.stdout.write(JSON.stringify({ ok: false, engine: "@openreel/core", error: `unsupported_command:${command}` }));
  process.exit(1);
}
process.stdout.write(JSON.stringify({ ok: true, engine: "@openreel/core", tracks: nextTracks }));
