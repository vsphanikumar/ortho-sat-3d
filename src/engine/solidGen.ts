import type {
  CncFeatureRecord,
  CncFeatureType,
  DifficultyTier,
  GeneratedSolid,
  GridSize,
  SideAxisMode,
  VoxelGrid,
} from './types.ts';
import { countHiddenLineStats, projectSolid } from './forwardProjector.ts';

/**
 * SplitMix64 64-bit seed mixer -> deterministic unsigned 32-bit state.
 * Guarantees bitwise-identical output across JS runtimes.
 */
export function hashSeed64(seed: number, salt: number = 0): number {
  let z = (BigInt(seed >>> 0) << 32n) ^ BigInt(salt >>> 0) ^ 0x9e3779b97f4a7c15n;
  z = (z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n;
  z &= 0xffffffffffffffffn;
  z = (z ^ (z >> 27n)) * 0x94d049bb133111ebn;
  z &= 0xffffffffffffffffn;
  z = z ^ (z >> 31n);
  return Number(z & 0xffffffffn) >>> 0;
}

/**
 * Bitwise-deterministic Mulberry32 PRNG.
 */
export class SeededPrng {
  private state: number;

  constructor(seed: number, salt: number = 0) {
    this.state = hashSeed64(seed, salt);
    if (this.state === 0) {
      this.state = 0x6d2b79f5;
    }
  }

  /** Returns deterministic float in [0, 1) */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) | 0;
    let t = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns deterministic integer in [min, max] inclusive */
  int(min: number, max: number): number {
    if (max <= min) return min;
    return min + Math.floor(this.next() * (max - min + 1));
  }

  pick<T>(items: readonly T[]): T {
    return items[this.int(0, items.length - 1)];
  }

  shuffle<T>(items: readonly T[]): T[] {
    const out = [...items];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      const tmp = out[i];
      out[i] = out[j];
      out[j] = tmp;
    }
    return out;
  }

  /** Deterministic RFC 4122 v4 UUID independent of task ground-truth labels */
  uuidV4(): string {
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 16; i++) {
      bytes[i] = this.int(0, 255);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
}

/**
 * Pure FIPS 180-4 SHA-256 implementation (synchronous, bitwise-identical in Node & browser).
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(bytes: Uint8Array): string {
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((v) => v.toString(16).padStart(8, '0'))
    .join('');
}

export function hashVoxelGrid(V: VoxelGrid): string {
  const N = V.length;
  const bytes = new Uint8Array(1 + N * N * N);
  bytes[0] = N;
  let idx = 1;
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      for (let z = 0; z < N; z++) {
        bytes[idx++] = V[x][y][z] ? 1 : 0;
      }
    }
  }
  return sha256Hex(bytes);
}

export function createSolidBillet(N: GridSize): VoxelGrid {
  return Array.from({ length: N }, () =>
    Array.from({ length: N }, () => Array.from({ length: N }, () => 1))
  );
}

export function cloneVoxels(V: VoxelGrid): VoxelGrid {
  return V.map((plane) => plane.map((col) => [...col]));
}

export function countSolidVoxels(V: VoxelGrid): number {
  const N = V.length;
  let total = 0;
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      for (let z = 0; z < N; z++) {
        if (V[x][y][z] === 1) total++;
      }
    }
  }
  return total;
}

/**
 * Hard Invariant 1: Exact 6-connected component verification via BFS.
 */
export function getConnectedComponents(V: VoxelGrid): Array<Array<[number, number, number]>> {
  const N = V.length;
  const visited = new Uint8Array(N * N * N);
  const components: Array<Array<[number, number, number]>> = [];
  const idx = (x: number, y: number, z: number) => (x * N + y) * N + z;
  const dirs = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];

  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      for (let z = 0; z < N; z++) {
        if (V[x][y][z] !== 1) continue;
        const start = idx(x, y, z);
        if (visited[start]) continue;

        const comp: Array<[number, number, number]> = [];
        const queue: Array<[number, number, number]> = [[x, y, z]];
        visited[start] = 1;
        let head = 0;
        while (head < queue.length) {
          const [cx, cy, cz] = queue[head++];
          comp.push([cx, cy, cz]);
          for (const [dx, dy, dz] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            const nz = cz + dz;
            if (nx < 0 || nx >= N || ny < 0 || ny >= N || nz < 0 || nz >= N) continue;
            if (V[nx][ny][nz] !== 1) continue;
            const nIdx = idx(nx, ny, nz);
            if (!visited[nIdx]) {
              visited[nIdx] = 1;
              queue.push([nx, ny, nz]);
            }
          }
        }
        components.push(comp);
      }
    }
  }

  return components;
}

export function isSingleConnectedComponent(V: VoxelGrid): boolean {
  return getConnectedComponents(V).length === 1;
}

/**
 * Hard Invariant 2: Normalized bounding-box contact on all 6 outer faces.
 */
export function touchesAllSixFaces(V: VoxelGrid): boolean {
  const N = V.length;
  let xMin = false;
  let xMax = false;
  let yMin = false;
  let yMax = false;
  let zMin = false;
  let zMax = false;

  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      for (let z = 0; z < N; z++) {
        if (V[x][y][z] !== 1) continue;
        if (x === 0) xMin = true;
        if (x === N - 1) xMax = true;
        if (y === 0) yMin = true;
        if (y === N - 1) yMax = true;
        if (z === 0) zMin = true;
        if (z === N - 1) zMax = true;
      }
    }
  }

  return xMin && xMax && yMin && yMax && zMin && zMax;
}

function carveBox(
  V: VoxelGrid,
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number
): number {
  let removed = 0;
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        if (V[x][y][z] === 1) {
          V[x][y][z] = 0;
          removed++;
        }
      }
    }
  }
  return removed;
}

interface CandidateCarve {
  type: CncFeatureType;
  boxes: Array<{ x0: number; x1: number; y0: number; y1: number; z0: number; z1: number }>;
  description: string;
}

function sampleCncFeature(
  prng: SeededPrng,
  N: GridSize,
  featureType: CncFeatureType,
  visibleOnly: boolean
): CandidateCarve {
  switch (featureType) {
    case 'CORNER_STEP': {
      // For visibleOnly (Rung 2), carve strictly from front-top-right corner (y=0, z=N-1, x=N-1) so zero hidden lines occur
      const sx = visibleOnly ? 1 : prng.int(0, 1);
      const sy = visibleOnly ? 0 : prng.int(0, 1);
      const sz = visibleOnly ? 1 : prng.int(0, 1);
      const wx = prng.int(1, Math.max(1, N - 2));
      const wy = prng.int(1, Math.max(1, N - 2));
      const wz = prng.int(1, Math.max(1, N - 2));
      const x0 = sx === 0 ? 0 : N - wx;
      const x1 = sx === 0 ? wx - 1 : N - 1;
      const y0 = sy === 0 ? 0 : N - wy;
      const y1 = sy === 0 ? wy - 1 : N - 1;
      const z0 = sz === 0 ? 0 : N - wz;
      const z1 = sz === 0 ? wz - 1 : N - 1;
      return {
        type: 'CORNER_STEP',
        boxes: [{ x0, x1, y0, y1, z0, z1 }],
        description: `Corner step [${x0}..${x1}, ${y0}..${y1}, ${z0}..${z1}]`,
      };
    }

    case 'L_NOTCH': {
      const axis = prng.int(0, 2); // 0=along X, 1=along Y, 2=along Z
      if (axis === 0) {
        const wy = prng.int(1, Math.max(1, N - 2));
        const wz = prng.int(1, Math.max(1, N - 2));
        const sy = visibleOnly ? 0 : prng.int(0, 1);
        const sz = visibleOnly ? 1 : prng.int(0, 1);
        const y0 = sy === 0 ? 0 : N - wy;
        const y1 = sy === 0 ? wy - 1 : N - 1;
        const z0 = sz === 0 ? 0 : N - wz;
        const z1 = sz === 0 ? wz - 1 : N - 1;
        return {
          type: 'L_NOTCH',
          boxes: [{ x0: 0, x1: N - 1, y0, y1, z0, z1 }],
          description: `Full-width L-notch along X (y:${y0}..${y1}, z:${z0}..${z1})`,
        };
      }
      if (axis === 1) {
        const wx = prng.int(1, Math.max(1, N - 2));
        const wz = prng.int(1, Math.max(1, N - 2));
        const sx = visibleOnly ? 1 : prng.int(0, 1);
        const sz = visibleOnly ? 1 : prng.int(0, 1);
        const x0 = sx === 0 ? 0 : N - wx;
        const x1 = sx === 0 ? wx - 1 : N - 1;
        const z0 = sz === 0 ? 0 : N - wz;
        const z1 = sz === 0 ? wz - 1 : N - 1;
        return {
          type: 'L_NOTCH',
          boxes: [{ x0, x1, y0: 0, y1: N - 1, z0, z1 }],
          description: `Full-depth L-notch along Y (x:${x0}..${x1}, z:${z0}..${z1})`,
        };
      }
      const wx = prng.int(1, Math.max(1, N - 2));
      const wy = prng.int(1, Math.max(1, N - 2));
      const sx = visibleOnly ? 1 : prng.int(0, 1);
      const sy = visibleOnly ? 0 : prng.int(0, 1);
      const x0 = sx === 0 ? 0 : N - wx;
      const x1 = sx === 0 ? wx - 1 : N - 1;
      const y0 = sy === 0 ? 0 : N - wy;
      const y1 = sy === 0 ? wy - 1 : N - 1;
      return {
        type: 'L_NOTCH',
        boxes: [{ x0, x1, y0, y1, z0: 0, z1: N - 1 }],
        description: `Full-height L-notch along Z (x:${x0}..${x1}, y:${y0}..${y1})`,
      };
    }

    case 'THROUGH_SLOT': {
      // Milled slot across full width/depth on top, bottom, back, or left face
      const face = prng.int(0, 2);
      if (face === 0) {
        // Channel across Y on top or bottom
        const slotW = prng.int(1, Math.max(1, N - 2));
        const x0 = prng.int(1, N - 1 - slotW);
        const x1 = x0 + slotW - 1;
        const depth = prng.int(1, Math.max(1, N - 2));
        const onBottom = prng.int(0, 1) === 1;
        const z0 = onBottom ? 0 : N - depth;
        const z1 = onBottom ? depth - 1 : N - 1;
        return {
          type: 'THROUGH_SLOT',
          boxes: [{ x0, x1, y0: 0, y1: N - 1, z0, z1 }],
          description: `Through-slot along Y (x:${x0}..${x1}, z:${z0}..${z1})`,
        };
      }
      if (face === 1) {
        // Channel across X on back or front
        const slotW = prng.int(1, Math.max(1, N - 2));
        const z0 = prng.int(1, N - 1 - slotW);
        const z1 = z0 + slotW - 1;
        const depth = prng.int(1, Math.max(1, N - 2));
        const onBack = prng.int(0, 1) === 1;
        const y0 = onBack ? N - depth : 0;
        const y1 = onBack ? N - 1 : depth - 1;
        return {
          type: 'THROUGH_SLOT',
          boxes: [{ x0: 0, x1: N - 1, y0, y1, z0, z1 }],
          description: `Through-slot along X (y:${y0}..${y1}, z:${z0}..${z1})`,
        };
      }
      // Channel across Z on left or back
      const slotW = prng.int(1, Math.max(1, N - 2));
      const y0 = prng.int(1, N - 1 - slotW);
      const y1 = y0 + slotW - 1;
      const depth = prng.int(1, Math.max(1, N - 2));
      const x0 = 0;
      const x1 = depth - 1;
      return {
        type: 'THROUGH_SLOT',
        boxes: [{ x0, x1, y0, y1, z0: 0, z1: N - 1 }],
        description: `Vertical through-slot on left face (x:${x0}..${x1}, y:${y0}..${y1})`,
      };
    }

    case 'REAR_STEP': {
      // Milled on the hidden faces (y=N-1, z=0, or x=0) to create crisp hidden lines
      const mode = prng.int(0, 2);
      const wx = prng.int(1, Math.max(1, N - 2));
      const wy = prng.int(1, Math.max(1, N - 2));
      const wz = prng.int(1, Math.max(1, N - 2));
      if (mode === 0) {
        // Rear-bottom step (hidden in Front and Top)
        const x0 = prng.int(0, N - wx);
        return {
          type: 'REAR_STEP',
          boxes: [{ x0, x1: x0 + wx - 1, y0: N - wy, y1: N - 1, z0: 0, z1: wz - 1 }],
          description: `Rear-bottom step [x:${x0}..${x0 + wx - 1}, y:${N - wy}..${N - 1}, z:0..${wz - 1}]`,
        };
      }
      if (mode === 1) {
        // Left-rear step (hidden in Front and Right-Side)
        const z0 = prng.int(0, N - wz);
        return {
          type: 'REAR_STEP',
          boxes: [{ x0: 0, x1: wx - 1, y0: N - wy, y1: N - 1, z0, z1: z0 + wz - 1 }],
          description: `Left-rear step [x:0..${wx - 1}, y:${N - wy}..${N - 1}, z:${z0}..${z0 + wz - 1}]`,
        };
      }
      // Left-bottom step (hidden in Top and Right-Side)
      const y0 = prng.int(0, N - wy);
      return {
        type: 'REAR_STEP',
        boxes: [{ x0: 0, x1: wx - 1, y0, y1: y0 + wy - 1, z0: 0, z1: wz - 1 }],
        description: `Left-bottom step [x:0..${wx - 1}, y:${y0}..${y0 + wy - 1}, z:0..${wz - 1}]`,
      };
    }

    case 'ASYMMETRIC_CUTOUT': {
      const wx = prng.int(1, Math.max(1, N - 2));
      const wy = prng.int(1, Math.max(1, N - 2));
      const wz = prng.int(1, Math.max(1, N - 2));
      const x0 = prng.int(0, N - wx);
      const y0 = prng.int(0, 1) === 0 ? 0 : N - wy;
      const z0 = prng.int(0, 1) === 0 ? N - wz : 0;
      return {
        type: 'ASYMMETRIC_CUTOUT',
        boxes: [{ x0, x1: x0 + wx - 1, y0, y1: y0 + wy - 1, z0, z1: z0 + wz - 1 }],
        description: `Asymmetric cutout [x:${x0}..${x0 + wx - 1}, y:${y0}..${y0 + wy - 1}, z:${z0}..${z0 + wz - 1}]`,
      };
    }

    case 'BLIND_INTERNAL_POCKET': {
      // Recessed pocket from back (y=N-1), bottom (z=0), or left (x=0), strictly inside lateral walls
      const face = prng.int(0, 2);
      const innerMax = Math.max(1, N - 2);
      if (face === 0) {
        const w = prng.int(1, Math.min(2, innerMax - 1));
        const h = prng.int(1, Math.min(2, innerMax - 1));
        const x0 = prng.int(1, N - 1 - w);
        const z0 = prng.int(1, N - 1 - h);
        const depth = prng.int(2, Math.max(2, N - 2));
        return {
          type: 'BLIND_INTERNAL_POCKET',
          boxes: [{ x0, x1: x0 + w - 1, y0: N - depth, y1: N - 1, z0, z1: z0 + h - 1 }],
          description: `Rear blind pocket [x:${x0}..${x0 + w - 1}, y:${N - depth}..${N - 1}, z:${z0}..${z0 + h - 1}]`,
        };
      }
      if (face === 1) {
        const w = prng.int(1, Math.min(2, innerMax - 1));
        const d = prng.int(1, Math.min(2, innerMax - 1));
        const x0 = prng.int(1, N - 1 - w);
        const y0 = prng.int(1, N - 1 - d);
        const depth = prng.int(2, Math.max(2, N - 2));
        return {
          type: 'BLIND_INTERNAL_POCKET',
          boxes: [{ x0, x1: x0 + w - 1, y0, y1: y0 + d - 1, z0: 0, z1: depth - 1 }],
          description: `Bottom blind pocket [x:${x0}..${x0 + w - 1}, y:${y0}..${y0 + d - 1}, z:0..${depth - 1}]`,
        };
      }
      const d = prng.int(1, Math.min(2, innerMax - 1));
      const h = prng.int(1, Math.min(2, innerMax - 1));
      const y0 = prng.int(1, N - 1 - d);
      const z0 = prng.int(1, N - 1 - h);
      const depth = prng.int(2, Math.max(2, N - 2));
      return {
        type: 'BLIND_INTERNAL_POCKET',
        boxes: [{ x0: 0, x1: depth - 1, y0, y1: y0 + d - 1, z0, z1: z0 + h - 1 }],
        description: `Left blind pocket [x:0..${depth - 1}, y:${y0}..${y0 + d - 1}, z:${z0}..${z0 + h - 1}]`,
      };
    }

    case 'OVERHANG_CUT': {
      // Undercut beneath an overhanging upper flange
      const dir = prng.int(0, 1);
      const h = prng.int(1, Math.max(1, N - 3));
      const d = prng.int(1, Math.max(1, N - 2));
      if (dir === 0) {
        const x0 = prng.int(0, 1);
        const x1 = N - 1 - prng.int(0, 1);
        return {
          type: 'OVERHANG_CUT',
          boxes: [{ x0, x1, y0: 0, y1: d - 1, z0: 0, z1: h - 1 }],
          description: `Front overhang undercut [x:${x0}..${x1}, y:0..${d - 1}, z:0..${h - 1}]`,
        };
      }
      const y0 = prng.int(0, 1);
      const y1 = N - 1 - prng.int(0, 1);
      return {
        type: 'OVERHANG_CUT',
        boxes: [{ x0: N - d, x1: N - 1, y0, y1, z0: 0, z1: h - 1 }],
        description: `Right overhang undercut [x:${N - d}..${N - 1}, y:${y0}..${y1}, z:0..${h - 1}]`,
      };
    }

    case 'THROUGH_BORE': {
      // Rectangular through-bore along X, Y, or Z strictly inside outer walls
      const axis = prng.int(0, 2);
      const maxSpan = Math.max(1, Math.min(2, N - 3));
      const w1 = prng.int(1, maxSpan);
      const w2 = prng.int(1, maxSpan);
      const a0 = prng.int(1, N - 1 - w1);
      const b0 = prng.int(1, N - 1 - w2);
      if (axis === 0) {
        return {
          type: 'THROUGH_BORE',
          boxes: [{ x0: 0, x1: N - 1, y0: a0, y1: a0 + w1 - 1, z0: b0, z1: b0 + w2 - 1 }],
          description: `Through-bore along X (y:${a0}..${a0 + w1 - 1}, z:${b0}..${b0 + w2 - 1})`,
        };
      }
      if (axis === 1) {
        return {
          type: 'THROUGH_BORE',
          boxes: [{ x0: a0, x1: a0 + w1 - 1, y0: 0, y1: N - 1, z0: b0, z1: b0 + w2 - 1 }],
          description: `Through-bore along Y (x:${a0}..${a0 + w1 - 1}, z:${b0}..${b0 + w2 - 1})`,
        };
      }
      return {
        type: 'THROUGH_BORE',
        boxes: [{ x0: a0, x1: a0 + w1 - 1, y0: b0, y1: b0 + w2 - 1, z0: 0, z1: N - 1 }],
        description: `Through-bore along Z (x:${a0}..${a0 + w1 - 1}, y:${b0}..${b0 + w2 - 1})`,
      };
    }

    case 'T_BRIDGE': {
      // Dual opposing undercuts leaving an upper T-cap and central web
      const h = prng.int(1, Math.max(1, N - 3));
      const sideW = prng.int(1, Math.max(1, Math.floor((N - 2) / 2)));
      const alongY = prng.int(0, 1) === 0;
      if (alongY) {
        return {
          type: 'T_BRIDGE',
          boxes: [
            { x0: 0, x1: sideW - 1, y0: 0, y1: N - 1, z0: 0, z1: h - 1 },
            { x0: N - sideW, x1: N - 1, y0: 0, y1: N - 1, z0: 0, z1: h - 1 },
          ],
          description: `T-bridge dual undercuts along Y (flange h:${h}, side w:${sideW})`,
        };
      }
      return {
        type: 'T_BRIDGE',
        boxes: [
          { x0: 0, x1: N - 1, y0: 0, y1: sideW - 1, z0: 0, z1: h - 1 },
          { x0: 0, x1: N - 1, y0: N - sideW, y1: N - 1, z0: 0, z1: h - 1 },
        ],
        description: `T-bridge dual undercuts along X (flange h:${h}, side w:${sideW})`,
      };
    }
  }
}

export interface SolidGenOptions {
  seed: number;
  subNonce?: number;
  tier: DifficultyTier;
  gridN?: GridSize;
  sideAxis?: SideAxisMode;
  requireZeroHiddenLines?: boolean;
}

export function defaultGridForTier(tier: DifficultyTier): GridSize {
  if (tier === 1) return 3;
  if (tier === 2) return 4;
  return 5;
}

/**
 * Module 1: Deterministic Machinable CNC Feature Solid Generator.
 * Enforces:
 *  - Single 6-connected component (BFS)
 *  - Normalized 6-face bounding-box contact
 *  - Tier-specific CNC feature palette and hidden-line count envelopes
 */
export function generateMachinableSolid(options: SolidGenOptions): GeneratedSolid {
  const {
    seed,
    subNonce = 0,
    tier,
    gridN = defaultGridForTier(tier),
    sideAxis = 'RIGHT',
    requireZeroHiddenLines = false,
  } = options;

  const featurePool: CncFeatureType[] =
    tier === 1
      ? ['CORNER_STEP', 'L_NOTCH']
      : tier === 2
        ? ['THROUGH_SLOT', 'REAR_STEP', 'ASYMMETRIC_CUTOUT', 'CORNER_STEP']
        : ['BLIND_INTERNAL_POCKET', 'OVERHANG_CUT', 'THROUGH_BORE', 'T_BRIDGE', 'REAR_STEP'];

  const [minFeatures, maxFeatures] =
    tier === 1 ? [1, 2] : tier === 2 ? [2, 3] : [3, 4];

  const [minHidden, maxHidden] = requireZeroHiddenLines
    ? [0, 0]
    : tier === 1
      ? [0, 2]
      : tier === 2
        ? [2, 4]
        : [4, 999];

  const maxAttempts = 240;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const prng = new SeededPrng(seed, subNonce * 1009 + tier * 97 + attempt * 31 + (requireZeroHiddenLines ? 777 : 0));
    const V = createSolidBillet(gridN);
    const targetCount = prng.int(minFeatures, maxFeatures);
    const appliedFeatures: CncFeatureRecord[] = [];

    // Ensure Tier 2 includes at least one hidden-line generator, Tier 3 includes at least two rich features
    const plannedTypes: CncFeatureType[] = [];
    if (tier === 2 && !requireZeroHiddenLines) {
      plannedTypes.push(prng.pick(['REAR_STEP', 'THROUGH_SLOT'] as const));
    } else if (tier === 3 && !requireZeroHiddenLines) {
      plannedTypes.push(prng.pick(['BLIND_INTERNAL_POCKET', 'THROUGH_BORE', 'T_BRIDGE'] as const));
      plannedTypes.push(prng.pick(['OVERHANG_CUT', 'BLIND_INTERNAL_POCKET', 'REAR_STEP'] as const));
    }
    while (plannedTypes.length < targetCount) {
      plannedTypes.push(prng.pick(featurePool));
    }

    for (const fType of plannedTypes) {
      // Try up to 10 parameterizations for this CNC feature
      for (let fTry = 0; fTry < 10; fTry++) {
        const candidateV = cloneVoxels(V);
        const carve = sampleCncFeature(prng, gridN, fType, requireZeroHiddenLines);
        let removed = 0;
        let minX: number = gridN;
        let maxX = -1;
        let minY: number = gridN;
        let maxY = -1;
        let minZ: number = gridN;
        let maxZ = -1;

        for (const box of carve.boxes) {
          removed += carveBox(candidateV, box.x0, box.x1, box.y0, box.y1, box.z0, box.z1);
          minX = Math.min(minX, box.x0);
          maxX = Math.max(maxX, box.x1);
          minY = Math.min(minY, box.y0);
          maxY = Math.max(maxY, box.y1);
          minZ = Math.min(minZ, box.z0);
          maxZ = Math.max(maxZ, box.z1);
        }

        if (removed === 0) continue;
        if (!touchesAllSixFaces(candidateV)) continue;
        if (!isSingleConnectedComponent(candidateV)) continue;

        // Commit valid CNC carve
        for (let x = 0; x < gridN; x++) {
          for (let y = 0; y < gridN; y++) {
            for (let z = 0; z < gridN; z++) {
              V[x][y][z] = candidateV[x][y][z];
            }
          }
        }
        appliedFeatures.push({
          type: carve.type,
          bounds: { x0: minX, x1: maxX, y0: minY, y1: maxY, z0: minZ, z1: maxZ },
          voxelsRemoved: removed,
          description: carve.description,
        });
        break;
      }
    }

    if (appliedFeatures.length < minFeatures) continue;
    const solidCount = countSolidVoxels(V);
    if (solidCount === gridN * gridN * gridN) continue;
    if (!touchesAllSixFaces(V) || !isSingleConnectedComponent(V)) continue;

    // Independent forward projection to verify exact hidden line counts
    const proj = projectSolid(V, sideAxis);
    const hiddenStats = countHiddenLineStats(proj);

    if (requireZeroHiddenLines && hiddenStats.dashedUnitEdges !== 0) continue;
    if (
      hiddenStats.hiddenLineSegments < minHidden ||
      hiddenStats.hiddenLineSegments > maxHidden
    ) {
      continue;
    }

    return {
      gridN,
      tier,
      seed,
      subNonce,
      voxels: V,
      solidVoxelCount: solidCount,
      features: appliedFeatures,
      sha256: hashVoxelGrid(V),
      hiddenLineSegments: hiddenStats.hiddenLineSegments,
      dashedUnitEdges: hiddenStats.dashedUnitEdges,
      invariants: {
        singleConnectedComponent: true,
        touchesAllSixFaces: true,
      },
    };
  }

  throw new Error(
    `Failed to generate machinable CNC solid for seed=${seed}, subNonce=${subNonce}, tier=${tier}, gridN=${gridN}`
  );
}
