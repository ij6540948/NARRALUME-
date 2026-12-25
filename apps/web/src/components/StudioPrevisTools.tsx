import React, { useEffect, useRef, useState } from 'react';
import { Stage, Layer, Rect, Circle, Line, Image as KonvaImage, Text as KonvaText } from 'react-konva';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type Konva from 'konva';

export interface CropBoxPayload {
  x: number;
  y: number;
  w: number;
  h: number;
  canvas_w?: number;
  canvas_h?: number;
  nx?: number;
  ny?: number;
  nw?: number;
  nh?: number;
}

export interface Camera3DConfig {
  shot_size: string;
  movement: string;
  lens_mm: number;
  dof: 'shallow' | 'medium' | 'deep';
  speed: number;
  structural_engine: 'wan_camera_embedding' | 'prompt_guided';
  actor_pose?: 'standing' | 'walking' | 'confrontation' | 'seated';
  lighting?: string;
  actor_yaw?: number;
  [key: string]: unknown;
}

const OFFLINE_WORLD_GEOJSON = {
  type: 'FeatureCollection' as const,
  features: [
    // Simplified offline continents for zero-network MapLibre cinema scouting map
    { type: 'Feature' as const, properties: { name: '欧亚大陆' }, geometry: { type: 'Polygon' as const, coordinates: [[[-10,36],[0,43],[10,54],[28,60],[50,66],[90,72],[135,66],[142,52],[130,38],[122,31],[114,22],[104,10],[100,15],[88,22],[72,20],[60,25],[46,30],[36,36],[26,38],[12,44],[2,42],[-10,36]]] } },
    { type: 'Feature' as const, properties: { name: '日本列岛' }, geometry: { type: 'Polygon' as const, coordinates: [[[130,31],[136,34],[141,38],[145,44],[141,45],[138,39],[132,35],[130,31]]] } },
    { type: 'Feature' as const, properties: { name: '非洲' }, geometry: { type: 'Polygon' as const, coordinates: [[[-17,15],[-6,35],[10,37],[32,31],[43,12],[50,11],[40,-10],[33,-26],[18,-34],[12,-16],[9,4],[-8,5],[-17,15]]] } },
    { type: 'Feature' as const, properties: { name: '北美' }, geometry: { type: 'Polygon' as const, coordinates: [[[-165,62],[-140,68],[-95,68],[-65,48],[-76,36],[-82,25],[-97,22],[-106,20],[-118,32],[-125,48],[-150,60],[-165,62]]] } },
    { type: 'Feature' as const, properties: { name: '南美' }, geometry: { type: 'Polygon' as const, coordinates: [[[-80,10],[-62,11],[-35,-6],[-40,-23],[-54,-35],[-68,-54],[-75,-46],[-71,-18],[-81,-4],[-80,10]]] } },
    { type: 'Feature' as const, properties: { name: '大洋洲' }, geometry: { type: 'Polygon' as const, coordinates: [[[114,-22],[130,-12],[145,-15],[153,-28],[148,-38],[135,-35],[115,-34],[114,-22]]] } },
    { type: 'Feature' as const, properties: { name: '冰岛' }, geometry: { type: 'Polygon' as const, coordinates: [[[-24,64],[-14,64],[-14,66.5],[-24,66.5],[-24,64]]] } },
  ],
};

const OFFLINE_GRATICULE_MAJOR_GEOJSON = {
  type: 'FeatureCollection' as const,
  features: [
    ...[-60, -30, 0, 30, 60].map((lat) => ({
      type: 'Feature' as const,
      properties: {},
      geometry: { type: 'LineString' as const, coordinates: [[-180, lat], [180, lat]] },
    })),
    ...[-150, -120, -90, -60, -30, 0, 30, 60, 90, 120, 150].map((lng) => ({
      type: 'Feature' as const,
      properties: {},
      geometry: { type: 'LineString' as const, coordinates: [[lng, -80], [lng, 80]] },
    })),
  ],
};

const OFFLINE_GRATICULE_MINOR_GEOJSON = {
  type: 'FeatureCollection' as const,
  features: [
    ...Array.from({ length: 15 }, (_, i) => -70 + i * 10)
      .filter((lat) => lat % 30 !== 0)
      .map((lat) => ({
        type: 'Feature' as const,
        properties: {},
        geometry: { type: 'LineString' as const, coordinates: [[-180, lat], [180, lat]] },
      })),
    ...Array.from({ length: 35 }, (_, i) => -170 + i * 10)
      .filter((lng) => lng % 30 !== 0)
      .map((lng) => ({
        type: 'Feature' as const,
        properties: {},
        geometry: { type: 'LineString' as const, coordinates: [[lng, -80], [lng, 80]] },
      })),
  ],
};

const SCOUT_LOCATION_PRESETS: Array<{ label: string; lng: number; lat: number; zoom: number }> = [
  { label: '上海外滩', lng: 121.49, lat: 31.24, zoom: 3.6 },
  { label: '东京涩谷', lng: 139.7, lat: 35.66, zoom: 3.8 },
  { label: '巴黎左岸', lng: 2.34, lat: 48.85, zoom: 3.8 },
  { label: '冰岛黑沙滩', lng: -19.05, lat: 63.4, zoom: 4.0 },
  { label: '洛杉矶', lng: -118.25, lat: 34.05, zoom: 3.6 },
  { label: '香港维港', lng: 114.17, lat: 22.29, zoom: 4.0 },
  { label: '伦敦泰晤士', lng: -0.12, lat: 51.51, zoom: 3.8 },
  { label: '纽约曼哈顿', lng: -74.0, lat: 40.71, zoom: 3.8 },
];

const OFFLINE_LANDMARKS_GEOJSON = {
  type: 'FeatureCollection' as const,
  features: SCOUT_LOCATION_PRESETS.map((loc) => ({
    type: 'Feature' as const,
    properties: { name: loc.label },
    geometry: { type: 'Point' as const, coordinates: [loc.lng, loc.lat] },
  })),
};

const CAMERA_PRESETS: Record<string, { label: string; pos: [number, number, number]; lens_mm: number }> = {
  wide: { label: '广角全景', pos: [6, 3.6, 6.8], lens_mm: 24 },
  medium: { label: '中景跟拍', pos: [3.8, 2.2, 4.4], lens_mm: 35 },
  closeup: { label: '人物特写', pos: [1.8, 1.5, 2.2], lens_mm: 85 },
  overhead: { label: '俯拍走位', pos: [0.2, 7.5, 2.4], lens_mm: 28 },
  fpv: { label: '第一人称', pos: [0.2, 1.55, 1.1], lens_mm: 24 },
};

const MOVEMENT_PRESETS: Array<{ id: string; label: string; structural: boolean }> = [
  { id: 'static', label: '固定机位', structural: true },
  { id: 'push_in', label: '推进', structural: true },
  { id: 'pull_out', label: '拉远', structural: true },
  { id: 'pan_left', label: '左摇', structural: true },
  { id: 'pan_right', label: '右摇', structural: true },
  { id: 'pan_up', label: '上摇', structural: true },
  { id: 'pan_down', label: '下摇', structural: true },
  { id: 'orbit', label: '顺时针环绕', structural: true },
  { id: 'acw', label: '逆时针环绕', structural: true },
  { id: 'tracking', label: '主体跟拍', structural: false },
  { id: 'truck_left', label: '水平横移', structural: false },
  { id: 'pedestal_up', label: '垂直升降', structural: false },
];

const LIGHTING_PRESETS: Record<string, { label: string; ambient: number; keyPos: [number, number, number]; keyColor: string; keyIntensity: number; rimColor: string }> = {
  studio_3point: { label: '影棚三点布光', ambient: 0.55, keyPos: [4.5, 7, 4.5], keyColor: '#DDE7FF', keyIntensity: 1.25, rimColor: '#8295E8' },
  noir_contrast: { label: '悬疑硬光高反差', ambient: 0.2, keyPos: [6, 5.5, 1.5], keyColor: '#9FB6FF', keyIntensity: 1.65, rimColor: '#5B6BFF' },
  sunset_warm: { label: '黄昏电影暖光', ambient: 0.45, keyPos: [-5.5, 3.2, 4], keyColor: '#FDBA74', keyIntensity: 1.4, rimColor: '#F472B6' },
  overcast_soft: { label: '阴天柔光写实', ambient: 0.8, keyPos: [1, 8, 2], keyColor: '#E5E9F5', keyIntensity: 0.85, rimColor: '#A1A6B3' },
};

const ActorMannequin: React.FC<{
  position: [number, number, number];
  rotationY: number;
  color: string;
  pose: 'standing' | 'walking' | 'confrontation' | 'seated';
}> = ({ position, rotationY, color, pose }) => {
  const isSeated = pose === 'seated';
  const leftArmRot = pose === 'walking' ? 0.45 : pose === 'confrontation' ? -0.9 : 0.08;
  const rightArmRot = pose === 'walking' ? -0.45 : pose === 'confrontation' ? -0.4 : -0.08;
  const torsoY = isSeated ? 0.78 : 1.08;
  return (
    <group position={position} rotation={[0, rotationY, 0]}>
      {/* Base blocking ring */}
      <mesh position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.32, 0.4, 24]} />
        <meshBasicMaterial color={color} transparent opacity={0.65} />
      </mesh>
      {/* Head + Gaze directional visor */}
      <mesh position={[0, torsoY + 0.52, 0]}>
        <sphereGeometry args={[0.16, 18, 18]} />
        <meshStandardMaterial color="#E5E9F5" roughness={0.35} />
      </mesh>
      <mesh position={[0, torsoY + 0.52, 0.14]}>
        <boxGeometry args={[0.18, 0.06, 0.08]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={0.45} />
      </mesh>
      {/* Neck & Torso */}
      <mesh position={[0, torsoY + 0.32, 0]}>
        <cylinderGeometry args={[0.06, 0.07, 0.12, 12]} />
        <meshStandardMaterial color="#CBD5E1" />
      </mesh>
      <mesh position={[0, torsoY, 0]}>
        <boxGeometry args={[0.38, 0.52, 0.22]} />
        <meshStandardMaterial color={color} roughness={0.45} />
      </mesh>
      {/* Articulated Arms */}
      <mesh position={[-0.26, torsoY + 0.04, 0]} rotation={[leftArmRot, 0, 0.12]}>
        <capsuleGeometry args={[0.06, 0.42, 6, 12]} />
        <meshStandardMaterial color={color} roughness={0.5} />
      </mesh>
      <mesh position={[0.26, torsoY + 0.04, 0]} rotation={[rightArmRot, 0, -0.12]}>
        <capsuleGeometry args={[0.06, 0.42, 6, 12]} />
        <meshStandardMaterial color={color} roughness={0.5} />
      </mesh>
      {/* Articulated Legs */}
      <mesh position={[-0.11, isSeated ? 0.35 : 0.42, isSeated ? 0.18 : 0]} rotation={[isSeated ? -1.1 : pose === 'walking' ? -0.32 : 0, 0, 0]}>
        <capsuleGeometry args={[0.075, 0.58, 6, 12]} />
        <meshStandardMaterial color="#334155" roughness={0.6} />
      </mesh>
      <mesh position={[0.11, isSeated ? 0.35 : 0.42, isSeated ? 0.18 : 0]} rotation={[isSeated ? -1.1 : pose === 'walking' ? 0.32 : 0, 0, 0]}>
        <capsuleGeometry args={[0.075, 0.58, 6, 12]} />
        <meshStandardMaterial color="#334155" roughness={0.6} />
      </mesh>
    </group>
  );
};

const OrbitControlsBridge: React.FC<{
  onInteractStart?: () => void;
  resetSignal?: number;
  zoomDeltaSignal?: { seq: number; factor: number };
}> = ({ onInteractStart, resetSignal = 0, zoomDeltaSignal }) => {
  const { camera, gl } = useThree();
  const controlsRef = useRef<OrbitControls | null>(null);
  const onInteractRef = useRef(onInteractStart);
  onInteractRef.current = onInteractStart;

  useEffect(() => {
    const controls = new OrbitControls(camera, gl.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enableZoom = true;
    controls.zoomSpeed = 1.05;
    controls.target.set(0, 1.05, 0);
    controls.minDistance = 1.4;
    controls.maxDistance = 16;
    controls.maxPolarAngle = Math.PI * 0.49;
    const handleStart = () => onInteractRef.current?.();
    controls.addEventListener('start', handleStart);
    controls.update();
    controlsRef.current = controls;
    return () => {
      controls.removeEventListener('start', handleStart);
      controls.dispose();
      controlsRef.current = null;
    };
  }, [camera, gl]);

  useEffect(() => {
    if (resetSignal <= 0 || !controlsRef.current) return;
    controlsRef.current.target.set(0, 1.05, 0);
    controlsRef.current.update();
  }, [resetSignal]);

  useEffect(() => {
    if (!zoomDeltaSignal || zoomDeltaSignal.seq <= 0 || !controlsRef.current) return;
    const ctrl = controlsRef.current;
    const offset = camera.position.clone().sub(ctrl.target);
    const nextLen = Math.max(ctrl.minDistance, Math.min(ctrl.maxDistance, offset.length() * zoomDeltaSignal.factor));
    offset.setLength(nextLen);
    camera.position.copy(ctrl.target).add(offset);
    ctrl.update();
  }, [camera, zoomDeltaSignal]);

  useFrame(() => {
    controlsRef.current?.update();
  });

  return null;
};

const ThreeViewportResizeBridge: React.FC<{ containerRef: React.RefObject<HTMLDivElement | null> }> = ({ containerRef }) => {
  const { gl, camera, setSize } = useThree();

  useEffect(() => {
    const sync = () => {
      const el = containerRef.current;
      if (!el) return;
      const w = Math.max(120, Math.floor(el.clientWidth));
      const h = Math.max(100, Math.floor(el.clientHeight));
      setSize(w, h);
      gl.setSize(w, h, false);
      if ('aspect' in camera) {
        (camera as { aspect: number; updateProjectionMatrix: () => void }).aspect = w / h;
        (camera as { aspect: number; updateProjectionMatrix: () => void }).updateProjectionMatrix();
      }
    };
    const rafSync = () => requestAnimationFrame(sync);
    rafSync();
    const el = containerRef.current;
    const ro = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(rafSync) : null;
    if (ro && el) ro.observe(el);
    window.addEventListener('resize', rafSync);
    document.addEventListener('fullscreenchange', rafSync);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', rafSync);
      document.removeEventListener('fullscreenchange', rafSync);
    };
  }, [containerRef, gl, camera, setSize]);

  return null;
};

const CameraRig: React.FC<{
  position: [number, number, number];
  fov: number;
  targetX?: number;
  movement?: string;
  speed?: number;
  playing?: boolean;
  resetSignal?: number;
}> = ({ position, fov, targetX = 0, movement = 'static', speed = 1, playing = false, resetSignal = 0 }) => {
  const { camera } = useThree();
  const phaseRef = useRef(0);
  const [px, py, pz] = position;

  // Destructure primitive coords so unrelated re-renders NEVER snap back the user's wheel-zoomed/orbited camera!
  useEffect(() => {
    phaseRef.current = 0;
    camera.position.set(px, py, pz);
    if ('fov' in camera) {
      (camera as { fov: number; updateProjectionMatrix: () => void }).fov = fov;
      (camera as { fov: number; updateProjectionMatrix: () => void }).updateProjectionMatrix();
    }
    camera.lookAt(targetX, 1.05, 0);
  }, [camera, px, py, pz, fov, targetX, resetSignal]);

  useFrame((_, delta) => {
    if (!playing || movement === 'static') return;
    phaseRef.current = (phaseRef.current + Math.min(delta, 0.05) * Math.max(0.3, speed) * 0.65) % (Math.PI * 2);
    const wave = Math.sin(phaseRef.current); // -1..1 smooth preview cycle
    const ramp = (Math.sin(phaseRef.current - Math.PI / 2) + 1) * 0.5; // 0..1 smooth push/pull
    let x = px;
    let y = py;
    let z = pz;
    let lookX = targetX;
    let lookY = 1.05;

    if (movement === 'push_in') {
      const s = 1 - ramp * 0.36;
      x *= s;
      z *= s;
    } else if (movement === 'pull_out') {
      const s = 1 + ramp * 0.38;
      x *= s;
      z *= s;
    } else if (movement === 'orbit' || movement === 'acw') {
      const radius = Math.hypot(px, pz);
      const baseAngle = Math.atan2(px, pz);
      const dir = movement === 'acw' ? -1 : 1;
      const angle = baseAngle + dir * phaseRef.current;
      x = Math.sin(angle) * radius;
      z = Math.cos(angle) * radius;
    } else if (movement === 'pan_left') {
      lookX = targetX - ramp * 1.4;
    } else if (movement === 'pan_right') {
      lookX = targetX + ramp * 1.4;
    } else if (movement === 'pan_up') {
      lookY = 1.05 + ramp * 0.9;
    } else if (movement === 'pan_down') {
      lookY = 1.05 - ramp * 0.65;
    } else if (movement === 'truck_left' || movement === 'tracking') {
      x = px + wave * 1.35;
      lookX = targetX + wave * (movement === 'tracking' ? 0.5 : 1.1);
    } else if (movement === 'pedestal_up') {
      y = py + ramp * 1.2;
    }

    camera.position.set(x, y, z);
    camera.lookAt(lookX, lookY, 0);
  });

  return null;
};

/**
 * Collapsible Professional Previs, Mask/Crop & 3D Director Camera Tools integrating locked OSS:
 * - react-konva: Brush Mask / Rectangle Select / Non-Destructive Crop / Motion Track with PNG mask export (A05-04/05/18, A06-12, A28-04)
 * - @react-three/fiber + three: Full 16-control 3D Camera Previs synced to WanCameraEmbedding (A08-01..16)
 * - maplibre-gl: Offline Worldview & Location Route Map
 */
export const StudioPrevisTools: React.FC<{
  activeTool: '2d' | '3d' | 'map';
  sourceImageUrl?: string;
  fillHeight?: boolean;
  aspectRatio?: number;
  onAnchorChange?: (anchor: { x: number; y: number }) => void;
  onCameraPresetChange?: (preset: string, config?: Camera3DConfig) => void;
  onExportMaskPng?: (dataUrl: string, bbox: CropBoxPayload) => void;
  onCropBoxChange?: (box: CropBoxPayload) => void;
  onMotionTrackChange?: (points: Array<{ x: number; y: number }>) => void;
}> = ({
  activeTool,
  sourceImageUrl,
  fillHeight = false,
  aspectRatio = 16 / 9,
  onAnchorChange,
  onCameraPresetChange,
  onExportMaskPng,
  onCropBoxChange,
  onMotionTrackChange,
}) => {
  const [drawMode, setDrawMode] = useState<'brush' | 'eraser' | 'rect' | 'crop' | 'track'>('brush');
  const [brushSize, setBrushSize] = useState(24);
  const [strokes, setStrokes] = useState<Array<{ points: number[]; size: number; erase?: boolean }>>([]);
  const [rectBox, setRectBox] = useState<{ x: number; y: number; w: number; h: number }>({ x: 120, y: 50, w: 220, h: 120 });
  const [trackPts, setTrackPts] = useState<Array<{ x: number; y: number }>>([]);
  const [bgImage, setBgImage] = useState<HTMLImageElement | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 640, h: 360 });
  const [zoom2d, setZoom2d] = useState<number>(1);
  const [pan2d, setPan2d] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [camPreset, setCamPreset] = useState<string>('medium');
  const [movement, setMovement] = useState<string>('push_in');
  const [lensMm, setLensMm] = useState<number>(35);
  const [dof, setDof] = useState<'shallow' | 'medium' | 'deep'>('medium');
  const [camSpeed, setCamSpeed] = useState<number>(1.0);
  const [motionPreviewOn, setMotionPreviewOn] = useState<boolean>(false);
  const [reset3dTick, setReset3dTick] = useState<number>(0);
  const [zoom3dSignal, setZoom3dSignal] = useState<{ seq: number; factor: number }>({ seq: 0, factor: 1 });
  const [actorPose, setActorPose] = useState<'standing' | 'walking' | 'confrontation' | 'seated'>('confrontation');
  const [lightPreset, setLightPreset] = useState<string>('studio_3point');
  const [actorYaw, setActorYaw] = useState<number>(0.25);
  const [mapCoord, setMapCoord] = useState({ lng: 121.49, lat: 31.24 });
  const [mapLabel, setMapLabel] = useState('上海外滩');
  const [mapZoomVal, setMapZoomVal] = useState<number>(2.0);
  const isDrawingRef = useRef(false);
  const isPanning2dRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
  });
  const rectStartRef = useRef<{ x: number; y: number } | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const threeContainerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const maskLayerRef = useRef<Konva.Layer | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<maplibregl.Map | null>(null);
  const mapMarkerRef = useRef<maplibregl.Marker | null>(null);

  useEffect(() => {
    if (activeTool !== '2d' || !stageContainerRef.current) return;
    const el = stageContainerRef.current;
    const updateSize = () => {
      const cw = Math.max(240, Math.floor(el.clientWidth || 640));
      const ch = fillHeight
        ? Math.max(140, Math.floor(el.clientHeight || Math.round(cw / Math.max(0.5, aspectRatio))))
        : Math.max(200, Math.min(280, Math.round(cw / Math.max(0.5, aspectRatio))));
      setStageSize((prev) => (prev.w === cw && prev.h === ch ? prev : { w: cw, h: ch }));
    };
    const rafUpdate = () => requestAnimationFrame(updateSize);
    updateSize();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(rafUpdate) : null;
    if (ro) ro.observe(el);
    window.addEventListener('resize', rafUpdate);
    document.addEventListener('fullscreenchange', rafUpdate);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', rafUpdate);
      document.removeEventListener('fullscreenchange', rafUpdate);
    };
  }, [activeTool, fillHeight, aspectRatio]);

  useEffect(() => {
    if (!sourceImageUrl) {
      setBgImage(null);
      return;
    }
    let cancelled = false;
    const loadUrl = (url: string, fallbackUrl?: string) => {
      const img = new window.Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (!cancelled) setBgImage(img);
      };
      img.onerror = () => {
        if (cancelled) return;
        if (fallbackUrl) {
          loadUrl(fallbackUrl);
        } else {
          setBgImage(null);
        }
      };
      img.src = url;
    };
    const isContentEndpoint = /\/api\/v1\/assets\/[^/?#]+\/content(\?.*)?$/i.test(sourceImageUrl);
    if (isContentEndpoint) {
      const thumbUrl = sourceImageUrl.replace(/\/content(\?.*)?$/i, '/thumbnail');
      loadUrl(thumbUrl, sourceImageUrl);
    } else {
      loadUrl(sourceImageUrl);
    }
    return () => {
      cancelled = true;
    };
  }, [sourceImageUrl]);

  // Initialize MapLibre ONCE when entering 'map' mode — NEVER destroy & recreate on click!
  useEffect(() => {
    if (activeTool !== 'map' || !mapContainerRef.current) return;
    const containerEl = mapContainerRef.current;
    const map = new maplibregl.Map({
      container: containerEl,
      style: {
        version: 8,
        sources: {
          graticuleMajor: { type: 'geojson', data: OFFLINE_GRATICULE_MAJOR_GEOJSON },
          graticuleMinor: { type: 'geojson', data: OFFLINE_GRATICULE_MINOR_GEOJSON },
          landmass: { type: 'geojson', data: OFFLINE_WORLD_GEOJSON },
          landmarks: { type: 'geojson', data: OFFLINE_LANDMARKS_GEOJSON },
        },
        layers: [
          { id: 'ocean', type: 'background', paint: { 'background-color': '#0E1520' } },
          { id: 'grid-minor', type: 'line', source: 'graticuleMinor', paint: { 'line-color': '#182436', 'line-width': 0.8, 'line-opacity': 0.7 } },
          { id: 'grid-major', type: 'line', source: 'graticuleMajor', paint: { 'line-color': '#253952', 'line-width': 1.1, 'line-dasharray': [3, 3] } },
          { id: 'land-fill', type: 'fill', source: 'landmass', paint: { 'fill-color': '#1E3144', 'fill-opacity': 0.94 } },
          { id: 'land-outline', type: 'line', source: 'landmass', paint: { 'line-color': '#38BDF8', 'line-width': 1.25, 'line-opacity': 0.65 } },
          { id: 'landmark-halo', type: 'circle', source: 'landmarks', paint: { 'circle-radius': 6, 'circle-color': '#14B8A6', 'circle-opacity': 0.25 } },
          { id: 'landmark-dot', type: 'circle', source: 'landmarks', paint: { 'circle-radius': 3, 'circle-color': '#2DD4BF', 'circle-stroke-width': 1, 'circle-stroke-color': '#0E1520' } },
        ],
      },
      center: [mapCoord.lng, mapCoord.lat],
      zoom: 2.0,
      minZoom: 0.9,
      maxZoom: 6.5,
      renderWorldCopies: true,
      attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    map.on('zoom', () => {
      setMapZoomVal(Number(map.getZoom().toFixed(1)));
    });
    const marker = new maplibregl.Marker({ color: '#14B8A6', draggable: true })
      .setLngLat([mapCoord.lng, mapCoord.lat])
      .addTo(map);
    marker.on('dragend', () => {
      const ll = marker.getLngLat();
      setMapCoord({ lng: Number(ll.lng.toFixed(2)), lat: Number(ll.lat.toFixed(2)) });
      setMapLabel('自定义外景坐标');
    });
    map.on('click', (ev) => {
      const next = { lng: Number(ev.lngLat.lng.toFixed(2)), lat: Number(ev.lngLat.lat.toFixed(2)) };
      marker.setLngLat([next.lng, next.lat]);
      setMapCoord(next);
      setMapLabel('自定义外景坐标');
    });
    mapInstanceRef.current = map;
    mapMarkerRef.current = marker;

    const triggerResize = () => {
      requestAnimationFrame(() => {
        try {
          map.resize();
        } catch {
          // ignore if map disposed
        }
      });
    };
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(triggerResize) : null;
    if (ro) ro.observe(containerEl);
    window.addEventListener('resize', triggerResize);
    document.addEventListener('fullscreenchange', triggerResize);
    map.once('load', triggerResize);

    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', triggerResize);
      document.removeEventListener('fullscreenchange', triggerResize);
      marker.remove();
      map.remove();
      mapInstanceRef.current = null;
      mapMarkerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTool]);

  const emitCamera = (
    nextPreset: string,
    nextMove: string,
    nextLens: number,
    nextDof: 'shallow' | 'medium' | 'deep',
    nextSpeed: number,
    extra?: { actor_pose?: 'standing' | 'walking' | 'confrontation' | 'seated'; lighting?: string; actor_yaw?: number },
  ) => {
    const mvObj = MOVEMENT_PRESETS.find((m) => m.id === nextMove);
    onCameraPresetChange?.(nextPreset, {
      shot_size: nextPreset,
      movement: nextMove,
      lens_mm: nextLens,
      dof: nextDof,
      speed: nextSpeed,
      structural_engine: mvObj?.structural ? 'wan_camera_embedding' : 'prompt_guided',
      actor_pose: extra?.actor_pose ?? actorPose,
      lighting: extra?.lighting ?? lightPreset,
      actor_yaw: extra?.actor_yaw ?? actorYaw,
    });
  };

  // Compute centered aspect-locked artboard inside Stage so 2D canvas scales crisply at any size & fullscreen
  const effectiveAr =
    bgImage && bgImage.naturalWidth > 0 && bgImage.naturalHeight > 0
      ? bgImage.naturalWidth / bgImage.naturalHeight
      : Math.max(0.4, aspectRatio || 16 / 9);
  const pad2d = 8;
  const avail2dW = Math.max(160, stageSize.w - pad2d * 2);
  const avail2dH = Math.max(100, stageSize.h - pad2d * 2);
  const fit2dW = Math.min(avail2dW, avail2dH * effectiveAr);
  const fit2dH = fit2dW / effectiveAr;
  // Logical drawing space stays stable (960 x 960/ar) so strokes/boxes never shift when resizing or toggling fullscreen!
  const logicalW = 960;
  const logicalH = Math.round(logicalW / effectiveAr);
  const baseScale2d = fit2dW / logicalW;
  const renderScale2d = baseScale2d * zoom2d;
  const offsetX2d = (stageSize.w - logicalW * renderScale2d) / 2 + pan2d.x;
  const offsetY2d = (stageSize.h - logicalH * renderScale2d) / 2 + pan2d.y;

  const getLogicalPointer = (stage: Konva.Stage | null): { x: number; y: number } | null => {
    const pos = stage?.getPointerPosition();
    if (!pos) return null;
    const lx = (pos.x - offsetX2d) / renderScale2d;
    const ly = (pos.y - offsetY2d) / renderScale2d;
    return {
      x: Math.max(0, Math.min(logicalW, lx)),
      y: Math.max(0, Math.min(logicalH, ly)),
    };
  };

  const buildCropPayload = (box: { x: number; y: number; w: number; h: number }): CropBoxPayload => {
    const safeW = Math.max(1, logicalW);
    const safeH = Math.max(1, logicalH);
    const cx = Math.max(0, Math.min(safeW - 1, Math.round(box.x)));
    const cy = Math.max(0, Math.min(safeH - 1, Math.round(box.y)));
    const cw = Math.max(1, Math.min(safeW - cx, Math.round(box.w)));
    const ch = Math.max(1, Math.min(safeH - cy, Math.round(box.h)));
    return {
      x: cx,
      y: cy,
      w: cw,
      h: ch,
      canvas_w: logicalW,
      canvas_h: logicalH,
      nx: Number((cx / safeW).toFixed(6)),
      ny: Number((cy / safeH).toFixed(6)),
      nw: Number((cw / safeW).toFixed(6)),
      nh: Number((ch / safeH).toFixed(6)),
    };
  };

  const handleExportMask = () => {
    const canvas = document.createElement('canvas');
    canvas.width = logicalW;
    canvas.height = logicalH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (maskLayerRef.current && strokes.length > 0) {
      // Export directly from the logical artboard crop region so zoom/viewport resize never distorts mask alignment
      const layerCanvas = maskLayerRef.current.toCanvas({
        x: offsetX2d,
        y: offsetY2d,
        width: logicalW * renderScale2d,
        height: logicalH * renderScale2d,
        pixelRatio: 1 / Math.max(0.1, renderScale2d),
      });
      const tmp = document.createElement('canvas');
      tmp.width = canvas.width;
      tmp.height = canvas.height;
      const tctx = tmp.getContext('2d');
      if (tctx) {
        tctx.drawImage(layerCanvas, 0, 0, canvas.width, canvas.height);
        const imgData = tctx.getImageData(0, 0, canvas.width, canvas.height);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const on = d[i + 3] > 20 ? 255 : 0;
          d[i] = on;
          d[i + 1] = on;
          d[i + 2] = on;
          d[i + 3] = 255;
        }
        ctx.putImageData(imgData, 0, 0);
      }
    } else {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(rectBox.x, rectBox.y, rectBox.w, rectBox.h);
    }
    onExportMaskPng?.(canvas.toDataURL('image/png'), buildCropPayload(rectBox));
  };

  if (activeTool === '2d') {
    return (
      <div
        data-testid="konva-mask-studio"
        className={
          fillHeight
            ? 'flex h-full min-h-0 w-full flex-col gap-2 bg-[#141518] p-2.5 text-white'
            : 'space-y-2.5 rounded-xl border border-white/12 bg-[#141518] p-3 text-white'
        }
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-[11.5px] text-white/75">
          <div className="flex items-center gap-1 rounded-full bg-white/10 p-0.5">
            {(
              [
                ['brush', '画笔遮罩'],
                ['eraser', '橡皮擦'],
                ['rect', '矩形选区'],
                ['crop', '非破坏裁剪'],
                ['track', '动作轨迹'],
              ] as const
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                data-testid={`konva-mode-${m}`}
                onClick={() => setDrawMode(m)}
                className={`rounded-full px-2.5 py-0.5 text-[11px] transition-colors ${
                  drawMode === m ? 'bg-white font-semibold text-[#111318]' : 'text-white/75 hover:text-white'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {(drawMode === 'brush' || drawMode === 'eraser') && (
              <label className="flex items-center gap-1 text-[11px] text-white/80">
                <span>{drawMode === 'eraser' ? '擦除' : '笔刷'}</span>
                <input
                  type="range"
                  min={8}
                  max={64}
                  value={brushSize}
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                  className="w-16 accent-[#2DD4BF]"
                />
              </label>
            )}
            <div className="flex items-center gap-1 rounded-full border border-white/15 bg-white/8 px-1.5 py-0.5 text-[10.5px] text-white/85">
              <button
                type="button"
                onClick={() => {
                  setZoom2d((z) => {
                    const next = Math.max(0.5, Number((z - 0.25).toFixed(2)));
                    if (next <= 1) setPan2d({ x: 0, y: 0 });
                    return next;
                  });
                }}
                className="px-1 text-white/75 hover:text-white"
                title="缩小画布"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => {
                  setZoom2d(1);
                  setPan2d({ x: 0, y: 0 });
                }}
                className="timecode px-1 text-white hover:text-[#2DD4BF]"
                title="复位至适应窗口"
              >
                {zoom2d === 1 ? '适应' : `${Math.round(zoom2d * 100)}%`}
              </button>
              <button
                type="button"
                onClick={() => setZoom2d((z) => Math.min(3.5, Number((z + 0.25).toFixed(2))))}
                className="px-1 text-white/75 hover:text-white"
                title="放大画布"
              >
                +
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setStrokes((prev) => prev.slice(0, -1));
                setTrackPts((prev) => prev.slice(0, -1));
              }}
              className="rounded border border-white/20 bg-white/6 px-2 py-0.5 text-[11px] text-white/85 hover:border-white/45 hover:text-white"
            >
              撤销
            </button>
            <button
              type="button"
              onClick={() => {
                setStrokes([]);
                setTrackPts([]);
              }}
              className="rounded border border-white/20 bg-white/6 px-2 py-0.5 text-[11px] text-white/85 hover:border-white/45 hover:text-white"
            >
              清空
            </button>
            {onExportMaskPng && (drawMode === 'brush' || drawMode === 'eraser' || drawMode === 'rect') && (
              <button
                type="button"
                data-testid="konva-export-mask-btn"
                onClick={handleExportMask}
                className="rounded-full bg-white px-3 py-0.5 text-[11px] font-semibold text-[#111318] transition hover:bg-white/90"
              >
                生成遮罩资产
              </button>
            )}
            {onCropBoxChange && drawMode === 'crop' && (
              <button
                type="button"
                data-testid="konva-apply-crop-btn"
                onClick={() => onCropBoxChange(buildCropPayload(rectBox))}
                className="rounded-full bg-white px-3 py-0.5 text-[11px] font-semibold text-[#111318] transition hover:bg-white/90"
              >
                确认裁剪区域
              </button>
            )}
          </div>
        </div>

        <div
          ref={stageContainerRef}
          className={
            fillHeight
              ? 'relative min-h-[120px] w-full flex-1 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#0F1116]'
              : 'relative w-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#0F1116]'
          }
        >
        <Stage
          ref={stageRef}
          width={stageSize.w}
          height={stageSize.h}
          className="block h-full w-full"
          onWheel={(e) => {
            e.evt.preventDefault();
            e.evt.stopPropagation();
            const delta = e.evt.deltaY > 0 ? -0.15 : 0.15;
            setZoom2d((z) => {
              const next = Math.max(0.5, Math.min(3.5, Number((z + delta).toFixed(2))));
              if (next <= 1) setPan2d({ x: 0, y: 0 });
              return next;
            });
          }}
          onMouseDown={(e) => {
            // Alt+Drag or Middle-Button pans cleanly when zoomed in
            if (e.evt.button === 1 || e.evt.altKey) {
              e.evt.preventDefault();
              isPanning2dRef.current = {
                active: true,
                startX: e.evt.clientX,
                startY: e.evt.clientY,
                origX: pan2d.x,
                origY: pan2d.y,
              };
              return;
            }
            const pos = getLogicalPointer(e.target.getStage());
            if (!pos) return;
            onAnchorChange?.({ x: Math.round(pos.x), y: Math.round(pos.y) });
            if (drawMode === 'brush' || drawMode === 'eraser') {
              isDrawingRef.current = true;
              setStrokes((prev) => [...prev, { points: [pos.x, pos.y], size: brushSize, erase: drawMode === 'eraser' }]);
            } else if (drawMode === 'rect' || drawMode === 'crop') {
              isDrawingRef.current = true;
              rectStartRef.current = pos;
              setRectBox({ x: Math.round(pos.x), y: Math.round(pos.y), w: 16, h: 16 });
            } else if (drawMode === 'track') {
              const next = [...trackPts, { x: Math.round(pos.x), y: Math.round(pos.y) }];
              setTrackPts(next);
              onMotionTrackChange?.(next);
            }
          }}
          onMouseMove={(e) => {
            if (isPanning2dRef.current.active) {
              const dx = e.evt.clientX - isPanning2dRef.current.startX;
              const dy = e.evt.clientY - isPanning2dRef.current.startY;
              setPan2d({ x: isPanning2dRef.current.origX + dx, y: isPanning2dRef.current.origY + dy });
              return;
            }
            if (!isDrawingRef.current) return;
            const pos = getLogicalPointer(e.target.getStage());
            if (!pos) return;
            if (drawMode === 'brush' || drawMode === 'eraser') {
              setStrokes((prev) => {
                if (prev.length === 0) return prev;
                const last = prev[prev.length - 1];
                return [...prev.slice(0, -1), { ...last, points: [...last.points, pos.x, pos.y] }];
              });
            } else if ((drawMode === 'rect' || drawMode === 'crop') && rectStartRef.current) {
              const sx = rectStartRef.current.x;
              const sy = rectStartRef.current.y;
              const rx = Math.max(0, Math.min(logicalW - 16, Math.round(Math.min(sx, pos.x))));
              const ry = Math.max(0, Math.min(logicalH - 16, Math.round(Math.min(sy, pos.y))));
              setRectBox({
                x: rx,
                y: ry,
                w: Math.max(16, Math.min(logicalW - rx, Math.round(Math.abs(pos.x - sx)))),
                h: Math.max(16, Math.min(logicalH - ry, Math.round(Math.abs(pos.y - sy)))),
              });
            }
          }}
          onMouseUp={() => {
            isDrawingRef.current = false;
            isPanning2dRef.current.active = false;
            rectStartRef.current = null;
          }}
        >
          <Layer x={offsetX2d} y={offsetY2d} scaleX={renderScale2d} scaleY={renderScale2d}>
            <Rect x={0} y={0} width={logicalW} height={logicalH} fill="#181B22" stroke="#2D3442" strokeWidth={1.5 / Math.max(0.2, renderScale2d)} />
            {bgImage && <KonvaImage image={bgImage} x={0} y={0} width={logicalW} height={logicalH} opacity={0.92} />}
            <Line points={[logicalW / 3, 0, logicalW / 3, logicalH]} stroke="#4B5565" strokeWidth={1 / Math.max(0.2, renderScale2d)} dash={[6, 6]} />
            <Line points={[(logicalW * 2) / 3, 0, (logicalW * 2) / 3, logicalH]} stroke="#4B5565" strokeWidth={1 / Math.max(0.2, renderScale2d)} dash={[6, 6]} />
            <Line points={[0, logicalH / 3, logicalW, logicalH / 3]} stroke="#4B5565" strokeWidth={1 / Math.max(0.2, renderScale2d)} dash={[6, 6]} />
            <Line points={[0, (logicalH * 2) / 3, logicalW, (logicalH * 2) / 3]} stroke="#4B5565" strokeWidth={1 / Math.max(0.2, renderScale2d)} dash={[6, 6]} />
          </Layer>
          <Layer ref={maskLayerRef} x={offsetX2d} y={offsetY2d} scaleX={renderScale2d} scaleY={renderScale2d}>
            {strokes.map((st, idx) => (
              <Line
                key={idx}
                points={st.points}
                stroke={st.erase ? '#000000' : 'rgba(130,149,232,0.78)'}
                strokeWidth={st.size}
                tension={0.4}
                lineCap="round"
                lineJoin="round"
                globalCompositeOperation={st.erase ? 'destination-out' : 'source-over'}
              />
            ))}
            {(drawMode === 'rect' || drawMode === 'crop') && (
              <>
                <Rect
                  x={rectBox.x}
                  y={rectBox.y}
                  width={rectBox.w}
                  height={rectBox.h}
                  stroke={drawMode === 'crop' ? '#16805B' : '#0E746D'}
                  strokeWidth={2 / Math.max(0.2, renderScale2d)}
                  dash={drawMode === 'crop' ? [8, 5] : undefined}
                  fill={drawMode === 'crop' ? 'rgba(52,211,153,0.12)' : 'rgba(130,149,232,0.18)'}
                />
                <KonvaText
                  x={rectBox.x + 6}
                  y={Math.max(6, rectBox.y - 20 / Math.max(0.4, renderScale2d))}
                  text={drawMode === 'crop' ? `裁剪 ${rectBox.w}×${rectBox.h}` : `编辑选区 ${rectBox.w}×${rectBox.h}`}
                  fontSize={Math.max(12, Math.round(13 / Math.max(0.5, renderScale2d)))}
                  fill="#F2F4F8"
                />
              </>
            )}
            {trackPts.length >= 2 && (
              <Line
                points={trackPts.flatMap((p) => [p.x, p.y])}
                stroke="#34D399"
                strokeWidth={4}
                lineCap="round"
                lineJoin="round"
              />
            )}
            {trackPts.map((pt, idx) => (
              <Circle key={idx} x={pt.x} y={pt.y} radius={6} fill="#34D399" stroke="#17181B" strokeWidth={2} />
            ))}
          </Layer>
        </Stage>
        </div>
      </div>
    );
  }

  if (activeTool === '3d') {
    const active = CAMERA_PRESETS[camPreset] ?? CAMERA_PRESETS.medium;
    const mvObj = MOVEMENT_PRESETS.find((m) => m.id === movement);
    const lighting = LIGHTING_PRESETS[lightPreset] ?? LIGHTING_PRESETS.studio_3point;
    const fov = lensMm <= 24 ? 65 : lensMm <= 35 ? 48 : lensMm <= 50 ? 36 : 24;
    return (
      <div
        data-testid="three-camera-previs"
        className={
          fillHeight
            ? 'flex h-full min-h-0 w-full flex-col gap-1.5 bg-[#141518] p-2.5 text-white'
            : 'space-y-2.5 rounded-xl border border-white/12 bg-[#141518] p-3 text-white'
        }
      >
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-[11.5px] text-white/75">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-white/90">3D 影视导演走位预演 · {active.label} · {lensMm}mm</span>
            <span className="rounded-full bg-[#2DD4BF]/18 px-2 py-0.5 text-[10px] font-medium text-[#5EEAD4]">
              {mvObj?.structural ? '精确机位驱动' : '语义运镜引导'}
            </span>
            <button
              type="button"
              onClick={() => setMotionPreviewOn((v) => !v)}
              className={`rounded-full border px-2 py-0.5 text-[10.5px] transition-colors ${
                motionPreviewOn
                  ? 'border-[#2DD4BF]/60 bg-[#2DD4BF]/20 text-[#5EEAD4]'
                  : 'border-white/20 bg-white/8 text-white/85 hover:border-white/40 hover:text-white'
              }`}
            >
              {motionPreviewOn ? '动态预演中 · 暂停' : '▶ 动态预演运镜'}
            </button>
            <div className="flex items-center gap-0.5 rounded-full border border-white/18 bg-white/8 px-1.5 py-0.5 text-[10.5px]">
              <button
                type="button"
                onClick={() => {
                  setMotionPreviewOn(false);
                  setZoom3dSignal((s) => ({ seq: s.seq + 1, factor: 1.2 }));
                }}
                className="px-1 text-white/75 hover:text-white"
                title="拉远机位"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => {
                  setMotionPreviewOn(false);
                  setCamPreset('medium');
                  setLensMm(35);
                  setReset3dTick((t) => t + 1);
                  emitCamera('medium', movement, 35, dof, camSpeed);
                }}
                className="px-1 text-white hover:text-[#2DD4BF]"
                title="复位 3D 视角"
              >
                复位
              </button>
              <button
                type="button"
                onClick={() => {
                  setMotionPreviewOn(false);
                  setZoom3dSignal((s) => ({ seq: s.seq + 1, factor: 0.82 }));
                }}
                className="px-1 text-white/75 hover:text-white"
                title="拉近机位"
              >
                +
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {Object.entries(CAMERA_PRESETS).map(([id, p]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setCamPreset(id);
                  setLensMm(p.lens_mm);
                  emitCamera(id, movement, p.lens_mm, dof, camSpeed);
                }}
                className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
                  camPreset === id ? 'bg-white font-semibold text-[#111318]' : 'bg-white/10 text-white/75 hover:bg-white/18 hover:text-white'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[11px]">
          <select
            value={movement}
            aria-label="运镜方式"
            onChange={(e) => {
              setMovement(e.target.value);
              emitCamera(camPreset, e.target.value, lensMm, dof, camSpeed);
            }}
            className="rounded-lg border border-white/18 bg-[#1E2128] px-2.5 py-1 text-white"
          >
            {MOVEMENT_PRESETS.map((m) => (
              <option key={m.id} value={m.id}>
                运镜：{m.label} {m.structural ? '（精确）' : '（近似）'}
              </option>
            ))}
          </select>
          <select
            value={lensMm}
            aria-label="镜头焦距"
            onChange={(e) => {
              const v = Number(e.target.value);
              setLensMm(v);
              emitCamera(camPreset, movement, v, dof, camSpeed);
            }}
            className="rounded-lg border border-white/18 bg-[#1E2128] px-2.5 py-1 text-white"
          >
            {[24, 35, 50, 85].map((mm) => (
              <option key={mm} value={mm}>
                焦距 {mm}mm
              </option>
            ))}
          </select>
          <select
            value={dof}
            aria-label="景深控制"
            onChange={(e) => {
              const v = e.target.value as 'shallow' | 'medium' | 'deep';
              setDof(v);
              emitCamera(camPreset, movement, lensMm, v, camSpeed);
            }}
            className="rounded-lg border border-white/18 bg-[#1E2128] px-2.5 py-1 text-white"
          >
            <option value="shallow">浅景深虚化</option>
            <option value="medium">电影标准景深</option>
            <option value="deep">深景深全景清晰</option>
          </select>
          <select
            value={actorPose}
            aria-label="人物姿态调度"
            onChange={(e) => {
              const v = e.target.value as 'standing' | 'walking' | 'confrontation' | 'seated';
              setActorPose(v);
              emitCamera(camPreset, movement, lensMm, dof, camSpeed, { actor_pose: v });
            }}
            className="rounded-lg border border-white/18 bg-[#1E2128] px-2.5 py-1 text-white"
          >
            <option value="confrontation">双人对峙姿态</option>
            <option value="walking">行进走位姿态</option>
            <option value="standing">静态站立对话</option>
            <option value="seated">室内坐姿谈话</option>
          </select>
          <select
            value={lightPreset}
            aria-label="场景布光方案"
            onChange={(e) => {
              const v = e.target.value;
              setLightPreset(v);
              emitCamera(camPreset, movement, lensMm, dof, camSpeed, { lighting: v });
            }}
            className="rounded-lg border border-white/18 bg-[#1E2128] px-2.5 py-1 text-white"
          >
            {Object.entries(LIGHTING_PRESETS).map(([k, lp]) => (
              <option key={k} value={k}>
                布光：{lp.label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1.5 text-white/80">
            <span>朝向</span>
            <input
              type="range"
              min={-3.14}
              max={3.14}
              step={0.1}
              value={actorYaw}
              onChange={(e) => {
                const v = Number(e.target.value);
                setActorYaw(v);
                emitCamera(camPreset, movement, lensMm, dof, camSpeed, { actor_yaw: v });
              }}
              className="w-16 accent-[#2DD4BF]"
            />
          </label>
          <label className="flex items-center gap-1.5 text-white/80">
            <span>速度 {camSpeed.toFixed(1)}×</span>
            <input
              type="range"
              min={0.3}
              max={2.0}
              step={0.1}
              value={camSpeed}
              onChange={(e) => {
                const v = Number(e.target.value);
                setCamSpeed(v);
                emitCamera(camPreset, movement, lensMm, dof, v);
              }}
              className="w-16 accent-[#2DD4BF]"
            />
          </label>
        </div>

        <div
          ref={threeContainerRef}
          className={
            fillHeight
              ? 'relative min-h-[140px] w-full flex-1 overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#10131A]'
              : 'relative h-[280px] w-full overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#10131A]'
          }
        >
          {/* Rule-of-thirds viewfinder safe-frame HUD */}
          <div className="pointer-events-none absolute inset-0 z-10 grid grid-cols-3 grid-rows-3 opacity-25">
            <div className="border-r border-b border-white/40" />
            <div className="border-r border-b border-white/40" />
            <div className="border-b border-white/40" />
            <div className="border-r border-b border-white/40" />
            <div className="border-r border-b border-white/40" />
            <div className="border-b border-white/40" />
            <div className="border-r border-white/40" />
            <div className="border-r border-white/40" />
            <div />
          </div>
          <Canvas resize={{ scroll: false, debounce: { scroll: 50, resize: 0 } }} camera={{ position: active.pos, fov }}>
            <ThreeViewportResizeBridge containerRef={threeContainerRef} />
            <OrbitControlsBridge
              onInteractStart={() => setMotionPreviewOn(false)}
              resetSignal={reset3dTick}
              zoomDeltaSignal={zoom3dSignal}
            />
            <CameraRig
              position={active.pos}
              fov={fov}
              movement={movement}
              speed={camSpeed}
              playing={motionPreviewOn}
              resetSignal={reset3dTick}
            />
            <ambientLight intensity={lighting.ambient} />
            <directionalLight position={lighting.keyPos} intensity={lighting.keyIntensity} color={lighting.keyColor} />
            <pointLight position={[-3.5, 3.2, -3]} intensity={0.85} color={lighting.rimColor} />
            <gridHelper args={[12, 12, '#2CA69B', '#272E2C']} />
            {/* Studio floor & architectural set props */}
            <mesh position={[0, -0.02, 0]} rotation={[-Math.PI / 2, 0, 0]}>
              <planeGeometry args={[12, 12]} />
              <meshStandardMaterial color="#161922" roughness={0.9} />
            </mesh>
            <mesh position={[0, 1.3, -3.4]}>
              <boxGeometry args={[6.4, 2.6, 0.16]} />
              <meshStandardMaterial color="#232836" roughness={0.8} />
            </mesh>
            <mesh position={[-1.9, 0.4, -1.6]}>
              <boxGeometry args={[1.1, 0.8, 0.65]} />
              <meshStandardMaterial color="#2F3647" roughness={0.65} />
            </mesh>
            {/* Lead & Foil articulated humanoid actor rigs */}
            <ActorMannequin position={[-0.65, 0, 0.15]} rotationY={actorYaw} color="#8295E8" pose={actorPose} />
            <ActorMannequin position={[0.95, 0, -0.45]} rotationY={actorYaw - Math.PI * 0.82} color="#34D399" pose={actorPose === 'confrontation' ? 'confrontation' : 'standing'} />
            {/* Camera blocking keyframe marker */}
            <mesh position={[active.pos[0] * 0.45, 0.12, active.pos[2] * 0.45]}>
              <coneGeometry args={[0.14, 0.3, 4]} />
              <meshStandardMaterial color="#F59E0B" wireframe />
            </mesh>
          </Canvas>
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="maplibre-location-scout"
      className={
        fillHeight
          ? 'flex h-full min-h-0 w-full flex-col gap-1.5 bg-[#141518] p-2.5 text-white'
          : 'space-y-2 rounded-xl border border-white/12 bg-[#141518] p-3 text-white'
      }
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 text-xs text-white/75">
        <span>离线世界观与外景动线地图（支持拖拽/滚轮缩放/点击落点 · {mapLabel}）</span>
        <div className="flex items-center gap-2">
          <span className="timecode text-[#5EEAD4]">
            LNG:{mapCoord.lng} LAT:{mapCoord.lat}
          </span>
          <div className="flex items-center gap-0.5 rounded-full border border-white/18 bg-white/8 px-1.5 py-0.5 text-[10.5px]">
            <button
              type="button"
              onClick={() => mapInstanceRef.current?.zoomOut({ duration: 250 })}
              className="px-1 text-white/75 hover:text-white"
              title="缩小地图"
            >
              −
            </button>
            <span className="timecode px-1 text-white">{mapZoomVal.toFixed(1)}×</span>
            <button
              type="button"
              onClick={() => mapInstanceRef.current?.zoomIn({ duration: 250 })}
              className="px-1 text-white/75 hover:text-white"
              title="放大地图"
            >
              +
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              mapInstanceRef.current?.flyTo({ center: [105, 28], zoom: 1.5, duration: 500 });
            }}
            className="rounded-full border border-white/18 bg-white/8 px-2 py-0.5 text-[10.5px] text-white/85 hover:border-white/40 hover:text-white"
          >
            复位全球
          </button>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-[11px]">
        {SCOUT_LOCATION_PRESETS.map((loc) => (
          <button
            key={loc.label}
            type="button"
            onClick={() => {
              setMapCoord({ lng: loc.lng, lat: loc.lat });
              setMapLabel(loc.label);
              mapMarkerRef.current?.setLngLat([loc.lng, loc.lat]);
              mapInstanceRef.current?.flyTo({ center: [loc.lng, loc.lat], zoom: loc.zoom, duration: 500 });
            }}
            className={`rounded-full border px-2.5 py-0.5 transition-colors ${
              mapLabel === loc.label
                ? 'border-white bg-white font-semibold text-[#111318]'
                : 'border-white/15 bg-white/8 text-white/75 hover:border-white/35 hover:text-white'
            }`}
          >
            {loc.label}
          </button>
        ))}
      </div>
      <div
        ref={mapContainerRef}
        className={
          fillHeight
            ? 'min-h-[140px] w-full flex-1 overflow-hidden rounded-lg border border-[var(--border-subtle)]'
            : 'h-[280px] w-full overflow-hidden rounded-lg border border-[var(--border-subtle)]'
        }
      />
    </div>
  );
};
