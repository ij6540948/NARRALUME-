import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ContactShadows, Environment, GizmoHelper, GizmoViewport, Grid, Lightformer, OrbitControls, PerspectiveCamera, Splat } from '@react-three/drei';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';

import {
  CAMERA_PRESETS,
  ENV_LIGHTFORMERS,
  focalToFov,
  kelvinToColor,
  type CameraPresetId,
  type StageEnvId,
  type StageModelFormat,
  type StagePalette,
} from '@/components/stage3dPresets';

const GlbAsset: React.FC<{ url: string; onError: (msg: string) => void }> = ({ url, onError }) => {
  const [scene, setScene] = useState<THREE.Group | null>(null);
  useEffect(() => {
    let active = true;
    new GLTFLoader().load(
      url,
      (gltf) => {
        if (!active) return;
        const root = gltf.scene;
        const box = new THREE.Box3().setFromObject(root);
        const size = new THREE.Vector3();
        const center = new THREE.Vector3();
        box.getSize(size);
        box.getCenter(center);
        const scale = 2.2 / Math.max(size.x, size.y, size.z, 0.01);
        root.scale.setScalar(scale);
        root.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
        root.traverse((obj) => {
          if ((obj as THREE.Mesh).isMesh) {
            obj.castShadow = true;
            obj.receiveShadow = true;
          }
        });
        setScene(root);
      },
      undefined,
      () => active && onError('无法解析该三维模型文件，请确认格式为标准 .glb / .gltf'),
    );
    return () => { active = false; };
  }, [url, onError]);
  return scene ? <primitive object={scene} /> : null;
};

const PlyAsset: React.FC<{ url: string; accent: string; onError: (msg: string) => void }> = ({ url, accent, onError }) => {
  const [geo, setGeo] = useState<THREE.BufferGeometry | null>(null);
  useEffect(() => {
    let active = true;
    new PLYLoader().load(
      url,
      (loaded) => {
        if (!active) return;
        loaded.computeBoundingBox();
        if (loaded.boundingBox) {
          const size = new THREE.Vector3();
          const center = new THREE.Vector3();
          loaded.boundingBox.getSize(size);
          loaded.boundingBox.getCenter(center);
          const scale = 2.2 / Math.max(size.x, size.y, size.z, 0.01);
          loaded.translate(-center.x, -loaded.boundingBox.min.y, -center.z);
          loaded.scale(scale, scale, scale);
        }
        if (loaded.index) loaded.computeVertexNormals();
        setGeo(loaded);
      },
      undefined,
      () => active && onError('无法解析该点云/泼溅 .ply 文件'),
    );
    return () => {
      active = false;
      setGeo((prev) => { prev?.dispose(); return null; });
    };
  }, [url, onError]);
  if (!geo) return null;
  const hasColors = Boolean(geo.getAttribute('color'));
  return geo.index ? (
    <mesh geometry={geo} castShadow receiveShadow>
      <meshStandardMaterial vertexColors={hasColors} color={hasColors ? undefined : accent} roughness={0.48} metalness={0.12} />
    </mesh>
  ) : (
    <points geometry={geo}>
      <pointsMaterial size={0.035} vertexColors={hasColors} color={hasColors ? undefined : accent} sizeAttenuation />
    </points>
  );
};

const DefaultBlockingStage: React.FC<{ palette: StagePalette }> = ({ palette }) => (
  <group>
    <mesh position={[0, 0.06, 0]} receiveShadow>
      <cylinderGeometry args={[1.55, 1.65, 0.12, 48]} />
      <meshStandardMaterial color={palette.floor} roughness={0.78} metalness={0.08} />
    </mesh>
    <group position={[0, 0.12, 0]}>
      <mesh position={[0, 0.72, 0]} castShadow receiveShadow>
        <capsuleGeometry args={[0.26, 0.88, 12, 24]} />
        <meshStandardMaterial color={palette.subject} roughness={0.42} metalness={0.18} />
      </mesh>
      <mesh position={[0, 1.56, 0]} castShadow receiveShadow>
        <sphereGeometry args={[0.2, 24, 24]} />
        <meshStandardMaterial color={palette.subject} roughness={0.38} metalness={0.15} />
      </mesh>
      <mesh position={[0, 1.56, 0.17]} castShadow>
        <boxGeometry args={[0.16, 0.05, 0.08]} />
        <meshStandardMaterial color={palette.accent} roughness={0.25} metalness={0.35} />
      </mesh>
    </group>
    <mesh position={[-1.45, 0.56, -0.7]} castShadow receiveShadow>
      <boxGeometry args={[0.65, 1.12, 0.65]} />
      <meshStandardMaterial color={palette.prop} roughness={0.62} metalness={0.12} />
    </mesh>
    <mesh position={[1.5, 0.38, -0.45]} castShadow receiveShadow>
      <cylinderGeometry args={[0.32, 0.38, 0.76, 28]} />
      <meshStandardMaterial color={palette.prop} roughness={0.54} metalness={0.18} />
    </mesh>
  </group>
);

export interface StageSceneProps {
  palette: StagePalette;
  focalMm: number;
  preset: CameraPresetId;
  presetSeq: number;
  playingMotion: boolean;
  envId: StageEnvId;
  showGrid: boolean;
  keyKelvin: number;
  keyAzimuth: number;
  keyElevation: number;
  keyIntensity: number;
  model: { url: string; format: StageModelFormat } | null;
  onModelError: (msg: string) => void;
  captureRef: React.MutableRefObject<(() => Promise<Blob | null>) | null>;
}

export const StagePreviz3DScene: React.FC<StageSceneProps> = ({
  palette, focalMm, preset, presetSeq, playingMotion, envId, showGrid,
  keyKelvin, keyAzimuth, keyElevation, keyIntensity, model, onModelError, captureRef,
}) => {
  const controlsRef = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const { gl, scene, camera } = useThree();
  const phaseRef = useRef(0);
  const fov = useMemo(() => focalToFov(focalMm), [focalMm]);
  const keyColor = useMemo(() => kelvinToColor(keyKelvin), [keyKelvin]);
  const envCfg = ENV_LIGHTFORMERS[envId];
  const keyPos = useMemo<[number, number, number]>(() => {
    const az = (keyAzimuth * Math.PI) / 180;
    const el = (keyElevation * Math.PI) / 180;
    return [7.5 * Math.cos(el) * Math.sin(az), 7.5 * Math.sin(el), 7.5 * Math.cos(el) * Math.cos(az)];
  }, [keyAzimuth, keyElevation]);

  useEffect(() => {
    const def = CAMERA_PRESETS[preset];
    phaseRef.current = 0;
    camera.position.set(...def.from);
    if (controlsRef.current) {
      controlsRef.current.target.set(...def.targetFrom);
      controlsRef.current.update();
    } else camera.lookAt(...def.targetFrom);
  }, [preset, presetSeq, camera]);

  useFrame((_, delta) => {
    if (!playingMotion || (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) return;
    const def = CAMERA_PRESETS[preset];
    phaseRef.current = (phaseRef.current + delta * 0.24) % 1;
    const t = 0.5 - 0.5 * Math.cos(phaseRef.current * Math.PI * 2);
    if (def.orbitMotion) {
      const ang = phaseRef.current * Math.PI * 2;
      camera.position.set(Math.sin(ang) * 5.2, 2.0, Math.cos(ang) * 5.2);
    } else {
      camera.position.set(THREE.MathUtils.lerp(def.from[0], def.to[0], t), THREE.MathUtils.lerp(def.from[1], def.to[1], t), THREE.MathUtils.lerp(def.from[2], def.to[2], t));
    }
    if (controlsRef.current) {
      controlsRef.current.target.set(THREE.MathUtils.lerp(def.targetFrom[0], def.targetTo[0], t), THREE.MathUtils.lerp(def.targetFrom[1], def.targetTo[1], t), THREE.MathUtils.lerp(def.targetFrom[2], def.targetTo[2], t));
      controlsRef.current.update();
    }
  });

  useEffect(() => {
    captureRef.current = () => new Promise<Blob | null>((resolve) => { gl.render(scene, camera); gl.domElement.toBlob((blob) => resolve(blob), 'image/png'); });
    return () => { captureRef.current = null; };
  }, [gl, scene, camera, captureRef]);

  return (
    <>
      <color attach="background" args={[palette.bg]} />
      <PerspectiveCamera makeDefault fov={fov} near={0.1} far={120} position={[0, 1.8, 5.4]} />
      <OrbitControls ref={controlsRef} makeDefault enableDamping dampingFactor={0.08} minDistance={1.1} maxDistance={24} />
      <ambientLight intensity={envCfg.ambient} />
      <directionalLight position={keyPos} intensity={keyIntensity} color={keyColor} castShadow shadow-mapSize-width={1024} shadow-mapSize-height={1024} />
      <directionalLight position={[-keyPos[0] * 0.7, 3.2, -keyPos[2] * 0.7]} intensity={envCfg.fill * 0.55} color={envCfg.sideColor} />
      <Environment resolution={256}>
        <Lightformer intensity={1.8} position={[0, 6, 0]} rotation={[Math.PI / 2, 0, 0]} scale={[10, 10, 1]} color={envCfg.topColor} />
        <Lightformer intensity={1.1} position={[-6, 2, 2]} rotation={[0, Math.PI / 2, 0]} scale={[8, 4, 1]} color={envCfg.sideColor} />
        <Lightformer intensity={0.9} position={[6, 2, -2]} rotation={[0, -Math.PI / 2, 0]} scale={[8, 4, 1]} color={envCfg.topColor} />
      </Environment>
      {model ? (model.format === 'splat' ? <Splat src={model.url} position={[0, 1.1, 0]} /> : model.format === 'ply' ? <PlyAsset url={model.url} accent={palette.accent} onError={onModelError} /> : <GlbAsset url={model.url} onError={onModelError} />) : <DefaultBlockingStage palette={palette} />}
      <ContactShadows position={[0, 0.005, 0]} opacity={0.42} scale={12} blur={2.1} far={5} />
      {showGrid && <Grid position={[0, 0, 0]} args={[18, 18]} cellSize={0.5} sectionSize={2} cellColor={palette.gridCell} sectionColor={palette.gridSection} fadeDistance={18} infiniteGrid />}
      <GizmoHelper alignment="bottom-right" margin={[56, 56]}>
        <GizmoViewport axisColors={['rgb(218, 102, 108)', 'rgb(100, 184, 142)', 'rgb(130, 149, 232)']} labelColor={palette.subject} />
      </GizmoHelper>
    </>
  );
};
