import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Line, OrbitControls } from '@react-three/drei';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import { Box, Flame, GitCompare, RotateCcw, ShieldAlert } from 'lucide-react';
import {
  EdgeRef,
  GridSize,
  MusExtractionResult,
  OrthographicProjection,
  SideAxisMode,
  ViewEdgeMatrix,
  VoxelGrid,
} from '../engine/types';

export type Proof3DMode = 'WITNESS' | 'WITNESS_2' | 'AMBIGUOUS_DIFF' | 'MUS_CLASH';
type CameraPreset = 'ISO' | 'FRONT' | 'TOP' | 'SIDE';

interface ProofScene3DProps {
  gridN: GridSize;
  sideAxis: SideAxisMode;
  witnessV?: VoxelGrid;
  witnessV2?: VoxelGrid;
  diffVoxels?: Array<[number, number, number]>;
  witness1OnlyVoxels?: Array<[number, number, number]>;
  witness2OnlyVoxels?: Array<[number, number, number]>;
  projection?: OrthographicProjection;
  mus?: MusExtractionResult;
  mode: Proof3DMode;
  onModeChange?: (mode: Proof3DMode) => void;
  highlightedMusIndex?: number | null;
  compact?: boolean;
  frameless?: boolean;
  hideFooter?: boolean;
}

const isSoftwareGl = (() => {
  if (typeof document === 'undefined') return false;
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
})();

/**
 * Build a clean exterior-only BufferGeometry from a binary voxel grid V[x][y][z]
 * so coplanar internal voxel seams never appear and EdgesGeometry captures strictly
 * real 90-degree CNC machined features.
 *
 * Voxel -> Three.js right-handed world mapping:
 *   x (Left->Right)  -> +X : tx = x - half
 *   y (Front->Back)  -> -Z : tz = -(y - half)  (y=0 Front is at +Z, y=N-1 Back at -Z)
 *   z (Bottom->Top)  -> +Y : ty = z - half
 */
function buildMergedVoxelSurfaceGeometry(
  occupied: Array<[number, number, number]>,
  N: number
): THREE.BufferGeometry {
  const grid = new Uint8Array(N * N * N);
  const idx = (x: number, y: number, z: number) => (x * N + y) * N + z;
  for (const [x, y, z] of occupied) {
    if (x >= 0 && x < N && y >= 0 && y < N && z >= 0 && z < N) {
      grid[idx(x, y, z)] = 1;
    }
  }
  const has = (x: number, y: number, z: number) =>
    x >= 0 && x < N && y >= 0 && y < N && z >= 0 && z < N && grid[idx(x, y, z)] === 1;

  const positions: number[] = [];
  const normals: number[] = [];
  const half = N / 2;

  const pushQuad = (
    p0: [number, number, number],
    p1: [number, number, number],
    p2: [number, number, number],
    p3: [number, number, number],
    n: [number, number, number]
  ) => {
    positions.push(...p0, ...p1, ...p2, ...p0, ...p2, ...p3);
    for (let i = 0; i < 6; i++) normals.push(...n);
  };

  for (const [x, y, z] of occupied) {
    const x0 = x - half;
    const x1 = x + 1 - half;
    const y0 = z - half;
    const y1 = z + 1 - half;
    // y_voxel=0 is front (+half), y_voxel=N-1 is back (-half)
    const zFront = half - y;
    const zBack = half - (y + 1);

    // +X (Right, x+1)
    if (!has(x + 1, y, z)) {
      pushQuad([x1, y0, zFront], [x1, y0, zBack], [x1, y1, zBack], [x1, y1, zFront], [1, 0, 0]);
    }
    // -X (Left, x-1)
    if (!has(x - 1, y, z)) {
      pushQuad([x0, y0, zBack], [x0, y0, zFront], [x0, y1, zFront], [x0, y1, zBack], [-1, 0, 0]);
    }
    // +Y (Top, z+1)
    if (!has(x, y, z + 1)) {
      pushQuad([x0, y1, zFront], [x1, y1, zFront], [x1, y1, zBack], [x0, y1, zBack], [0, 1, 0]);
    }
    // -Y (Bottom, z-1)
    if (!has(x, y, z - 1)) {
      pushQuad([x0, y0, zBack], [x1, y0, zBack], [x1, y0, zFront], [x0, y0, zFront], [0, -1, 0]);
    }
    // +Z (Front, y-1)
    if (!has(x, y - 1, z)) {
      pushQuad([x0, y0, zFront], [x1, y0, zFront], [x1, y1, zFront], [x0, y1, zFront], [0, 0, 1]);
    }
    // -Z (Back, y+1)
    if (!has(x, y + 1, z)) {
      pushQuad([x1, y0, zBack], [x0, y0, zBack], [x0, y1, zBack], [x1, y1, zBack], [0, 0, -1]);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geo.computeBoundingSphere();
  return geo;
}

function voxelsToCoords(V: VoxelGrid): Array<[number, number, number]> {
  const N = V.length;
  const out: Array<[number, number, number]> = [];
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      for (let z = 0; z < N; z++) {
        if (V[x][y][z] === 1) out.push([x, y, z]);
      }
    }
  }
  return out;
}

/**
 * Procedural RoomEnvironment map so metallic/satin CAD faces catch realistic studio reflections.
 */
const StudioEnvironment: React.FC = () => {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const roomEnv = new RoomEnvironment();
    const envTex = pmrem.fromScene(roomEnv, 0.04).texture;
    scene.environment = envTex;
    roomEnv.dispose();
    pmrem.dispose();
    return () => {
      scene.environment = null;
      envTex.dispose();
    };
  }, [gl, scene]);
  return null;
};

/**
 * Handles WebGL context lost/restored events cleanly without traversing/disposing
 * sibling geometries (each scene child disposes its own resources, preventing React 19
 * StrictMode double-effect cleanup from wiping active geometries on first mount).
 */
const WebGLDisposalGuard: React.FC<{
  onContextLost: () => void;
  onContextRestored: () => void;
}> = ({ onContextLost, onContextRestored }) => {
  const { gl } = useThree();

  useEffect(() => {
    const canvas = gl.domElement;
    const handleLost = (e: Event) => {
      e.preventDefault();
      onContextLost();
    };
    const handleRestored = () => {
      onContextRestored();
    };

    canvas.addEventListener('webglcontextlost', handleLost);
    canvas.addEventListener('webglcontextrestored', handleRestored);

    return () => {
      canvas.removeEventListener('webglcontextlost', handleLost);
      canvas.removeEventListener('webglcontextrestored', handleRestored);
    };
  }, [gl, onContextLost, onContextRestored]);

  return null;
};

/**
 * Forces an explicit Three.js resize & render tick whenever ResizeObserver reports
 * non-zero viewport dimensions (prevents blank first frames in split-screen iframes).
 */
const ViewportResizeSync: React.FC<{ width: number; height: number }> = ({
  width,
  height,
}) => {
  const { gl, camera, invalidate } = useThree();

  useEffect(() => {
    if (width <= 0 || height <= 0) return;
    gl.setSize(width, height, false);
    if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
      const pCam = camera as THREE.PerspectiveCamera;
      pCam.aspect = width / height;
      pCam.updateProjectionMatrix();
    }
    invalidate();
  }, [gl, camera, invalidate, width, height]);

  return null;
};

const _camTargetPos = new THREE.Vector3();
const _originVec = new THREE.Vector3(0, 0, 0);

const CameraRig: React.FC<{
  preset: CameraPreset;
  presetNonce: number;
  sideAxis: SideAxisMode;
  gridN: GridSize;
}> = ({ preset, presetNonce, sideAxis, gridN }) => {
  const controlsRef = useRef<OrbitControlsImpl | null>(null);
  const { camera, invalidate } = useThree();
  const animatingRef = useRef<boolean>(false);
  const initializedRef = useRef<boolean>(false);

  useEffect(() => {
    const d = gridN * 1.9 + 2.4;
    if (preset === 'ISO') {
      _camTargetPos.set(d * 0.72, d * 0.56, d * 0.76);
    } else if (preset === 'FRONT') {
      _camTargetPos.set(0, 0.01, d * 1.15);
    } else if (preset === 'TOP') {
      _camTargetPos.set(0, d * 1.15, 0.05);
    } else {
      _camTargetPos.set(sideAxis === 'RIGHT' ? d * 1.15 : -d * 1.15, 0.01, 0);
    }
    if (!initializedRef.current) {
      initializedRef.current = true;
      camera.position.copy(_camTargetPos);
      camera.lookAt(_originVec);
      controlsRef.current?.target.copy(_originVec);
      controlsRef.current?.update();
      animatingRef.current = false;
      invalidate();
      return;
    }
    animatingRef.current = true;
  }, [preset, presetNonce, sideAxis, gridN, camera, invalidate]);

  useFrame((_, delta) => {
    if (!animatingRef.current) return;
    const dt = Math.min(delta, 0.05);
    camera.position.x = THREE.MathUtils.damp(camera.position.x, _camTargetPos.x, 7, dt);
    camera.position.y = THREE.MathUtils.damp(camera.position.y, _camTargetPos.y, 7, dt);
    camera.position.z = THREE.MathUtils.damp(camera.position.z, _camTargetPos.z, 7, dt);
    if (controlsRef.current) {
      controlsRef.current.target.lerp(_originVec, 1 - Math.exp(-8 * dt));
      controlsRef.current.update();
    }
    if (camera.position.distanceTo(_camTargetPos) < 0.04) {
      animatingRef.current = false;
    }
  });

  return (
    <OrbitControls
      ref={controlsRef}
      makeDefault
      enableDamping={!isSoftwareGl}
      dampingFactor={0.08}
      minDistance={gridN * 1.1}
      maxDistance={gridN * 4.5}
      onStart={() => {
        animatingRef.current = false;
      }}
    />
  );
};

function MountKickstart() {
  const { gl, scene, camera, invalidate } = useThree();

  useEffect(() => {
    let raf2 = 0;
    const syncAndRender = () => {
      const parent = gl.domElement.parentElement;
      if (parent) {
        const { clientWidth, clientHeight } = parent;
        if (clientWidth > 0 && clientHeight > 0) {
          gl.setSize(clientWidth, clientHeight, false);
          if ('aspect' in camera) {
            (camera as THREE.PerspectiveCamera).aspect = clientWidth / clientHeight;
            camera.updateProjectionMatrix();
          }
        }
      }
      gl.render(scene, camera);
      invalidate();
    };

    const raf1 = requestAnimationFrame(() => {
      syncAndRender();
      raf2 = requestAnimationFrame(syncAndRender);
    });
    const timer = window.setTimeout(syncAndRender, 120);

    return () => {
      cancelAnimationFrame(raf1);
      if (raf2) cancelAnimationFrame(raf2);
      window.clearTimeout(timer);
    };
  }, [gl, scene, camera, invalidate]);

  return null;
}

/**
 * Translucent glass-box projection shadow planes displaying exact SOLID & DASHED
 * orthographic edges around the 3D solid.
 */
const ProjectionShadowPlanes: React.FC<{
  projection: OrthographicProjection;
  accentColor: string;
}> = ({ projection, accentColor }) => {
  const N = projection.gridN;
  const half = N / 2;
  const offset = half + 1.05;
  const sideX = projection.sideAxis === 'RIGHT' ? -offset : offset;

  const extractSegments = (
    matrix: ViewEdgeMatrix,
    mapPoint: (col: number, row: number) => [number, number, number]
  ) => {
    const solid: Array<[[number, number, number], [number, number, number]]> = [];
    const dashed: Array<[[number, number, number], [number, number, number]]> = [];

    for (let r = 0; r <= N; r++) {
      for (let c = 0; c < N; c++) {
        const st = matrix.hEdges[r][c];
        if (st === 'BLANK') continue;
        const pair: [[number, number, number], [number, number, number]] = [
          mapPoint(c, r),
          mapPoint(c + 1, r),
        ];
        if (st === 'SOLID') solid.push(pair);
        else dashed.push(pair);
      }
    }
    for (let r = 0; r < N; r++) {
      for (let c = 0; c <= N; c++) {
        const st = matrix.vEdges[r][c];
        if (st === 'BLANK') continue;
        const pair: [[number, number, number], [number, number, number]] = [
          mapPoint(c, r),
          mapPoint(c, r + 1),
        ];
        if (st === 'SOLID') solid.push(pair);
        else dashed.push(pair);
      }
    }
    return { solid, dashed };
  };

  const planes = useMemo(() => {
    // Front projection onto Back wall z = -offset (col=x, row=N-z)
    const frontSegs = extractSegments(projection.front, (c, r) => [
      c - half,
      half - r,
      -offset + 0.02,
    ]);
    // Top projection onto Floor plane y = -offset (col=x, row=N-y => world z = r - half)
    const topSegs = extractSegments(projection.top, (c, r) => [
      c - half,
      -offset + 0.02,
      r - half,
    ]);
    // Side projection onto Side wall x = sideX
    const sideSegs = extractSegments(projection.side, (c, r) => {
      const zCoord =
        projection.sideAxis === 'RIGHT' ? half - c : c - half;
      return [sideX + (sideX < 0 ? 0.02 : -0.02), half - r, zCoord];
    });
    return { frontSegs, topSegs, sideSegs };
  }, [projection, N, half, offset, sideX]);

  const { planeGeo, frameEdgeGeo } = useMemo(() => {
    const plane = new THREE.PlaneGeometry(N + 0.4, N + 0.4);
    const edges = new THREE.EdgesGeometry(plane);
    return { planeGeo: plane, frameEdgeGeo: edges };
  }, [N]);

  useEffect(() => {
    return () => {
      planeGeo.dispose();
      frameEdgeGeo.dispose();
    };
  }, [planeGeo, frameEdgeGeo]);

  return (
    <group>
      {/* Back glass plane (Front View projection) */}
      <mesh position={[0, 0, -offset]} geometry={planeGeo}>
        <meshBasicMaterial
          color="#06B6D4"
          transparent
          opacity={0.055}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <lineSegments position={[0, 0, -offset]} geometry={frameEdgeGeo}>
        <lineBasicMaterial color="#1F2937" />
      </lineSegments>

      {/* Floor glass plane (Top View projection) */}
      <mesh position={[0, -offset, 0]} rotation={[-Math.PI / 2, 0, 0]} geometry={planeGeo}>
        <meshBasicMaterial
          color="#06B6D4"
          transparent
          opacity={0.07}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <lineSegments
        position={[0, -offset, 0]}
        rotation={[-Math.PI / 2, 0, 0]}
        geometry={frameEdgeGeo}
      >
        <lineBasicMaterial color="#1F2937" />
      </lineSegments>

      {/* Side glass plane (Right/Left-Side projection) */}
      <mesh position={[sideX, 0, 0]} rotation={[0, Math.PI / 2, 0]} geometry={planeGeo}>
        <meshBasicMaterial
          color="#06B6D4"
          transparent
          opacity={0.055}
          side={THREE.DoubleSide}
          depthWrite={false}
        />
      </mesh>
      <lineSegments
        position={[sideX, 0, 0]}
        rotation={[0, Math.PI / 2, 0]}
        geometry={frameEdgeGeo}
      >
        <lineBasicMaterial color="#1F2937" />
      </lineSegments>

      {/* Projected edge lines on all 3 planes */}
      {[planes.frontSegs, planes.topSegs, planes.sideSegs].map((segGroup, gIdx) => (
        <React.Fragment key={`proj-grp-${gIdx}`}>
          {segGroup.solid.map((pts, i) => (
            <Line
              key={`s-${gIdx}-${i}`}
              points={pts}
              color={accentColor}
              lineWidth={1.6}
              transparent
              opacity={0.85}
            />
          ))}
          {segGroup.dashed.map((pts, i) => (
            <Line
              key={`d-${gIdx}-${i}`}
              points={pts}
              color="#94A3B8"
              lineWidth={1.2}
              dashed
              dashSize={0.14}
              gapSize={0.1}
              transparent
              opacity={0.75}
            />
          ))}
        </React.Fragment>
      ))}
    </group>
  );
};

/**
 * Reconstructed 3D Machined Witness Solid V* with crisp CAD edge outlines
 * and smooth spring-damped entrance animation.
 */
const WitnessSolidMesh: React.FC<{
  voxels: VoxelGrid;
  animKey: number;
  edgeColor?: string;
}> = ({ voxels, animKey, edgeColor = '#10B981' }) => {
  const groupRef = useRef<THREE.Group>(null);
  const progressRef = useRef<number>(0);

  const { surfaceGeo, edgeGeo } = useMemo(() => {
    const N = voxels.length;
    const coords = voxelsToCoords(voxels);
    const geo = buildMergedVoxelSurfaceGeometry(coords, N);
    const edges = new THREE.EdgesGeometry(geo, 15);
    return { surfaceGeo: geo, edgeGeo: edges };
  }, [voxels]);

  useEffect(() => {
    progressRef.current = 0.08;
  }, [surfaceGeo, animKey]);

  useEffect(() => {
    return () => {
      surfaceGeo.dispose();
      edgeGeo.dispose();
    };
  }, [surfaceGeo, edgeGeo]);

  useFrame((_, delta) => {
    if (!groupRef.current) return;
    const dt = Math.min(delta, 0.05);
    progressRef.current = THREE.MathUtils.damp(progressRef.current, 1, 7.5, dt);
    const s = progressRef.current;
    groupRef.current.scale.set(s, s, s);
  });

  return (
    <group ref={groupRef}>
      <mesh geometry={surfaceGeo} castShadow receiveShadow>
        <meshPhysicalMaterial
          color="#334155"
          metalness={0.62}
          roughness={0.32}
          clearcoat={0.25}
          clearcoatRoughness={0.3}
          polygonOffset
          polygonOffsetFactor={1}
          polygonOffsetUnits={1}
        />
      </mesh>
      <lineSegments geometry={edgeGeo}>
        <lineBasicMaterial color={edgeColor} />
      </lineSegments>
    </group>
  );
};

/**
 * Dual-Witness Ambiguity Diff Overlay (SAT >= 2):
 * Renders the shared core in translucent CAD slate, Witness #1-only cells in Cyan,
 * and Witness #2-only cells in Amber — proving two distinct 3D parts share identical 2D views.
 */
const AmbiguousDiffSceneObjects: React.FC<{
  gridN: GridSize;
  witness1: VoxelGrid;
  witness2: VoxelGrid;
  witness1Only: Array<[number, number, number]>;
  witness2Only: Array<[number, number, number]>;
}> = ({ gridN, witness1, witness2, witness1Only, witness2Only }) => {
  const pulseMat1Ref = useRef<THREE.MeshStandardMaterial>(null);
  const pulseMat2Ref = useRef<THREE.MeshStandardMaterial>(null);

  const { sharedGeo, sharedEdges, w1Geo, w1Edges, w2Geo, w2Edges } = useMemo(() => {
    const sharedCoords: Array<[number, number, number]> = [];
    for (let x = 0; x < gridN; x++) {
      for (let y = 0; y < gridN; y++) {
        for (let z = 0; z < gridN; z++) {
          if (witness1[x][y][z] === 1 && witness2[x][y][z] === 1) {
            sharedCoords.push([x, y, z]);
          }
        }
      }
    }
    const sGeo = buildMergedVoxelSurfaceGeometry(sharedCoords, gridN);
    const sEdges = new THREE.EdgesGeometry(sGeo, 15);
    const aGeo = buildMergedVoxelSurfaceGeometry(witness1Only, gridN);
    const aEdges = new THREE.EdgesGeometry(aGeo, 15);
    const bGeo = buildMergedVoxelSurfaceGeometry(witness2Only, gridN);
    const bEdges = new THREE.EdgesGeometry(bGeo, 15);
    return {
      sharedGeo: sGeo,
      sharedEdges: sEdges,
      w1Geo: aGeo,
      w1Edges: aEdges,
      w2Geo: bGeo,
      w2Edges: bEdges,
    };
  }, [gridN, witness1, witness2, witness1Only, witness2Only]);

  useEffect(() => {
    return () => {
      sharedGeo.dispose();
      sharedEdges.dispose();
      w1Geo.dispose();
      w1Edges.dispose();
      w2Geo.dispose();
      w2Edges.dispose();
    };
  }, [sharedGeo, sharedEdges, w1Geo, w1Edges, w2Geo, w2Edges]);

  useFrame(({ clock }) => {
    const t = clock.getElapsedTime();
    const intensity = 0.45 + Math.sin(t * 2.8) * 0.2;
    if (pulseMat1Ref.current) pulseMat1Ref.current.emissiveIntensity = intensity;
    if (pulseMat2Ref.current) pulseMat2Ref.current.emissiveIntensity = intensity;
  });

  return (
    <group>
      {/* Shared CAD Core */}
      <mesh geometry={sharedGeo} renderOrder={1}>
        <meshPhysicalMaterial
          color="#334155"
          transparent
          opacity={0.34}
          roughness={0.35}
          metalness={0.4}
          depthWrite={false}
        />
      </mesh>
      <lineSegments geometry={sharedEdges} renderOrder={2}>
        <lineBasicMaterial color="#64748B" transparent opacity={0.65} />
      </lineSegments>

      {/* Witness #1 Only Voxels (Cyan) */}
      {witness1Only.length > 0 && (
        <group>
          <mesh geometry={w1Geo} renderOrder={3}>
            <meshStandardMaterial
              ref={pulseMat1Ref}
              color="#06B6D4"
              emissive="#0891B2"
              emissiveIntensity={0.55}
              transparent
              opacity={0.65}
              depthWrite={false}
            />
          </mesh>
          <lineSegments geometry={w1Edges} renderOrder={4}>
            <lineBasicMaterial color="#67E8F9" />
          </lineSegments>
        </group>
      )}

      {/* Witness #2 Only Voxels (Amber) */}
      {witness2Only.length > 0 && (
        <group>
          <mesh geometry={w2Geo} renderOrder={3}>
            <meshStandardMaterial
              ref={pulseMat2Ref}
              color="#F59E0B"
              emissive="#D97706"
              emissiveIntensity={0.55}
              transparent
              opacity={0.65}
              depthWrite={false}
            />
          </mesh>
          <lineSegments geometry={w2Edges} renderOrder={4}>
            <lineBasicMaterial color="#FDE68A" />
          </lineSegments>
        </group>
      )}

      <group position={[0, -gridN / 2 - 1.04, 0]}>
        <gridHelper args={[gridN + 2, gridN + 2, '#1E293B', '#111927']} />
      </group>
    </group>
  );
};

interface ConflictPlaneTransform {
  position: [number, number, number];
  rotation: [number, number, number];
  size: [number, number];
  rayLineA: [[number, number, number], [number, number, number]];
  rayLineB: [[number, number, number], [number, number, number]];
}

function computeMusEdgeConflictPlane(
  edge: EdgeRef,
  N: number,
  sideAxis: SideAxisMode
): ConflictPlaneTransform {
  const half = N / 2;
  const span = N + 1.4;

  if (edge.view === 'FRONT') {
    if (edge.orientation === 'H') {
      const y = half - edge.r;
      const cx = edge.c + 0.5 - half;
      return {
        position: [cx, y, 0],
        rotation: [Math.PI / 2, 0, 0],
        size: [1, span],
        rayLineA: [
          [cx - 0.5, y, -span / 2],
          [cx - 0.5, y, span / 2],
        ],
        rayLineB: [
          [cx + 0.5, y, -span / 2],
          [cx + 0.5, y, span / 2],
        ],
      };
    }
    const x = edge.c - half;
    const cy = half - (edge.r + 0.5);
    return {
      position: [x, cy, 0],
      rotation: [0, Math.PI / 2, 0],
      size: [span, 1],
      rayLineA: [
        [x, cy - 0.5, -span / 2],
        [x, cy - 0.5, span / 2],
      ],
      rayLineB: [
        [x, cy + 0.5, -span / 2],
        [x, cy + 0.5, span / 2],
      ],
    };
  }

  if (edge.view === 'TOP') {
    if (edge.orientation === 'H') {
      const z = edge.r - half;
      const cx = edge.c + 0.5 - half;
      return {
        position: [cx, 0, z],
        rotation: [0, 0, 0],
        size: [1, span],
        rayLineA: [
          [cx - 0.5, -span / 2, z],
          [cx - 0.5, span / 2, z],
        ],
        rayLineB: [
          [cx + 0.5, -span / 2, z],
          [cx + 0.5, span / 2, z],
        ],
      };
    }
    const x = edge.c - half;
    const cz = edge.r + 0.5 - half;
    return {
      position: [x, 0, cz],
      rotation: [0, Math.PI / 2, 0],
      size: [1, span],
      rayLineA: [
        [x, -span / 2, cz - 0.5],
        [x, span / 2, cz - 0.5],
      ],
      rayLineB: [
        [x, -span / 2, cz + 0.5],
        [x, span / 2, cz + 0.5],
      ],
    };
  }

  // SIDE view (RIGHT or LEFT)
  if (edge.orientation === 'H') {
    const y = half - edge.r;
    const cz =
      sideAxis === 'RIGHT' ? half - (edge.c + 0.5) : edge.c + 0.5 - half;
    return {
      position: [0, y, cz],
      rotation: [Math.PI / 2, 0, 0],
      size: [span, 1],
      rayLineA: [
        [-span / 2, y, cz - 0.5],
        [span / 2, y, cz - 0.5],
      ],
      rayLineB: [
        [-span / 2, y, cz + 0.5],
        [span / 2, y, cz + 0.5],
      ],
    };
  }

  const cy = half - (edge.r + 0.5);
  const z = sideAxis === 'RIGHT' ? half - edge.c : edge.c - half;
  return {
    position: [0, cy, z],
    rotation: [0, 0, 0],
    size: [span, 1],
    rayLineA: [
      [-span / 2, cy - 0.5, z],
      [span / 2, cy - 0.5, z],
    ],
    rayLineB: [
      [-span / 2, cy + 0.5, z],
      [span / 2, cy + 0.5, z],
    ],
  };
}

/**
 * 3D Visual Hull (Signal Cyan) + Glowing Crimson MUS Conflict Planes & Intersection Voxels.
 */
const MusClashSceneObjects: React.FC<{
  gridN: GridSize;
  sideAxis: SideAxisMode;
  mus: MusExtractionResult;
  highlightedMusIndex: number | null;
}> = ({ gridN, sideAxis, mus, highlightedMusIndex }) => {
  const half = gridN / 2;
  const clashMatRef = useRef<THREE.MeshStandardMaterial>(null);

  const { hullGeo, hullEdges, clashGeo, clashEdges, boundsEdgeGeo } = useMemo(() => {
    const hGeo = buildMergedVoxelSurfaceGeometry(mus.visualHullVoxels, gridN);
    const hEdges = new THREE.EdgesGeometry(hGeo, 15);
    const cGeo = buildMergedVoxelSurfaceGeometry(mus.conflictingIntersectionVoxels, gridN);
    const cEdges = new THREE.EdgesGeometry(cGeo, 15);
    const box = new THREE.BoxGeometry(gridN, gridN, gridN);
    const bEdges = new THREE.EdgesGeometry(box);
    box.dispose();
    return {
      hullGeo: hGeo,
      hullEdges: hEdges,
      clashGeo: cGeo,
      clashEdges: cEdges,
      boundsEdgeGeo: bEdges,
    };
  }, [mus, gridN]);

  useEffect(() => {
    return () => {
      hullGeo.dispose();
      hullEdges.dispose();
      clashGeo.dispose();
      clashEdges.dispose();
      boundsEdgeGeo.dispose();
    };
  }, [hullGeo, hullEdges, clashGeo, clashEdges, boundsEdgeGeo]);

  const conflictPlanes = useMemo(
    () => mus.musEdges.map((edge) => computeMusEdgeConflictPlane(edge, gridN, sideAxis)),
    [mus.musEdges, gridN, sideAxis]
  );

  const conflictPlaneGeos = useMemo(
    () => conflictPlanes.map((p) => new THREE.PlaneGeometry(p.size[0], p.size[1])),
    [conflictPlanes]
  );

  useEffect(() => {
    return () => {
      for (const geo of conflictPlaneGeos) {
        geo.dispose();
      }
    };
  }, [conflictPlaneGeos]);

  useFrame(({ clock }) => {
    if (clashMatRef.current) {
      const t = clock.getElapsedTime();
      clashMatRef.current.emissiveIntensity = 0.55 + Math.sin(t * 3.2) * 0.25;
    }
  });

  return (
    <group>
      {/* Translucent Signal Cyan 3D Visual Hull */}
      {mus.visualHullVoxels.length > 0 && (
        <group>
          <mesh geometry={hullGeo} renderOrder={1}>
            <meshPhysicalMaterial
              color="#06B6D4"
              transparent
              opacity={0.18}
              roughness={0.25}
              metalness={0.1}
              depthWrite={false}
            />
          </mesh>
          <lineSegments geometry={hullEdges} renderOrder={2}>
            <lineBasicMaterial color="#06B6D4" transparent opacity={0.65} />
          </lineSegments>
        </group>
      )}

      {/* Glowing Crimson 3D Intersecting Conflict Zone Voxels */}
      {mus.conflictingIntersectionVoxels.length > 0 && (
        <group>
          <mesh geometry={clashGeo} renderOrder={3}>
            <meshStandardMaterial
              ref={clashMatRef}
              color="#EF4444"
              emissive="#DC2626"
              emissiveIntensity={0.65}
              transparent
              opacity={0.48}
              depthWrite={false}
            />
          </mesh>
          <lineSegments geometry={clashEdges} renderOrder={4}>
            <lineBasicMaterial color="#FCA5A5" />
          </lineSegments>
        </group>
      )}

      {/* Crimson MUS Conflict Planes & Projection Rays */}
      {conflictPlanes.map((plane, idx) => {
        const isHighlighted = highlightedMusIndex === idx;
        const dimOther = highlightedMusIndex !== null && !isHighlighted;
        const planeColor = isHighlighted ? '#F59E0B' : '#EF4444';
        const opacity = isHighlighted ? 0.42 : dimOther ? 0.1 : 0.24;

        return (
          <group key={`mus-plane-${idx}`} renderOrder={5}>
            <mesh
              position={plane.position}
              rotation={plane.rotation}
              geometry={conflictPlaneGeos[idx]}
            >
              <meshBasicMaterial
                color={planeColor}
                transparent
                opacity={opacity}
                side={THREE.DoubleSide}
                depthWrite={false}
              />
            </mesh>
            <Line
              points={plane.rayLineA}
              color={planeColor}
              lineWidth={isHighlighted ? 2.6 : 1.4}
              transparent
              opacity={dimOther ? 0.35 : 0.95}
            />
            <Line
              points={plane.rayLineB}
              color={planeColor}
              lineWidth={isHighlighted ? 2.6 : 1.4}
              transparent
              opacity={dimOther ? 0.35 : 0.95}
            />
          </group>
        );
      })}

      {/* Outer bounding cube reference frame */}
      <lineSegments geometry={boundsEdgeGeo}>
        <lineBasicMaterial color="#334155" transparent opacity={0.45} />
      </lineSegments>

      {/* Center origin crosshairs */}
      <group position={[0, -half - 1.04, 0]}>
        <gridHelper args={[gridN + 2, gridN + 2, '#1F2937', '#162030']} />
      </group>
    </group>
  );
};

export const ProofScene3D: React.FC<ProofScene3DProps> = ({
  gridN,
  sideAxis,
  witnessV,
  witnessV2,
  diffVoxels = [],
  witness1OnlyVoxels = [],
  witness2OnlyVoxels = [],
  projection,
  mus,
  mode,
  onModeChange,
  highlightedMusIndex = null,
  compact = false,
  frameless = false,
  hideFooter = false,
}) => {
  const [preset, setPreset] = useState<CameraPreset>('ISO');
  const [presetNonce, setPresetNonce] = useState<number>(0);
  const [animKey, setAnimKey] = useState<number>(0);
  const [contextLost, setContextLost] = useState<boolean>(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>({
    width: 0,
    height: 0,
  });

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w > 0 && h > 0) {
        setViewportSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };
    measure();
    const raf = window.requestAnimationFrame(measure);
    if (typeof ResizeObserver === 'undefined') {
      return () => window.cancelAnimationFrame(raf);
    }
    const observer = new ResizeObserver(() => measure());
    observer.observe(el);
    return () => {
      window.cancelAnimationFrame(raf);
      observer.disconnect();
    };
  }, []);

  const canShowWitness = Boolean(witnessV);
  const canShowWitness2 = Boolean(witnessV && witnessV2);
  const canShowMus = Boolean(mus && mus.musEdges.length > 0);
  const effectiveMode: Proof3DMode =
    mode === 'MUS_CLASH' && canShowMus
      ? 'MUS_CLASH'
      : mode === 'AMBIGUOUS_DIFF' && canShowWitness2
        ? 'AMBIGUOUS_DIFF'
        : mode === 'WITNESS_2' && canShowWitness2
          ? 'WITNESS_2'
          : canShowWitness
            ? 'WITNESS'
            : 'MUS_CLASH';

  const triggerPreset = (next: CameraPreset) => {
    setPreset(next);
    setPresetNonce((n) => n + 1);
  };

  const titleLabel =
    effectiveMode === 'MUS_CLASH'
      ? 'Provably Impossible (UNSAT) · 3D Conflict'
      : effectiveMode === 'AMBIGUOUS_DIFF'
        ? 'Provably Ambiguous (SAT ≥ 2) · Dual-Solid Diff'
        : effectiveMode === 'WITNESS_2'
          ? 'Alternative Valid 3D Solid (Witness #2)'
          : canShowWitness2
            ? 'Valid 3D Solid (Witness #1)'
            : 'Valid 3D CAD Solid Proof';

  const shadowAccent =
    effectiveMode === 'WITNESS'
      ? '#10B981'
      : effectiveMode === 'WITNESS_2' || effectiveMode === 'AMBIGUOUS_DIFF'
        ? '#F59E0B'
        : '#06B6D4';

  return (
    <div
      className={
        frameless
          ? 'bg-[#0F1620] overflow-hidden flex flex-col h-full'
          : 'bg-[#0F1620] border border-[#1E293B] rounded-lg overflow-hidden flex flex-col h-full'
      }
    >
      {/* Top Instrument Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-[#1E293B] bg-[#0C121A]">
        <div className="flex items-center gap-2 min-w-0">
          {effectiveMode === 'MUS_CLASH' ? (
            <Flame className="w-4 h-4 text-[#EF4444] shrink-0" />
          ) : effectiveMode === 'AMBIGUOUS_DIFF' || effectiveMode === 'WITNESS_2' ? (
            <GitCompare className="w-4 h-4 text-[#F59E0B] shrink-0" />
          ) : (
            <Box className="w-4 h-4 text-[#10B981] shrink-0" />
          )}
          <span className="text-xs font-semibold text-slate-100 whitespace-nowrap truncate">
            {titleLabel}
          </span>
          <span className="text-[11px] font-mono text-slate-400 hidden xl:inline">
            {gridN}³ · Drag to orbit
          </span>
        </div>

        <div className="inline-flex items-center p-0.5 bg-[#090D12] border border-[#1E293B] rounded-md">
          {canShowWitness && (
            <button
              type="button"
              onClick={() => {
                setAnimKey((k) => k + 1);
                onModeChange?.('WITNESS');
              }}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                effectiveMode === 'WITNESS'
                  ? 'bg-[#10B981]/20 text-[#34D399]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {canShowWitness2 ? 'Solid #1' : '3D Solid'}
            </button>
          )}

          {canShowWitness2 && (
            <>
              <button
                type="button"
                onClick={() => {
                  setAnimKey((k) => k + 1);
                  onModeChange?.('WITNESS_2');
                }}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  effectiveMode === 'WITNESS_2'
                    ? 'bg-[#F59E0B]/20 text-[#FBBF24]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Solid #2
              </button>
              <button
                type="button"
                onClick={() => onModeChange?.('AMBIGUOUS_DIFF')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  effectiveMode === 'AMBIGUOUS_DIFF'
                    ? 'bg-[#06B6D4]/20 text-[#22D3EE]'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                Diff ({diffVoxels.length})
              </button>
            </>
          )}

          {canShowMus && (
            <button
              type="button"
              onClick={() => onModeChange?.('MUS_CLASH')}
              className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                effectiveMode === 'MUS_CLASH'
                  ? 'bg-[#EF4444]/20 text-[#FCA5A5]'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              3D Conflict
            </button>
          )}
        </div>
      </div>

      {/* 3D Viewport */}
      <div
        ref={viewportRef}
        className={`relative w-full min-w-0 flex-1 bg-[#06090D] ${
          compact ? 'min-h-[300px] h-[300px]' : 'min-h-[340px] lg:min-h-[380px]'
        }`}
      >
        {contextLost ? (
          <div className="w-full h-full flex flex-col items-center justify-center gap-2 text-slate-300 text-xs font-mono p-6">
            <ShieldAlert className="w-6 h-6 text-[#F59E0B]" />
            <span>WebGL context paused — reload or click reset to resume 3D viewport.</span>
          </div>
        ) : (
          <Canvas
            dpr={isSoftwareGl ? 1 : [1, 2]}
            resize={{ scroll: false, debounce: { scroll: 50, resize: 0 } }}
            gl={{
              antialias: !isSoftwareGl,
              alpha: false,
              powerPreference: 'high-performance',
              toneMapping: THREE.ACESFilmicToneMapping,
              toneMappingExposure: 1.1,
            }}
            camera={{
              fov: 38,
              near: 0.1,
              far: 100,
              position: [gridN * 1.45, gridN * 1.15, gridN * 1.55],
            }}
            onCreated={({ gl, scene, camera }) => {
              gl.setClearColor('#06090D', 1);
              gl.render(scene, camera);
            }}
          >
            <MountKickstart />
            <WebGLDisposalGuard
              onContextLost={() => setContextLost(true)}
              onContextRestored={() => setContextLost(false)}
            />
            <ViewportResizeSync width={viewportSize.width} height={viewportSize.height} />
            <color attach="background" args={['#06090D']} />
            <fog attach="fog" args={['#06090D', gridN * 3.8, gridN * 7.5]} />
            <StudioEnvironment />

            {/* Balanced 3-Point Studio Lighting */}
            <hemisphereLight args={['#CBD5E1', '#0F172A', 0.65]} />
            <directionalLight
              position={[8, 12, 9]}
              intensity={1.55}
              color="#FFF7ED"
              castShadow={!isSoftwareGl}
            />
            <directionalLight position={[-8, 5, -7]} intensity={0.7} color="#38BDF8" />

            <CameraRig
              preset={preset}
              presetNonce={presetNonce}
              sideAxis={sideAxis}
              gridN={gridN}
            />

            {projection && (
              <ProjectionShadowPlanes projection={projection} accentColor={shadowAccent} />
            )}

            {effectiveMode === 'WITNESS' && witnessV && (
              <group>
                <WitnessSolidMesh voxels={witnessV} animKey={animKey} edgeColor="#10B981" />
                <group position={[0, -gridN / 2 - 1.04, 0]}>
                  <gridHelper args={[gridN + 2, gridN + 2, '#1E293B', '#111927']} />
                </group>
              </group>
            )}

            {effectiveMode === 'WITNESS_2' && witnessV2 && (
              <group>
                <WitnessSolidMesh voxels={witnessV2} animKey={animKey} edgeColor="#F59E0B" />
                <group position={[0, -gridN / 2 - 1.04, 0]}>
                  <gridHelper args={[gridN + 2, gridN + 2, '#1E293B', '#111927']} />
                </group>
              </group>
            )}

            {effectiveMode === 'AMBIGUOUS_DIFF' && witnessV && witnessV2 && (
              <AmbiguousDiffSceneObjects
                gridN={gridN}
                witness1={witnessV}
                witness2={witnessV2}
                witness1Only={witness1OnlyVoxels}
                witness2Only={witness2OnlyVoxels}
              />
            )}

            {effectiveMode === 'MUS_CLASH' && mus && (
              <MusClashSceneObjects
                gridN={gridN}
                sideAxis={sideAxis}
                mus={mus}
                highlightedMusIndex={highlightedMusIndex}
              />
            )}
          </Canvas>
        )}

        {/* Compact Bottom Camera Dock */}
        <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1 px-2 py-1 bg-[#090D12]/95 border border-[#1E293B] rounded-md text-[11px] font-mono">
          {(
            [
              ['ISO', 'Iso'],
              ['FRONT', 'Front'],
              ['TOP', 'Top'],
              ['SIDE', sideAxis === 'RIGHT' ? 'Right' : 'Left'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => triggerPreset(id)}
              className={`px-2 py-1 rounded transition-colors cursor-pointer whitespace-nowrap ${
                preset === id
                  ? 'bg-[#1E293B] text-[#22D3EE] font-semibold'
                  : 'text-slate-300 hover:text-white'
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => triggerPreset('ISO')}
            title="Reset camera"
            className="p-1 text-slate-300 hover:text-white cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Minimal corner legend */}
        <div className="absolute top-2.5 left-2.5 z-10 flex items-center gap-2.5 px-2.5 py-1 bg-[#090D12]/92 border border-[#1E293B] rounded text-[11px] font-mono text-slate-200 pointer-events-none">
          {effectiveMode === 'WITNESS' && (
            <>
              <span className="text-[#34D399]">
                {canShowWitness2 ? 'Witness #1' : 'Valid Solid V*'}
              </span>
              <span className="text-slate-500">·</span>
              <span className="text-[#22D3EE]">3 CAD Projection Planes</span>
            </>
          )}
          {effectiveMode === 'WITNESS_2' && (
            <>
              <span className="text-[#FBBF24]">Witness #2 (Distinct 3D Part)</span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-300">Identical 2D Projections</span>
            </>
          )}
          {effectiveMode === 'AMBIGUOUS_DIFF' && (
            <>
              <span className="text-[#22D3EE]">W1 Only ({witness1OnlyVoxels.length})</span>
              <span className="text-slate-500">·</span>
              <span className="text-[#FBBF24]">W2 Only ({witness2OnlyVoxels.length})</span>
              <span className="text-slate-500">·</span>
              <span className="text-slate-300">Same 3 Views</span>
            </>
          )}
          {effectiveMode === 'MUS_CLASH' && (
            <>
              <span className="text-[#22D3EE]">Visual Hull ({mus?.visualHullCount ?? 0} vox)</span>
              <span className="text-slate-500">·</span>
              <span className="text-[#FCA5A5]">
                {mus?.musEdges.length ?? 0} Conflicting Rays
              </span>
            </>
          )}
        </div>
      </div>

      {/* Plain-English Proof Footer for MUS_CLASH or AMBIGUOUS_DIFF */}
      {!hideFooter && effectiveMode === 'MUS_CLASH' && mus && (
        <div className="px-4 py-2.5 bg-[#160D11] border-t border-[#EF4444]/30 text-xs leading-relaxed text-red-100">
          <span className="font-mono font-semibold text-[#FCA5A5] mr-2">
            {mus.musEdges.length}-Line Conflict ({mus.solveMs.toFixed(1)} ms):
          </span>
          {mus.explanation}
        </div>
      )}

      {!hideFooter &&
        canShowWitness2 &&
        (effectiveMode === 'AMBIGUOUS_DIFF' ||
          effectiveMode === 'WITNESS_2' ||
          effectiveMode === 'WITNESS') && (
          <div className="px-4 py-2.5 bg-[#171209] border-t border-[#F59E0B]/35 text-xs leading-relaxed text-amber-100">
            <span className="font-mono font-semibold text-[#FBBF24] mr-2">
              SAT ≥ 2 Ambiguity Proof:
            </span>
            Witness #1 and Witness #2 differ at{' '}
            <span className="font-mono text-white">
              {diffVoxels
                .slice(0, 3)
                .map(([x, y, z]) => `(${x},${y},${z})`)
                .join(', ')}
              {diffVoxels.length > 3 ? ` +${diffVoxels.length - 3} more` : ''}
            </span>
            , yet both cast 100% bit-identical Front, Top, and Side CAD drawings.
          </div>
        )}
    </div>
  );
};
