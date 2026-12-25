import React, { useEffect, useRef, useState } from 'react';
import { Stage, Layer, Rect, Circle, Line, Image as KonvaImage, Text as KonvaText } from 'react-konva';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type Konva from 'konva';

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

const OFFLINE_GRATICULE_GEOJSON = {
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

const SCOUT_LOCATION_PRESETS: Array<{ label: string; lng: number; lat: number; zoom: number }> = [
  { label: '上海外滩', lng: 121.49, lat: 31.24, zoom: 4 },
  { label: '东京涩谷', lng: 139.7, lat: 35.66, zoom: 4 },
  { label: '巴黎左岸', lng: 2.34, lat: 48.85, zoom: 4 },
  { label: '冰岛黑沙滩', lng: -19.05, lat: 63.4, zoom: 4 },
  { label: '洛杉矶', lng: -118.25, lat: 34.05, zoom: 4 },
];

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

const OrbitControlsBridge: React.FC<{ onInteractStart?: () => void }> = ({ onInteractStart }) => {
  const { camera, gl } = useThree();
  const controlsRef = useRef<OrbitControls | null>(null);

  useEffect(() => {
    const controls = new OrbitControls(camera, gl.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 1.05, 0);
    controls.minDistance = 1.4;
    controls.maxDistance = 14;
    controls.maxPolarAngle = Math.PI * 0.49;
    const handleStart = () => onInteractStart?.();
    controls.addEventListener('start', handleStart);
    controls.update();
    controlsRef.current = controls;
    return () => {
      controls.removeEventListener('start', handleStart);
      controls.dispose();
      controlsRef.current = null;
    };
  }, [camera, gl, onInteractStart]);

  useFrame(() => {
    controlsRef.current?.update();
  });

  return null;
};

const CameraRig: React.FC<{
  position: [number, number, number];
  fov: number;
  targetX?: number;
  movement?: string;
  speed?: number;
  playing?: boolean;
}> = ({ position, fov, targetX = 0, movement = 'static', speed = 1, playing = true }) => {
  const { camera } = useThree();
  const phaseRef = useRef(0);

  useEffect(() => {
    phaseRef.current = 0;
    camera.position.set(position[0], position[1], position[2]);
    if ('fov' in camera) {
      (camera as { fov: number; updateProjectionMatrix: () => void }).fov = fov;
      (camera as { fov: number; updateProjectionMatrix: () => void }).updateProjectionMatrix();
    }
    camera.lookAt(targetX, 1.05, 0);
  }, [camera, position, fov, targetX, movement]);

  useFrame((_, delta) => {
    if (!playing || movement === 'static') return;
    phaseRef.current = (phaseRef.current + Math.min(delta, 0.05) * Math.max(0.3, speed) * 0.65) % (Math.PI * 2);
    const wave = Math.sin(phaseRef.current); // -1..1 smooth preview cycle
    const ramp = (Math.sin(phaseRef.current - Math.PI / 2) + 1) * 0.5; // 0..1 smooth push/pull
    let [x, y, z] = position;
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
      const radius = Math.hypot(position[0], position[2]);
      const baseAngle = Math.atan2(position[0], position[2]);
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
      x = position[0] + wave * 1.35;
      lookX = targetX + wave * (movement === 'tracking' ? 0.5 : 1.1);
    } else if (movement === 'pedestal_up') {
      y = position[1] + ramp * 1.2;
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
  onAnchorChange?: (anchor: { x: number; y: number }) => void;
  onCameraPresetChange?: (preset: string, config?: Camera3DConfig) => void;
  onExportMaskPng?: (dataUrl: string, bbox: { x: number; y: number; w: number; h: number }) => void;
  onCropBoxChange?: (box: { x: number; y: number; w: number; h: number }) => void;
  onMotionTrackChange?: (points: Array<{ x: number; y: number }>) => void;
}> = ({
  activeTool,
  sourceImageUrl,
  onAnchorChange,
  onCameraPresetChange,
  onExportMaskPng,
  onCropBoxChange,
  onMotionTrackChange,
}) => {
  const [drawMode, setDrawMode] = useState<'brush' | 'eraser' | 'rect' | 'crop' | 'track'>('brush');
  const [brushSize, setBrushSize] = useState(24);
  const [strokes, setStrokes] = useState<Array<{ points: number[]; size: number; erase?: boolean }>>([]);
  const [rectBox, setRectBox] = useState<{ x: number; y: number; w: number; h: number }>({ x: 140, y: 60, w: 220, h: 120 });
  const [trackPts, setTrackPts] = useState<Array<{ x: number; y: number }>>([]);
  const [bgImage, setBgImage] = useState<HTMLImageElement | null>(null);
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 560, h: 280 });
  const [camPreset, setCamPreset] = useState<string>('medium');
  const [movement, setMovement] = useState<string>('push_in');
  const [lensMm, setLensMm] = useState<number>(35);
  const [dof, setDof] = useState<'shallow' | 'medium' | 'deep'>('medium');
  const [camSpeed, setCamSpeed] = useState<number>(1.0);
  const [motionPreviewOn, setMotionPreviewOn] = useState<boolean>(true);
  const [actorPose, setActorPose] = useState<'standing' | 'walking' | 'confrontation' | 'seated'>('confrontation');
  const [lightPreset, setLightPreset] = useState<string>('studio_3point');
  const [actorYaw, setActorYaw] = useState<number>(0.25);
  const [mapCoord, setMapCoord] = useState({ lng: 121.49, lat: 31.24 });
  const [mapLabel, setMapLabel] = useState('上海外滩');
  const isDrawingRef = useRef(false);
  const rectStartRef = useRef<{ x: number; y: number } | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const maskLayerRef = useRef<Konva.Layer | null>(null);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapInstanceRef = useRef<maplibregl.Map | null>(null);
  const mapMarkerRef = useRef<maplibregl.Marker | null>(null);

  useEffect(() => {
    if (activeTool !== '2d' || !stageContainerRef.current) return;
    const el = stageContainerRef.current;
    const updateSize = () => {
      const cw = Math.max(320, Math.min(760, Math.floor(el.clientWidth || 560)));
      const ch = Math.max(200, Math.min(360, Math.round(cw * 0.5)));
      setStageSize((prev) => (prev.w === cw && prev.h === ch ? prev : { w: cw, h: ch }));
    };
    updateSize();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeTool]);

  useEffect(() => {
    if (!sourceImageUrl) {
      setBgImage(null);
      return;
    }
    const img = new window.Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => setBgImage(img);
    img.src = sourceImageUrl;
  }, [sourceImageUrl]);

  // Initialize MapLibre ONCE when entering 'map' mode — NEVER destroy & recreate on click!
  useEffect(() => {
    if (activeTool !== 'map' || !mapContainerRef.current) return;
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: {
        version: 8,
        sources: {
          graticule: { type: 'geojson', data: OFFLINE_GRATICULE_GEOJSON },
          landmass: { type: 'geojson', data: OFFLINE_WORLD_GEOJSON },
        },
        layers: [
          { id: 'ocean', type: 'background', paint: { 'background-color': '#101722' } },
          { id: 'grid', type: 'line', source: 'graticule', paint: { 'line-color': '#1E2C3E', 'line-width': 1, 'line-dasharray': [3, 3] } },
          { id: 'land-fill', type: 'fill', source: 'landmass', paint: { 'fill-color': '#203142', 'fill-opacity': 0.92 } },
          { id: 'land-outline', type: 'line', source: 'landmass', paint: { 'line-color': '#38BDF8', 'line-width': 1.1, 'line-opacity': 0.55 } },
        ],
      },
      center: [mapCoord.lng, mapCoord.lat],
      zoom: 2.2,
      attributionControl: false,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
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
    return () => {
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

  const handleExportMask = () => {
    const canvas = document.createElement('canvas');
    canvas.width = stageSize.w;
    canvas.height = stageSize.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (maskLayerRef.current && strokes.length > 0) {
      // Render directly from Konva's own mask layer canvas so eraser/strokes match 1:1
      const layerCanvas = maskLayerRef.current.toCanvas({ pixelRatio: 1 });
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
    onExportMaskPng?.(canvas.toDataURL('image/png'), rectBox);
  };

  if (activeTool === '2d') {
    return (
      <div data-testid="konva-mask-studio" className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[#141518] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--muted)]">
          <div className="flex items-center gap-1 rounded-full bg-[var(--bg)] p-0.5">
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
                className={`rounded-full px-2.5 py-0.5 text-[11px] ${
                  drawMode === m ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            {(drawMode === 'brush' || drawMode === 'eraser') && (
              <label className="flex items-center gap-1 text-[11px]">
                <span>{drawMode === 'eraser' ? '擦除' : '笔刷'}</span>
                <input
                  type="range"
                  min={8}
                  max={56}
                  value={brushSize}
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                  className="w-16 accent-[var(--accent)]"
                />
              </label>
            )}
            <button
              type="button"
              onClick={() => {
                setStrokes((prev) => prev.slice(0, -1));
                setTrackPts((prev) => prev.slice(0, -1));
              }}
              className="rounded border border-[var(--border)] px-2 py-0.5 text-[11px] hover:border-[var(--accent)]"
            >
              撤销
            </button>
            <button
              type="button"
              onClick={() => {
                setStrokes([]);
                setTrackPts([]);
              }}
              className="rounded border border-[var(--border)] px-2 py-0.5 text-[11px] hover:border-[var(--accent)]"
            >
              清空
            </button>
            {onExportMaskPng && (drawMode === 'brush' || drawMode === 'eraser' || drawMode === 'rect') && (
              <button
                type="button"
                data-testid="konva-export-mask-btn"
                onClick={handleExportMask}
                className="btn-iris rounded-full px-3 py-0.5 text-[11px] font-medium"
              >
                生成遮罩资产
              </button>
            )}
            {onCropBoxChange && drawMode === 'crop' && (
              <button
                type="button"
                data-testid="konva-apply-crop-btn"
                onClick={() => onCropBoxChange(rectBox)}
                className="btn-iris rounded-full px-3 py-0.5 text-[11px] font-medium"
              >
                确认裁剪区域
              </button>
            )}
          </div>
        </div>

        <div ref={stageContainerRef} className="w-full">
        <Stage
          ref={stageRef}
          width={stageSize.w}
          height={stageSize.h}
          className="mx-auto overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#181B22]"
          onMouseDown={(e) => {
            const pos = e.target.getStage()?.getPointerPosition();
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
            if (!isDrawingRef.current) return;
            const pos = e.target.getStage()?.getPointerPosition();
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
              setRectBox({
                x: Math.round(Math.min(sx, pos.x)),
                y: Math.round(Math.min(sy, pos.y)),
                w: Math.max(16, Math.round(Math.abs(pos.x - sx))),
                h: Math.max(16, Math.round(Math.abs(pos.y - sy))),
              });
            }
          }}
          onMouseUp={() => {
            isDrawingRef.current = false;
            rectStartRef.current = null;
          }}
        >
          <Layer>
            <Rect x={0} y={0} width={stageSize.w} height={stageSize.h} fill="#181B22" />
            {bgImage && <KonvaImage image={bgImage} x={0} y={0} width={stageSize.w} height={stageSize.h} opacity={0.85} />}
            <Line points={[stageSize.w / 3, 0, stageSize.w / 3, stageSize.h]} stroke="#3B414B" strokeWidth={1} dash={[4, 4]} />
            <Line points={[(stageSize.w * 2) / 3, 0, (stageSize.w * 2) / 3, stageSize.h]} stroke="#3B414B" strokeWidth={1} dash={[4, 4]} />
            <Line points={[0, stageSize.h / 3, stageSize.w, stageSize.h / 3]} stroke="#3B414B" strokeWidth={1} dash={[4, 4]} />
            <Line points={[0, (stageSize.h * 2) / 3, stageSize.w, (stageSize.h * 2) / 3]} stroke="#3B414B" strokeWidth={1} dash={[4, 4]} />
          </Layer>
          <Layer ref={maskLayerRef}>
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
                  strokeWidth={2}
                  dash={drawMode === 'crop' ? [6, 4] : undefined}
                  fill={drawMode === 'crop' ? 'rgba(52,211,153,0.12)' : 'rgba(130,149,232,0.18)'}
                />
                <KonvaText
                  x={rectBox.x + 4}
                  y={Math.max(4, rectBox.y - 16)}
                  text={drawMode === 'crop' ? `裁剪 ${rectBox.w}×${rectBox.h}` : `编辑选区 ${rectBox.w}×${rectBox.h}`}
                  fontSize={11}
                  fill="#F2F4F8"
                />
              </>
            )}
            {trackPts.length >= 2 && (
              <Line
                points={trackPts.flatMap((p) => [p.x, p.y])}
                stroke="#34D399"
                strokeWidth={3}
                lineCap="round"
                lineJoin="round"
              />
            )}
            {trackPts.map((pt, idx) => (
              <Circle key={idx} x={pt.x} y={pt.y} radius={5} fill="#34D399" stroke="#17181B" strokeWidth={1.5} />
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
      <div data-testid="three-camera-previs" className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[#141518] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--muted)]">
          <div className="flex items-center gap-2">
            <span>3D 影视导演走位预演 · {active.label} · {lensMm}mm</span>
            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] text-[var(--accent)]">
              {mvObj?.structural ? '精确机位驱动' : '语义运镜引导'}
            </span>
            <button
              type="button"
              onClick={() => setMotionPreviewOn((v) => !v)}
              className={`rounded-full border px-2 py-0.5 text-[10.5px] transition-colors ${
                motionPreviewOn
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
              }`}
            >
              {motionPreviewOn ? '动态预演中 · 暂停' : '▶ 动态预演运镜'}
            </button>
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
                className={`rounded-md px-2 py-0.5 text-[11px] ${
                  camPreset === id ? 'bg-[var(--accent)] font-semibold text-[#17181B]' : 'bg-[var(--surface-raised)] text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          <select
            value={movement}
            aria-label="运镜方式"
            onChange={(e) => {
              setMovement(e.target.value);
              emitCamera(camPreset, e.target.value, lensMm, dof, camSpeed);
            }}
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--text)]"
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
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--text)]"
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
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--text)]"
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
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--text)]"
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
            className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--text)]"
          >
            {Object.entries(LIGHTING_PRESETS).map(([k, lp]) => (
              <option key={k} value={k}>
                布光：{lp.label}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-1.5 text-[var(--muted)]">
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
              className="w-16 accent-[var(--accent)]"
            />
          </label>
          <label className="flex items-center gap-1.5 text-[var(--muted)]">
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
              className="w-16 accent-[var(--accent)]"
            />
          </label>
        </div>

        <div className="relative h-[250px] w-full overflow-hidden rounded-lg border border-[var(--border-subtle)]">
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
          <Canvas camera={{ position: active.pos, fov }}>
            <OrbitControlsBridge onInteractStart={() => setMotionPreviewOn(false)} />
            <CameraRig position={active.pos} fov={fov} movement={movement} speed={camSpeed} playing={motionPreviewOn} />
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
    <div data-testid="maplibre-location-scout" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[#141518] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
        <span>离线世界观与外景动线地图（支持拖拽/缩放/点击落点 · {mapLabel}）</span>
        <span className="timecode text-[var(--accent)]">
          LNG:{mapCoord.lng} LAT:{mapCoord.lat}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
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
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
            }`}
          >
            {loc.label}
          </button>
        ))}
      </div>
      <div ref={mapContainerRef} className="h-[236px] w-full overflow-hidden rounded-lg border border-[var(--border-subtle)]" />
    </div>
  );
};
