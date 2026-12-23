import React, { useEffect, useRef, useState } from 'react';
import { Stage, Layer, Rect, Circle, Line, Text as KonvaText } from 'react-konva';
import { Canvas, useThree } from '@react-three/fiber';
import maplibregl from 'maplibre-gl';

const CAMERA_PRESETS: Record<string, { label: string; pos: [number, number, number] }> = {
  wide: { label: '广角全景', pos: [6, 3.6, 6.8] },
  medium: { label: '中景跟拍', pos: [3.8, 2.2, 4.4] },
  closeup: { label: '人物特写', pos: [1.8, 1.5, 2.2] },
  overhead: { label: '俯拍走位', pos: [0.2, 7.5, 2.4] },
};

const CameraRig: React.FC<{ position: [number, number, number] }> = ({ position }) => {
  const { camera } = useThree();
  useEffect(() => {
    camera.position.set(position[0], position[1], position[2]);
    camera.lookAt(0, 0.9, 0);
  }, [camera, position]);
  return null;
};

/**
 * Collapsible Professional Previs Tools integrating locked high-star OSS:
 * - react-konva (2D Storyboard & SAM3 Subject Mask Anchor Canvas)
 * - @react-three/fiber + three (Interactive 3D Director Camera Blocking Previs)
 * - maplibre-gl (Offline Worldview & Location Route Map with interactive markers)
 */
export const StudioPrevisTools: React.FC<{
  activeTool: '2d' | '3d' | 'map';
  onAnchorChange?: (anchor: { x: number; y: number }) => void;
  onCameraPresetChange?: (preset: string) => void;
}> = ({ activeTool, onAnchorChange, onCameraPresetChange }) => {
  const [maskPoint, setMaskPoint] = useState({ x: 240, y: 120 });
  const [camPreset, setCamPreset] = useState<string>('medium');
  const [mapCoord, setMapCoord] = useState({ lng: 121.47, lat: 31.23 });
  const mapContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (activeTool !== 'map' || !mapContainerRef.current) return;
    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: {
        version: 8,
        sources: {},
        layers: [
          {
            id: 'background',
            type: 'background',
            paint: { 'background-color': '#1B1F27' },
          },
        ],
      },
      center: [mapCoord.lng, mapCoord.lat],
      zoom: 3,
      attributionControl: false,
    });
    map.on('click', (ev) => {
      setMapCoord({ lng: Number(ev.lngLat.lng.toFixed(2)), lat: Number(ev.lngLat.lat.toFixed(2)) });
    });
    return () => {
      map.remove();
    };
  }, [activeTool]);

  if (activeTool === '2d') {
    return (
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[#151515] p-3">
        <div className="mb-2 flex items-center justify-between text-xs text-[var(--muted)]">
          <span>2D 构图与 SAM3 主体蒙版画布（点击画面锁定跟踪锚点）</span>
          <span className="timecode">X:{Math.round(maskPoint.x)} Y:{Math.round(maskPoint.y)}</span>
        </div>
        <Stage
          width={520}
          height={240}
          className="mx-auto overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#1B1E24]"
          onClick={(e) => {
            const pos = e.target.getStage()?.getPointerPosition();
            if (pos) {
              setMaskPoint(pos);
              onAnchorChange?.(pos);
            }
          }}
        >
          <Layer>
            <Rect x={0} y={0} width={520} height={240} fill="#181B22" />
            <Line points={[173, 0, 173, 240]} stroke="#3B414B" strokeWidth={1} dash={[4, 4]} />
            <Line points={[346, 0, 346, 240]} stroke="#3B414B" strokeWidth={1} dash={[4, 4]} />
            <Line points={[0, 80, 520, 80]} stroke="#3B414B" strokeWidth={1} dash={[4, 4]} />
            <Line points={[0, 160, 520, 160]} stroke="#3B414B" strokeWidth={1} dash={[4, 4]} />
            <Rect
              x={maskPoint.x - 56}
              y={maskPoint.y - 36}
              width={112}
              height={72}
              stroke="#8295E8"
              strokeWidth={2}
              cornerRadius={6}
              fill="rgba(130,149,232,0.14)"
            />
            <Circle x={maskPoint.x} y={maskPoint.y} radius={5} fill="#8295E8" />
            <KonvaText x={maskPoint.x - 48} y={maskPoint.y - 54} text="SAM3 主体跟踪框" fontSize={12} fill="#F2F4F8" />
          </Layer>
        </Stage>
      </div>
    );
  }

  if (activeTool === '3d') {
    const active = CAMERA_PRESETS[camPreset] ?? CAMERA_PRESETS.medium;
    return (
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[#151515] p-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--muted)]">
          <span>3D 导演机位与场景走位预演（当前：{active.label}）</span>
          <div className="flex gap-1">
            {Object.entries(CAMERA_PRESETS).map(([id, p]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setCamPreset(id);
                  onCameraPresetChange?.(id);
                }}
                className={`rounded-md px-2 py-0.5 text-[11px] ${camPreset === id ? 'bg-[var(--accent)] text-[#17181B] font-semibold' : 'bg-[var(--surface-2)] text-[var(--muted)] hover:text-[var(--text)]'}`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>
        <div className="h-[240px] w-full overflow-hidden rounded-lg">
          <Canvas camera={{ position: active.pos, fov: 45 }}>
            <CameraRig position={active.pos} />
            <ambientLight intensity={0.65} />
            <directionalLight position={[5, 8, 5]} intensity={1.1} color="#C7D2FE" />
            <gridHelper args={[10, 10, '#8295E8', '#3B414B']} />
            <mesh position={[0, 0.75, 0]}>
              <capsuleGeometry args={[0.28, 0.9, 8, 16]} />
              <meshStandardMaterial color="#8295E8" roughness={0.4} />
            </mesh>
            <mesh position={[2.2, 1.1, -1.8]}>
              <cylinderGeometry args={[0.25, 0.38, 2.2, 16]} />
              <meshStandardMaterial color="#E5E9F5" roughness={0.5} />
            </mesh>
          </Canvas>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-[var(--border-subtle)] bg-[#151515] p-3">
      <div className="mb-2 flex items-center justify-between text-xs text-[var(--muted)]">
        <span>离线世界观与外景动线地图（点击标注场次坐标）</span>
        <span className="timecode">LNG:{mapCoord.lng} LAT:{mapCoord.lat}</span>
      </div>
      <div ref={mapContainerRef} className="h-[240px] w-full overflow-hidden rounded-lg border border-[var(--border-subtle)]" />
    </div>
  );
};
