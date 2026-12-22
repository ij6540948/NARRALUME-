import React, { useEffect, useRef, useState } from 'react';
import { Stage, Layer, Rect, Circle, Line, Text as KonvaText } from 'react-konva';
import { Canvas } from '@react-three/fiber';
import maplibregl from 'maplibre-gl';

/**
 * Collapsible Professional Previs Tools integrating locked high-star OSS:
 * - react-konva (2D Storyboard & Mask Canvas)
 * - @react-three/fiber + three (3D Director Camera Blocking Previs)
 * - maplibre-gl (Offline Worldview & Location Route Map)
 */
export const StudioPrevisTools: React.FC<{ activeTool: '2d' | '3d' | 'map' }> = ({ activeTool }) => {
  const [maskPoint, setMaskPoint] = useState({ x: 240, y: 120 });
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
      center: [121.47, 31.23],
      zoom: 3,
      attributionControl: false,
    });
    return () => {
      map.remove();
    };
  }, [activeTool]);

  if (activeTool === '2d') {
    return (
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[#151515] p-3">
        <div className="mb-2 flex items-center justify-between text-xs text-[var(--muted)]">
          <span>2D 构图与蒙版画布（点击画面放置主体跟踪锚点）</span>
          <span className="timecode">X:{Math.round(maskPoint.x)} Y:{Math.round(maskPoint.y)}</span>
        </div>
        <Stage
          width={520}
          height={240}
          className="mx-auto overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[#1B1E24]"
          onClick={(e) => {
            const pos = e.target.getStage()?.getPointerPosition();
            if (pos) setMaskPoint(pos);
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
            <KonvaText x={maskPoint.x - 48} y={maskPoint.y - 54} text="主体跟踪框" fontSize={12} fill="#F2F4F8" />
          </Layer>
        </Stage>
      </div>
    );
  }

  if (activeTool === '3d') {
    return (
      <div className="rounded-xl border border-[var(--border-subtle)] bg-[#151515] p-3">
        <div className="mb-2 text-xs text-[var(--muted)]">3D 导演机位与场景走位预演</div>
        <div className="h-[240px] w-full overflow-hidden rounded-lg">
          <Canvas camera={{ position: [4, 3, 5], fov: 45 }}>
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
      <div className="mb-2 text-xs text-[var(--muted)]">离线世界观与外景动线地图</div>
      <div ref={mapContainerRef} className="h-[240px] w-full overflow-hidden rounded-lg border border-[var(--border-subtle)]" />
    </div>
  );
};
