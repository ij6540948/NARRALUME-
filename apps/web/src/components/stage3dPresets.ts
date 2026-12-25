import * as THREE from 'three';

export type CameraPresetId = 'standard' | 'dolly_in' | 'dolly_out' | 'pan' | 'truck' | 'orbit' | 'high_angle' | 'low_angle';
export type StageEnvId = 'darkroom' | 'daylight' | 'night_city' | 'softbox';
export type StageModelFormat = 'glb' | 'splat' | 'ply';

export interface CameraPresetDef {
  id: CameraPresetId;
  key: string;
  fallback: string;
  from: [number, number, number];
  to: [number, number, number];
  targetFrom: [number, number, number];
  targetTo: [number, number, number];
  orbitMotion?: boolean;
}

export interface StagePalette {
  bg: string;
  floor: string;
  subject: string;
  prop: string;
  gridCell: string;
  gridSection: string;
  accent: string;
}

export const FOCAL_OPTIONS = [24, 35, 50, 85, 135];

export const CAMERA_PRESETS: Record<CameraPresetId, CameraPresetDef> = {
  standard: { id: 'standard', key: 'stage3d.presetStandard', fallback: '标准平视', from: [0, 1.8, 5.4], to: [0, 1.8, 5.4], targetFrom: [0, 1.15, 0], targetTo: [0, 1.15, 0] },
  dolly_in: { id: 'dolly_in', key: 'stage3d.presetDollyIn', fallback: '推镜头', from: [0, 1.75, 6.2], to: [0, 1.55, 2.3], targetFrom: [0, 1.2, 0], targetTo: [0, 1.25, 0] },
  dolly_out: { id: 'dolly_out', key: 'stage3d.presetDollyOut', fallback: '拉镜头', from: [0, 1.55, 2.3], to: [0, 1.95, 6.8], targetFrom: [0, 1.25, 0], targetTo: [0, 1.1, 0] },
  pan: { id: 'pan', key: 'stage3d.presetPan', fallback: '摇镜头', from: [0, 1.7, 4.8], to: [0, 1.7, 4.8], targetFrom: [-1.8, 1.2, 0], targetTo: [1.8, 1.2, 0] },
  truck: { id: 'truck', key: 'stage3d.presetTruck', fallback: '移镜头', from: [-2.8, 1.65, 4.6], to: [2.8, 1.65, 4.6], targetFrom: [-0.8, 1.2, 0], targetTo: [0.8, 1.2, 0] },
  orbit: { id: 'orbit', key: 'stage3d.presetOrbit', fallback: '环绕运镜', from: [4.6, 2.0, 4.6], to: [-4.6, 2.0, 4.6], targetFrom: [0, 1.15, 0], targetTo: [0, 1.15, 0], orbitMotion: true },
  high_angle: { id: 'high_angle', key: 'stage3d.presetHigh', fallback: '俯拍机位', from: [0, 5.6, 4.0], to: [0, 5.2, 3.4], targetFrom: [0, 0.9, 0], targetTo: [0, 0.9, 0] },
  low_angle: { id: 'low_angle', key: 'stage3d.presetLow', fallback: '仰拍机位', from: [0.4, 0.45, 3.8], to: [-0.4, 0.4, 3.4], targetFrom: [0, 1.55, 0], targetTo: [0, 1.6, 0] },
};

export const ENV_LIGHTFORMERS: Record<StageEnvId, { ambient: number; fill: number; topColor: string; sideColor: string }> = {
  darkroom: { ambient: 0.28, fill: 0.45, topColor: 'rgb(210, 222, 255)', sideColor: 'rgb(112, 134, 214)' },
  daylight: { ambient: 0.65, fill: 0.85, topColor: 'rgb(255, 250, 240)', sideColor: 'rgb(186, 214, 248)' },
  night_city: { ambient: 0.22, fill: 0.55, topColor: 'rgb(104, 146, 232)', sideColor: 'rgb(232, 152, 108)' },
  softbox: { ambient: 0.52, fill: 0.72, topColor: 'rgb(245, 247, 252)', sideColor: 'rgb(220, 226, 240)' },
};

export function focalToFov(focalMm: number): number {
  return (2 * Math.atan(24 / (2 * Math.max(12, focalMm))) * 180) / Math.PI;
}

export function detectModelFormat(name: string): StageModelFormat | null {
  const low = name.toLowerCase();
  if (low.endsWith('.glb') || low.endsWith('.gltf')) return 'glb';
  if (low.endsWith('.splat')) return 'splat';
  if (low.endsWith('.ply')) return 'ply';
  return null;
}

export function kelvinToColor(kelvin: number): THREE.Color {
  const t = Math.min(12000, Math.max(1800, kelvin)) / 100;
  const r = t <= 66 ? 255 : Math.min(255, Math.max(0, 329.698727446 * Math.pow(t - 60, -0.1332047592)));
  const g =
    t <= 66
      ? Math.min(255, Math.max(0, 99.4708025861 * Math.log(t) - 161.1195681661))
      : Math.min(255, Math.max(0, 288.1221695283 * Math.pow(t - 60, -0.0755148492)));
  const b = t >= 66 ? 255 : t <= 19 ? 0 : Math.min(255, Math.max(0, 138.5177312231 * Math.log(t - 10) - 305.0447927307));
  return new THREE.Color(r / 255, g / 255, b / 255);
}

export function readStagePalette(theme: 'dark' | 'light'): StagePalette {
  if (typeof window === 'undefined') {
    return { bg: 'rgb(23, 24, 27)', floor: 'rgb(37, 40, 48)', subject: 'rgb(214, 222, 240)', prop: 'rgb(52, 57, 70)', gridCell: 'rgb(52, 57, 70)', gridSection: 'rgb(130, 149, 232)', accent: 'rgb(130, 149, 232)' };
  }
  const cs = getComputedStyle(document.documentElement);
  const v = (name: string, fb: string) => cs.getPropertyValue(name).trim() || fb;
  return {
    bg: v('--bg', theme === 'dark' ? 'rgb(23, 24, 27)' : 'rgb(242, 244, 248)'),
    floor: v('--surface-raised', theme === 'dark' ? 'rgb(37, 40, 48)' : 'rgb(232, 236, 244)'),
    subject: theme === 'dark' ? v('--text', 'rgb(242, 244, 248)') : v('--muted', 'rgb(78, 88, 107)'),
    prop: v('--border', theme === 'dark' ? 'rgb(52, 57, 70)' : 'rgb(184, 194, 212)'),
    gridCell: v('--border', theme === 'dark' ? 'rgb(52, 57, 70)' : 'rgb(210, 216, 228)'),
    gridSection: v('--accent', 'rgb(130, 149, 232)'),
    accent: v('--accent', 'rgb(130, 149, 232)'),
  };
}
