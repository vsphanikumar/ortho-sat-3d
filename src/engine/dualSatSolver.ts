import type {
  ConflictingRay,
  EdgeOrientation,
  EdgeRef,
  EdgeState,
  GlobalSatResult,
  GridSize,
  LocalSatResult,
  MusExtractionResult,
  RegimeClassificationResult,
  SatStatus,
  SideAxisMode,
  ViewEdgeMatrix,
  ViewKey,
  VoxelGrid,
} from './types.ts';

/**
 * Module 3: Dual-SAT Exact Projection Solver & MUS Extractor.
 * Completely independent of forwardProjector.ts.
 *
 * Optimizations:
 *  1. Visual-Hull Flood-Fill Pre-Pruning from exterior air border
 *  2. BLANK-edge Union-Find Equivalence-Class Compression
 *  3. Exact ASME Y14.3 SOLID/DASHED Unit Propagation + Backtracking with Undo Trail
 *  4. Sound Lazy 6-Connectivity Cut Clauses with 400ms safety timeout
 */

const DEFAULT_TIMEOUT_MS = 400;

interface InternalEdgeConstraint {
  id: number;
  view: ViewKey;
  orientation: EdgeOrientation;
  r: number;
  c: number;
  state: EdgeState;
  /** Voxel indices along depth t=0..N-1; -1 denotes exterior air (constant 0) */
  col1: Int32Array;
  col2: Int32Array;
}

interface CutLiteral {
  varId: number; // dense var index in [0..numVars-1]
  sign: 0 | 1;   // satisfied when val[varId] === sign
}

interface CompiledConstraint {
  state: 'SOLID' | 'DASHED';
  col1: Int32Array; // dense var index, or -1 for constant 0
  col2: Int32Array; // dense var index, or -1 for constant 0
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function solverMapRayVoxel(
  N: number,
  view: ViewKey,
  col: number,
  row: number,
  t: number,
  sideAxis: SideAxisMode
): [number, number, number] {
  if (view === 'FRONT') {
    return [col, t, N - 1 - row];
  }
  if (view === 'TOP') {
    return [col, N - 1 - row, N - 1 - t];
  }
  if (sideAxis === 'RIGHT') {
    return [N - 1 - t, col, N - 1 - row];
  }
  return [t, N - 1 - col, N - 1 - row];
}

function voxelIndex(N: number, x: number, y: number, z: number): number {
  return (x * N + y) * N + z;
}

function buildColumnVoxelIds(
  N: number,
  view: ViewKey,
  col: number,
  row: number,
  sideAxis: SideAxisMode
): Int32Array {
  const arr = new Int32Array(N);
  if (col < 0 || col >= N || row < 0 || row >= N) {
    arr.fill(-1);
    return arr;
  }
  for (let t = 0; t < N; t++) {
    const [x, y, z] = solverMapRayVoxel(N, view, col, row, t, sideAxis);
    arr[t] = voxelIndex(N, x, y, z);
  }
  return arr;
}

function extractViewConstraints(
  matrix: ViewEdgeMatrix,
  view: ViewKey,
  sideAxis: SideAxisMode,
  startId: number
): InternalEdgeConstraint[] {
  const N = matrix.gridN;
  const out: InternalEdgeConstraint[] = [];
  let id = startId;

  for (let r = 0; r <= N; r++) {
    for (let c = 0; c < N; c++) {
      out.push({
        id: id++,
        view,
        orientation: 'H',
        r,
        c,
        state: matrix.hEdges[r][c],
        col1: buildColumnVoxelIds(N, view, c, r - 1, sideAxis),
        col2: buildColumnVoxelIds(N, view, c, r, sideAxis),
      });
    }
  }

  for (let r = 0; r < N; r++) {
    for (let c = 0; c <= N; c++) {
      out.push({
        id: id++,
        view,
        orientation: 'V',
        r,
        c,
        state: matrix.vEdges[r][c],
        col1: buildColumnVoxelIds(N, view, c - 1, r, sideAxis),
        col2: buildColumnVoxelIds(N, view, c, r, sideAxis),
      });
    }
  }

  return out;
}

/**
 * Optimization 1: Visual-Hull Flood-Fill Pre-Pruning.
 * For each active view, flood-fill inward from the exterior air border across explicitly
 * constrained BLANK edges. Any reached column MUST be empty (d(c) = Infinity).
 * If any DASHED edge borders an empty column (including exterior air), UNSAT is immediate.
 */
function runVisualHullFloodFill(
  N: number,
  constraints: InternalEdgeConstraint[],
  sideAxis: SideAxisMode
): { unsat: boolean; fixedZero: Uint8Array; fixedCount: number } {
  const totalVoxels = N * N * N;
  const fixedZero = new Uint8Array(totalVoxels);

  // Organize constraints by view into quick lookup grids (null = unconstrained/deleted)
  const views: ViewKey[] = ['FRONT', 'TOP', 'SIDE'];
  const hMap: Record<ViewKey, (EdgeState | null)[][]> = {
    FRONT: Array.from({ length: N + 1 }, () => new Array(N).fill(null)),
    TOP: Array.from({ length: N + 1 }, () => new Array(N).fill(null)),
    SIDE: Array.from({ length: N + 1 }, () => new Array(N).fill(null)),
  };
  const vMap: Record<ViewKey, (EdgeState | null)[][]> = {
    FRONT: Array.from({ length: N }, () => new Array(N + 1).fill(null)),
    TOP: Array.from({ length: N }, () => new Array(N + 1).fill(null)),
    SIDE: Array.from({ length: N }, () => new Array(N + 1).fill(null)),
  };
  const activeViewSet = new Set<ViewKey>();

  for (const con of constraints) {
    activeViewSet.add(con.view);
    if (con.orientation === 'H') {
      hMap[con.view][con.r][con.c] = con.state;
    } else {
      vMap[con.view][con.r][con.c] = con.state;
    }
  }

  for (const view of views) {
    if (!activeViewSet.has(view)) continue;
    const h = hMap[view];
    const v = vMap[view];
    const emptyCol = new Uint8Array(N * N); // row * N + col
    const queue: Array<[number, number]> = [];

    // Seed from exterior air border
    for (let c = 0; c < N; c++) {
      // Top border (r=0)
      if (h[0][c] === 'DASHED') return { unsat: true, fixedZero, fixedCount: 0 };
      if (h[0][c] === 'BLANK' && !emptyCol[0 * N + c]) {
        emptyCol[0 * N + c] = 1;
        queue.push([0, c]);
      }
      // Bottom border (r=N)
      if (h[N][c] === 'DASHED') return { unsat: true, fixedZero, fixedCount: 0 };
      if (h[N][c] === 'BLANK' && !emptyCol[(N - 1) * N + c]) {
        emptyCol[(N - 1) * N + c] = 1;
        queue.push([N - 1, c]);
      }
    }
    for (let r = 0; r < N; r++) {
      // Left border (c=0)
      if (v[r][0] === 'DASHED') return { unsat: true, fixedZero, fixedCount: 0 };
      if (v[r][0] === 'BLANK' && !emptyCol[r * N + 0]) {
        emptyCol[r * N + 0] = 1;
        queue.push([r, 0]);
      }
      // Right border (c=N)
      if (v[r][N] === 'DASHED') return { unsat: true, fixedZero, fixedCount: 0 };
      if (v[r][N] === 'BLANK' && !emptyCol[r * N + (N - 1)]) {
        emptyCol[r * N + (N - 1)] = 1;
        queue.push([r, N - 1]);
      }
    }

    let head = 0;
    while (head < queue.length) {
      const [r, c] = queue[head++];
      // Up edge: h[r][c] -> neighbor (r-1, c)
      if (r > 0) {
        const st = h[r][c];
        if (st === 'DASHED') return { unsat: true, fixedZero, fixedCount: 0 };
        if (st === 'BLANK' && !emptyCol[(r - 1) * N + c]) {
          emptyCol[(r - 1) * N + c] = 1;
          queue.push([r - 1, c]);
        }
      }
      // Down edge: h[r+1][c] -> neighbor (r+1, c)
      if (r < N - 1) {
        const st = h[r + 1][c];
        if (st === 'DASHED') return { unsat: true, fixedZero, fixedCount: 0 };
        if (st === 'BLANK' && !emptyCol[(r + 1) * N + c]) {
          emptyCol[(r + 1) * N + c] = 1;
          queue.push([r + 1, c]);
        }
      }
      // Left edge: v[r][c] -> neighbor (r, c-1)
      if (c > 0) {
        const st = v[r][c];
        if (st === 'DASHED') return { unsat: true, fixedZero, fixedCount: 0 };
        if (st === 'BLANK' && !emptyCol[r * N + (c - 1)]) {
          emptyCol[r * N + (c - 1)] = 1;
          queue.push([r, c - 1]);
        }
      }
      // Right edge: v[r][c+1] -> neighbor (r, c+1)
      if (c < N - 1) {
        const st = v[r][c + 1];
        if (st === 'DASHED') return { unsat: true, fixedZero, fixedCount: 0 };
        if (st === 'BLANK' && !emptyCol[r * N + (c + 1)]) {
          emptyCol[r * N + (c + 1)] = 1;
          queue.push([r, c + 1]);
        }
      }
    }

    // Fix all voxels along empty columns to 0
    for (let r = 0; r < N; r++) {
      for (let c = 0; c < N; c++) {
        if (!emptyCol[r * N + c]) continue;
        for (let t = 0; t < N; t++) {
          const [x, y, z] = solverMapRayVoxel(N, view, c, r, t, sideAxis);
          fixedZero[voxelIndex(N, x, y, z)] = 1;
        }
      }
    }
  }

  let fixedCount = 0;
  for (let i = 0; i < totalVoxels; i++) {
    if (fixedZero[i]) fixedCount++;
  }
  return { unsat: false, fixedZero, fixedCount };
}

function find6ConnectedComponents(V: VoxelGrid): Array<Array<[number, number, number]>> {
  const N = V.length;
  const visited = new Uint8Array(N * N * N);
  const comps: Array<Array<[number, number, number]>> = [];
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
        const idx = voxelIndex(N, x, y, z);
        if (visited[idx]) continue;
        const comp: Array<[number, number, number]> = [];
        const q: Array<[number, number, number]> = [[x, y, z]];
        visited[idx] = 1;
        let head = 0;
        while (head < q.length) {
          const [cx, cy, cz] = q[head++];
          comp.push([cx, cy, cz]);
          for (const [dx, dy, dz] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            const nz = cz + dz;
            if (nx < 0 || nx >= N || ny < 0 || ny >= N || nz < 0 || nz >= N) continue;
            if (V[nx][ny][nz] !== 1) continue;
            const nIdx = voxelIndex(N, nx, ny, nz);
            if (!visited[nIdx]) {
              visited[nIdx] = 1;
              q.push([nx, ny, nz]);
            }
          }
        }
        comps.push(comp);
      }
    }
  }
  return comps;
}

interface CoreSolveResult {
  status: SatStatus;
  witnessV?: VoxelGrid;
  solveMs: number;
  lazyCutIterations: number;
  propagatedFixedVoxels: number;
  equivalenceClasses: number;
}

/**
 * Core Exact Solver over an arbitrary subset of orthographic edge constraints.
 */
function solveEdgeConstraints(
  N: GridSize,
  constraints: InternalEdgeConstraint[],
  sideAxis: SideAxisMode,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  requireConnectivity: boolean = true,
  blockedWitnesses: VoxelGrid[] = []
): CoreSolveResult {
  const start = nowMs();
  const totalVoxels = N * N * N;

  // Step 1: Visual-Hull Flood-Fill Pre-Pruning
  const hull = runVisualHullFloodFill(N, constraints, sideAxis);
  if (hull.unsat) {
    return {
      status: 'UNSAT',
      solveMs: nowMs() - start,
      lazyCutIterations: 0,
      propagatedFixedVoxels: hull.fixedCount,
      equivalenceClasses: 0,
    };
  }

  // Step 2: Union-Find Compression over BLANK edges + Visual-Hull zeros
  const ZERO_NODE = totalVoxels;
  const parent = new Int32Array(totalVoxels + 1);
  for (let i = 0; i <= totalVoxels; i++) parent[i] = i;

  const find = (a: number): number => {
    let r = a;
    while (parent[r] !== r) r = parent[r];
    let curr = a;
    while (parent[curr] !== r) {
      const next = parent[curr];
      parent[curr] = r;
      curr = next;
    }
    return r;
  };

  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra === ZERO_NODE) {
      parent[rb] = ZERO_NODE;
    } else if (rb === ZERO_NODE) {
      parent[ra] = ZERO_NODE;
    } else if (ra < rb) {
      parent[rb] = ra;
    } else {
      parent[ra] = rb;
    }
  };

  for (let i = 0; i < totalVoxels; i++) {
    if (hull.fixedZero[i]) {
      union(i, ZERO_NODE);
    }
  }

  for (const con of constraints) {
    if (con.state !== 'BLANK') continue;
    for (let t = 0; t < N; t++) {
      const u = con.col1[t] === -1 ? ZERO_NODE : con.col1[t];
      const v = con.col2[t] === -1 ? ZERO_NODE : con.col2[t];
      union(u, v);
    }
  }

  const zeroRoot = find(ZERO_NODE);
  const rootToVar = new Int32Array(totalVoxels + 1).fill(-1);
  let numVars = 0;
  let propagatedFixedVoxels = 0;
  const voxelToVar = new Int32Array(totalVoxels);

  for (let i = 0; i < totalVoxels; i++) {
    const r = find(i);
    if (r === zeroRoot) {
      voxelToVar[i] = -1;
      propagatedFixedVoxels++;
    } else {
      if (rootToVar[r] === -1) {
        rootToVar[r] = numVars++;
      }
      voxelToVar[i] = rootToVar[r];
    }
  }

  // Compile remaining SOLID and DASHED constraints onto compressed variables
  const compiled: CompiledConstraint[] = [];
  const varDegree = new Int32Array(numVars);

  for (const con of constraints) {
    if (con.state === 'BLANK') continue;
    const c1 = new Int32Array(N);
    const c2 = new Int32Array(N);
    let identicalCols = true;

    for (let t = 0; t < N; t++) {
      const v1 = con.col1[t] === -1 ? -1 : voxelToVar[con.col1[t]];
      const v2 = con.col2[t] === -1 ? -1 : voxelToVar[con.col2[t]];
      c1[t] = v1;
      c2[t] = v2;
      if (v1 !== v2) identicalCols = false;
      if (v1 >= 0) varDegree[v1]++;
      if (v2 >= 0) varDegree[v2]++;
    }

    // Both SOLID and DASHED require at least one depth t where c1[t] !== c2[t]
    if (identicalCols) {
      return {
        status: 'UNSAT',
        solveMs: nowMs() - start,
        lazyCutIterations: 0,
        propagatedFixedVoxels,
        equivalenceClasses: numVars,
      };
    }

    compiled.push({ state: con.state, col1: c1, col2: c2 });
  }

  // Must be non-empty (at least one voxel = 1) for a valid 6-connected solid
  if (numVars === 0) {
    return {
      status: 'UNSAT',
      solveMs: nowMs() - start,
      lazyCutIterations: 0,
      propagatedFixedVoxels,
      equivalenceClasses: 0,
    };
  }

  // Lazy connectivity cut clauses + optional witness blocking clauses
  const cutClauses: CutLiteral[][] = [];
  // Require at least one surviving equivalence class to be 1 (non-empty solid)
  if (requireConnectivity) {
    const nonEmptyClause: CutLiteral[] = [];
    for (let v = 0; v < numVars; v++) {
      nonEmptyClause.push({ varId: v, sign: 1 });
    }
    cutClauses.push(nonEmptyClause);
  }

  // Exact witness blocking clauses for model-counting (SAT = 1 vs SAT >= 2)
  if (blockedWitnesses.length > 0) {
    for (const W of blockedWitnesses) {
      const classBit = new Int8Array(numVars).fill(-1);
      let witnessConsistentWithCompression = true;
      for (let x = 0; x < N && witnessConsistentWithCompression; x++) {
        for (let y = 0; y < N && witnessConsistentWithCompression; y++) {
          for (let z = 0; z < N; z++) {
            const bit = W[x][y][z] ? 1 : 0;
            const vId = voxelToVar[voxelIndex(N, x, y, z)];
            if (vId === -1) {
              if (bit !== 0) {
                witnessConsistentWithCompression = false;
                break;
              }
            } else if (classBit[vId] === -1) {
              classBit[vId] = bit;
            } else if (classBit[vId] !== bit) {
              witnessConsistentWithCompression = false;
              break;
            }
          }
        }
      }
      if (!witnessConsistentWithCompression) continue;

      const blockClause: CutLiteral[] = [];
      for (let v = 0; v < numVars; v++) {
        if (classBit[v] !== -1) {
          blockClause.push({ varId: v, sign: (1 - classBit[v]) as 0 | 1 });
        }
      }
      if (blockClause.length === 0) {
        return {
          status: 'UNSAT',
          solveMs: nowMs() - start,
          lazyCutIterations: 0,
          propagatedFixedVoxels,
          equivalenceClasses: numVars,
        };
      }
      cutClauses.push(blockClause);
    }
  }

  // Reusable backtracking state
  const val = new Int8Array(numVars);
  const trail = new Int32Array(numVars);
  let trailLen = 0;
  let timedOut = false;
  let nodeCounter = 0;

  const getVal = (vId: number): number => (vId === -1 ? 0 : val[vId]);

  const assign = (vId: number, bit: 0 | 1): boolean => {
    if (vId === -1) return bit === 0;
    const cur = val[vId];
    if (cur !== -1) return cur === bit;
    val[vId] = bit;
    trail[trailLen++] = vId;
    return true;
  };

  const undoTo = (mark: number) => {
    while (trailLen > mark) {
      const vId = trail[--trailLen];
      val[vId] = -1;
    }
  };

  const propagate = (): boolean => {
    let changed = true;
    while (changed) {
      changed = false;
      const beforeTrail = trailLen;

      // 1. Propagate SOLID and DASHED edge constraints
      for (let i = 0; i < compiled.length; i++) {
        const con = compiled[i];
        const c1 = con.col1;
        const c2 = con.col2;

        let firstOne1: number = N;
        let firstNZ1: number = N;
        let firstOne2: number = N;
        let firstNZ2: number = N;

        for (let t = 0; t < N; t++) {
          const a = getVal(c1[t]);
          if (a !== 0 && firstNZ1 === N) firstNZ1 = t;
          if (a === 1 && firstOne1 === N) firstOne1 = t;

          const b = getVal(c2[t]);
          if (b !== 0 && firstNZ2 === N) firstNZ2 = t;
          if (b === 1 && firstOne2 === N) firstOne2 = t;
        }

        if (con.state === 'DASHED') {
          // Requires d(c1) === d(c2) <= N-2 AND exists t > d with c1[t] !== c2[t]
          const minD = firstNZ1 > firstNZ2 ? firstNZ1 : firstNZ2;
          let maxD = firstOne1 < firstOne2 ? firstOne1 : firstOne2;
          if (maxD > N - 2) maxD = N - 2;

          if (minD > maxD) return false;

          // All t < minD must be 0 in both columns
          for (let t = 0; t < minD; t++) {
            if (!assign(c1[t], 0)) return false;
            if (!assign(c2[t], 0)) return false;
          }

          if (minD === maxD) {
            // Exact front depth is determined at minD -> both must be 1
            if (!assign(c1[minD], 1)) return false;
            if (!assign(c2[minD], 1)) return false;

            // Hidden difference must exist at some t > minD
            let confirmedDiff = false;
            let possibleDiffCount = 0;
            let lastDiffT = -1;

            for (let t = minD + 1; t < N; t++) {
              if (c1[t] === c2[t]) continue;
              const a = getVal(c1[t]);
              const b = getVal(c2[t]);
              if (a !== -1 && b !== -1) {
                if (a !== b) {
                  confirmedDiff = true;
                  break;
                }
              } else {
                possibleDiffCount++;
                lastDiffT = t;
              }
            }

            if (!confirmedDiff) {
              if (possibleDiffCount === 0) return false;
              if (possibleDiffCount === 1) {
                const a = getVal(c1[lastDiffT]);
                const b = getVal(c2[lastDiffT]);
                if (a !== -1 && b === -1) {
                  if (!assign(c2[lastDiffT], (1 - a) as 0 | 1)) return false;
                } else if (b !== -1 && a === -1) {
                  if (!assign(c1[lastDiffT], (1 - b) as 0 | 1)) return false;
                }
              }
            }
          } else {
            // Verify at least one t > minD can still differ
            let canDiff = false;
            for (let t = minD + 1; t < N; t++) {
              if (c1[t] === c2[t]) continue;
              const a = getVal(c1[t]);
              const b = getVal(c2[t]);
              if (a === -1 || b === -1 || a !== b) {
                canDiff = true;
                break;
              }
            }
            if (!canDiff) return false;
          }
        } else {
          // SOLID: requires d(c1) !== d(c2)
          const d1Fixed = firstOne1 === firstNZ1;
          const d2Fixed = firstOne2 === firstNZ2;

          if (d1Fixed && d2Fixed) {
            if (firstOne1 === firstOne2) return false;
          } else if (d1Fixed) {
            const d1 = firstOne1;
            if (d1 === N) {
              // c1 is empty => c2 must have at least one 1
              if (firstOne2 === N) {
                let unassignedCount = 0;
                let lastUnassigned = -1;
                for (let t = 0; t < N; t++) {
                  if (getVal(c2[t]) === -1) {
                    unassignedCount++;
                    lastUnassigned = t;
                  }
                }
                if (unassignedCount === 0) return false;
                if (unassignedCount === 1) {
                  if (!assign(c2[lastUnassigned], 1)) return false;
                }
              }
            } else if (firstOne2 > d1 && firstNZ2 === d1) {
              // c2[0..d1-1] are all 0 => c2[d1] cannot be 1 (else d2 === d1)
              if (!assign(c2[d1], 0)) return false;
            }
          } else if (d2Fixed) {
            const d2 = firstOne2;
            if (d2 === N) {
              if (firstOne1 === N) {
                let unassignedCount = 0;
                let lastUnassigned = -1;
                for (let t = 0; t < N; t++) {
                  if (getVal(c1[t]) === -1) {
                    unassignedCount++;
                    lastUnassigned = t;
                  }
                }
                if (unassignedCount === 0) return false;
                if (unassignedCount === 1) {
                  if (!assign(c1[lastUnassigned], 1)) return false;
                }
              }
            } else if (firstOne1 > d2 && firstNZ1 === d2) {
              if (!assign(c1[d2], 0)) return false;
            }
          }
        }
      }

      // 2. Propagate Lazy Connectivity Cut Clauses
      for (let i = 0; i < cutClauses.length; i++) {
        const clause = cutClauses[i];
        let satisfied = false;
        let unassignedCount = 0;
        let unitLit: CutLiteral | null = null;

        for (let j = 0; j < clause.length; j++) {
          const lit = clause[j];
          const v = val[lit.varId];
          if (v === lit.sign) {
            satisfied = true;
            break;
          }
          if (v === -1) {
            unassignedCount++;
            unitLit = lit;
          }
        }

        if (!satisfied) {
          if (unassignedCount === 0) return false;
          if (unassignedCount === 1 && unitLit !== null) {
            if (!assign(unitLit.varId, unitLit.sign)) return false;
          }
        }
      }

      if (trailLen > beforeTrail) {
        changed = true;
      }
    }
    return true;
  };

  /**
   * Pick next unassigned variable using constraint-urgency + degree heuristic.
   * Prioritizes earliest unresolved depth slots of active SOLID/DASHED constraints.
   */
  const pickBranchVar = (): number => {
    let bestVar = -1;
    let bestScore = -1;

    // Score variables participating in unresolved constraints (earlier depth t = higher priority)
    for (let i = 0; i < compiled.length; i++) {
      const con = compiled[i];
      for (let t = 0; t < N; t++) {
        const v1 = con.col1[t];
        if (v1 >= 0 && val[v1] === -1) {
          const score = (N - t) * 1000 + varDegree[v1] * 4 + (con.state === 'DASHED' ? 200 : 0);
          if (score > bestScore) {
            bestScore = score;
            bestVar = v1;
          }
        }
        const v2 = con.col2[t];
        if (v2 >= 0 && val[v2] === -1) {
          const score = (N - t) * 1000 + varDegree[v2] * 4 + (con.state === 'DASHED' ? 200 : 0);
          if (score > bestScore) {
            bestScore = score;
            bestVar = v2;
          }
        }
      }
    }

    if (bestVar !== -1) return bestVar;

    for (let v = 0; v < numVars; v++) {
      if (val[v] === -1) return v;
    }
    return -1;
  };

  const search = (): boolean => {
    nodeCounter++;
    if ((nodeCounter & 255) === 0 && nowMs() - start > timeoutMs) {
      timedOut = true;
      return false;
    }

    if (!propagate()) return false;

    const nextVar = pickBranchVar();
    if (nextVar === -1) {
      return true;
    }

    const mark = trailLen;
    // Try 1 first (tends to keep 3D solids fuller and connected faster)
    if (assign(nextVar, 1) && search()) {
      return true;
    }
    undoTo(mark);
    if (timedOut) return false;

    if (assign(nextVar, 0) && search()) {
      return true;
    }
    undoTo(mark);
    return false;
  };

  const reconstructGrid = (): VoxelGrid => {
    const V: VoxelGrid = Array.from({ length: N }, () =>
      Array.from({ length: N }, () => Array.from({ length: N }, () => 0))
    );
    for (let x = 0; x < N; x++) {
      for (let y = 0; y < N; y++) {
        for (let z = 0; z < N; z++) {
          const varId = voxelToVar[voxelIndex(N, x, y, z)];
          V[x][y][z] = varId >= 0 && val[varId] === 1 ? 1 : 0;
        }
      }
    }
    return V;
  };

  // Optimization 2: Lazy 6-Connectivity Cut Loop
  let lazyCutIterations = 0;
  const dirs = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];

  while (true) {
    if (nowMs() - start > timeoutMs) {
      return {
        status: 'TIMEOUT',
        solveMs: nowMs() - start,
        lazyCutIterations,
        propagatedFixedVoxels,
        equivalenceClasses: numVars,
      };
    }

    val.fill(-1);
    trailLen = 0;
    timedOut = false;

    const feasible = search();
    if (timedOut) {
      return {
        status: 'TIMEOUT',
        solveMs: nowMs() - start,
        lazyCutIterations,
        propagatedFixedVoxels,
        equivalenceClasses: numVars,
      };
    }

    if (!feasible) {
      return {
        status: 'UNSAT',
        solveMs: nowMs() - start,
        lazyCutIterations,
        propagatedFixedVoxels,
        equivalenceClasses: numVars,
      };
    }

    const witnessV = reconstructGrid();
    if (!requireConnectivity) {
      return {
        status: 'SAT',
        witnessV,
        solveMs: nowMs() - start,
        lazyCutIterations,
        propagatedFixedVoxels,
        equivalenceClasses: numVars,
      };
    }

    const comps = find6ConnectedComponents(witnessV);
    if (comps.length === 1) {
      return {
        status: 'SAT',
        witnessV,
        solveMs: nowMs() - start,
        lazyCutIterations,
        propagatedFixedVoxels,
        equivalenceClasses: numVars,
      };
    }

    if (comps.length === 0) {
      return {
        status: 'UNSAT',
        solveMs: nowMs() - start,
        lazyCutIterations,
        propagatedFixedVoxels,
        equivalenceClasses: numVars,
      };
    }

    // Add sound lazy connectivity cut clauses separating each smaller component from the largest
    lazyCutIterations++;
    comps.sort((a, b) => a.length - b.length);
    const largest = comps[comps.length - 1];
    const [bx, by, bz] = largest[0];
    const bVar = voxelToVar[voxelIndex(N, bx, by, bz)];

    for (let ci = 0; ci < comps.length - 1; ci++) {
      const comp = comps[ci];
      const compSet = new Uint8Array(totalVoxels);
      for (const [cx, cy, cz] of comp) {
        compSet[voxelIndex(N, cx, cy, cz)] = 1;
      }

      const [ax, ay, az] = comp[0];
      const aVar = voxelToVar[voxelIndex(N, ax, ay, az)];

      // Boundary B(comp): 6-neighbors outside comp (all currently 0 in witnessV)
      const bridgeVars = new Set<number>();
      for (const [cx, cy, cz] of comp) {
        for (const [dx, dy, dz] of dirs) {
          const nx = cx + dx;
          const ny = cy + dy;
          const nz = cz + dz;
          if (nx < 0 || nx >= N || ny < 0 || ny >= N || nz < 0 || nz >= N) continue;
          const nIdx = voxelIndex(N, nx, ny, nz);
          if (compSet[nIdx]) continue;
          const bId = voxelToVar[nIdx];
          if (bId >= 0) {
            bridgeVars.add(bId);
          }
        }
      }

      // Sound clause: (!aVar) OR (!bVar) OR (OR_{u in B(comp)} u)
      const clause: CutLiteral[] = [];
      if (aVar >= 0) clause.push({ varId: aVar, sign: 0 });
      if (bVar >= 0 && bVar !== aVar) clause.push({ varId: bVar, sign: 0 });
      for (const u of bridgeVars) {
        if (u !== aVar && u !== bVar) {
          clause.push({ varId: u, sign: 1 });
        }
      }
      cutClauses.push(clause);
    }
  }
}

/**
 * Certification Function 1: Global-SAT across 3 orthographic views (or 2 views when PR is null for Rung 1).
 */
export function checkGlobalSat(
  PF: ViewEdgeMatrix,
  PT: ViewEdgeMatrix,
  PR: ViewEdgeMatrix | null,
  sideAxis: SideAxisMode = 'RIGHT',
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): GlobalSatResult {
  const N = PF.gridN;
  const constraints: InternalEdgeConstraint[] = [];
  constraints.push(...extractViewConstraints(PF, 'FRONT', sideAxis, 0));
  constraints.push(...extractViewConstraints(PT, 'TOP', sideAxis, constraints.length));
  if (PR !== null) {
    constraints.push(...extractViewConstraints(PR, 'SIDE', sideAxis, constraints.length));
  }

  return solveEdgeConstraints(N, constraints, sideAxis, timeoutMs, true);
}

/**
 * Certification Function 2: Local-SAT on a single 2D orthographic view.
 * Proves a single 2D view independently admits at least one valid 6-connected 3D solid.
 */
export function checkLocalSat(
  singleViewEdges: ViewEdgeMatrix,
  axis: ViewKey,
  sideAxis: SideAxisMode = 'RIGHT',
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): LocalSatResult {
  const constraints = extractViewConstraints(singleViewEdges, axis, sideAxis, 0);
  const res = solveEdgeConstraints(singleViewEdges.gridN, constraints, sideAxis, timeoutMs, true);
  return {
    axis,
    sideAxis,
    status: res.status,
    witnessV: res.witnessV,
    solveMs: res.solveMs,
  };
}

/**
 * Certification Function 2B: Three-Regime Exact Model-Counting Classifier.
 * Uses a sound blocking clause over compressed equivalence variables to formally distinguish:
 *  - UNSAT (0 valid 6-connected 3D solids)
 *  - UNIQUE (SAT = 1: blocking witness1 makes the system UNSAT)
 *  - AMBIGUOUS (SAT >= 2: blocking witness1 yields a distinct 6-connected witness2)
 */
export function classifySolutionRegime(
  PF: ViewEdgeMatrix,
  PT: ViewEdgeMatrix,
  PR: ViewEdgeMatrix,
  sideAxis: SideAxisMode = 'RIGHT',
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): RegimeClassificationResult {
  const start = nowMs();
  const N = PF.gridN;
  const constraints: InternalEdgeConstraint[] = [
    ...extractViewConstraints(PF, 'FRONT', sideAxis, 0),
    ...extractViewConstraints(PT, 'TOP', sideAxis, 2 * N * (N + 1)),
    ...extractViewConstraints(PR, 'SIDE', sideAxis, 4 * N * (N + 1)),
  ];

  const firstSat = solveEdgeConstraints(N, constraints, sideAxis, timeoutMs, true);
  if (firstSat.status === 'UNSAT') {
    return {
      regime: 'UNSAT',
      solutionCountLowerBound: 0,
      diffVoxels: [],
      witness1OnlyVoxels: [],
      witness2OnlyVoxels: [],
      firstSat,
      solveMs: nowMs() - start,
    };
  }
  if (firstSat.status !== 'SAT' || !firstSat.witnessV) {
    return {
      regime: 'TIMEOUT',
      solutionCountLowerBound: 0,
      diffVoxels: [],
      witness1OnlyVoxels: [],
      witness2OnlyVoxels: [],
      firstSat,
      solveMs: nowMs() - start,
    };
  }

  const witness1 = firstSat.witnessV;
  const remainingMs = Math.max(80, timeoutMs - (nowMs() - start));
  const secondSat = solveEdgeConstraints(N, constraints, sideAxis, remainingMs, true, [witness1]);

  if (secondSat.status === 'UNSAT') {
    return {
      regime: 'UNIQUE',
      solutionCountLowerBound: 1,
      witness1,
      diffVoxels: [],
      witness1OnlyVoxels: [],
      witness2OnlyVoxels: [],
      firstSat,
      secondSat,
      solveMs: nowMs() - start,
    };
  }

  if (secondSat.status === 'SAT' && secondSat.witnessV) {
    const witness2 = secondSat.witnessV;
    const diffVoxels: Array<[number, number, number]> = [];
    const witness1OnlyVoxels: Array<[number, number, number]> = [];
    const witness2OnlyVoxels: Array<[number, number, number]> = [];

    for (let x = 0; x < N; x++) {
      for (let y = 0; y < N; y++) {
        for (let z = 0; z < N; z++) {
          const a = witness1[x][y][z] ? 1 : 0;
          const b = witness2[x][y][z] ? 1 : 0;
          if (a !== b) {
            diffVoxels.push([x, y, z]);
            if (a === 1) witness1OnlyVoxels.push([x, y, z]);
            else witness2OnlyVoxels.push([x, y, z]);
          }
        }
      }
    }

    return {
      regime: 'AMBIGUOUS',
      solutionCountLowerBound: 2,
      witness1,
      witness2,
      diffVoxels,
      witness1OnlyVoxels,
      witness2OnlyVoxels,
      firstSat,
      secondSat,
      solveMs: nowMs() - start,
    };
  }

  return {
    regime: 'TIMEOUT',
    solutionCountLowerBound: 1,
    witness1,
    diffVoxels: [],
    witness1OnlyVoxels: [],
    witness2OnlyVoxels: [],
    firstSat,
    secondSat,
    solveMs: nowMs() - start,
  };
}

function viewDisplayName(view: ViewKey, sideAxis: SideAxisMode): string {
  if (view === 'FRONT') return 'Front View';
  if (view === 'TOP') return 'Top View';
  return sideAxis === 'RIGHT' ? 'Right-Side View' : 'Left-Side View';
}

function formatEdgeCoordinate(e: EdgeRef, sideAxis: SideAxisMode): string {
  const orient = e.orientation === 'H' ? 'H' : 'V';
  return `${viewDisplayName(e.view, sideAxis)} ${orient}(${e.r},${e.c}) [${e.state}]`;
}

function buildMusExplanation(
  musEdges: EdgeRef[],
  intersections: Array<[number, number, number]>,
  sideAxis: SideAxisMode
): string {
  if (musEdges.length === 0) {
    return 'No minimal unsatisfiable edge subset was found because the projection is satisfiable.';
  }

  const byView = new Map<ViewKey, EdgeRef[]>();
  for (const e of musEdges) {
    const list = byView.get(e.view) ?? [];
    list.push(e);
    byView.set(e.view, list);
  }

  const viewsInvolved = Array.from(byView.keys()).map((v) => viewDisplayName(v, sideAxis));
  const solidCount = musEdges.filter((e) => e.state === 'SOLID').length;
  const dashedCount = musEdges.filter((e) => e.state === 'DASHED').length;
  const blankCount = musEdges.filter((e) => e.state === 'BLANK').length;

  const coordText =
    intersections.length > 0
      ? `at 3D voxel zone (${intersections
          .slice(0, 3)
          .map(([x, y, z]) => `${x},${y},${z}`)
          .join('), (')})`
      : 'along mutually constraining projection rays';

  const edgeSummary = musEdges
    .slice(0, 5)
    .map((e) => formatEdgeCoordinate(e, sideAxis))
    .join(', ');
  const tail = musEdges.length > 5 ? ` (+${musEdges.length - 5} more)` : '';
  const plural = (n: number, word: string) => (n === 1 ? `${n} ${word}` : `${n} ${word}s`);

  if (dashedCount > 0 && blankCount > 0) {
    return `Contradiction across ${viewsInvolved.join(' & ')}: hidden-edge constraints (${dashedCount} DASHED) demand an occluded depth step ${coordText}, which is refuted by ${plural(blankCount, 'BLANK ray-equality constraint')} (${edgeSummary}${tail}).`;
  }
  if (solidCount > 0 && blankCount > 0) {
    return `Contradiction across ${viewsInvolved.join(' & ')}: visible silhouette/step edges (${solidCount} SOLID) demand differing front-most depths ${coordText}, while ${plural(blankCount, 'BLANK constraint')} force identical or empty depth columns (${edgeSummary}${tail}).`;
  }
  if (solidCount > 0 && dashedCount > 0) {
    return `Contradiction across ${viewsInvolved.join(' & ')}: ${solidCount} SOLID visible-depth transitions conflict with ${dashedCount} DASHED occluded-step requirements ${coordText} (${edgeSummary}${tail}).`;
  }
  return `Contradiction across ${viewsInvolved.join(' & ')}: ${musEdges.length} conflicting orthographic edge constraints (${edgeSummary}${tail}) admit no 6-connected 3D solid ${coordText}.`;
}

/**
 * Certification Function 3: Exact Deletion-Based Minimal Unsatisfiable Subset (MUS) Extractor.
 * Uses hierarchical chunk deletion + exact single-constraint minimality verification.
 * Also computes the 3D Visual-Hull voxel intersection and conflicting ray coordinates.
 */
export function extractMUS(
  PF: ViewEdgeMatrix,
  PT: ViewEdgeMatrix,
  PR: ViewEdgeMatrix,
  sideAxis: SideAxisMode = 'RIGHT',
  timeoutMs: number = 400,
  focusEdge?: Pick<EdgeRef, 'view' | 'orientation' | 'r' | 'c'>
): MusExtractionResult {
  const start = nowMs();
  const N = PF.gridN;

  const allConstraints: InternalEdgeConstraint[] = [
    ...extractViewConstraints(PF, 'FRONT', sideAxis, 0),
    ...extractViewConstraints(PT, 'TOP', sideAxis, 2 * N * (N + 1)),
    ...extractViewConstraints(PR, 'SIDE', sideAxis, 4 * N * (N + 1)),
  ];

  // Compute full 3-view visual-hull 3D voxel intersection
  const hullRes = runVisualHullFloodFill(N, allConstraints, sideAxis);
  const visualHullVoxels: Array<[number, number, number]> = [];
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      for (let z = 0; z < N; z++) {
        if (!hullRes.fixedZero[voxelIndex(N, x, y, z)]) {
          visualHullVoxels.push([x, y, z]);
        }
      }
    }
  }

  let satCalls = 0;
  const checkSubsetUnsat = (subset: InternalEdgeConstraint[]): boolean => {
    satCalls++;
    const remainingBudget = Math.max(15, timeoutMs - (nowMs() - start));
    const perCallCap = Math.min(45, remainingBudget);
    const res = solveEdgeConstraints(N, subset, sideAxis, perCallCap, true);
    return res.status === 'UNSAT';
  };

  // Verify full problem is UNSAT
  if (!checkSubsetUnsat(allConstraints)) {
    return {
      musEdges: [],
      visualHullVoxels,
      visualHullCount: visualHullVoxels.length,
      conflictingRays: [],
      conflictingIntersectionVoxels: [],
      explanation: 'Full projection is satisfiable or timed out; no unsatisfiable core exists.',
      solveMs: nowMs() - start,
      satCalls,
      isMinimalVerified: false,
    };
  }

  // If focusEdge is provided, mark voxels along its adjacent rays so unrelated edges are pruned first
  const focusVoxelSet = new Set<number>();
  if (focusEdge) {
    const match = allConstraints.find(
      (con) =>
        con.view === focusEdge.view &&
        con.orientation === focusEdge.orientation &&
        con.r === focusEdge.r &&
        con.c === focusEdge.c
    );
    if (match) {
      for (let t = 0; t < N; t++) {
        if (match.col1[t] >= 0) focusVoxelSet.add(match.col1[t]);
        if (match.col2[t] >= 0) focusVoxelSet.add(match.col2[t]);
      }
    }
  }

  const sharesFocusRay = (con: InternalEdgeConstraint): boolean => {
    if (focusVoxelSet.size === 0) return false;
    for (let t = 0; t < N; t++) {
      if (con.col1[t] >= 0 && focusVoxelSet.has(con.col1[t])) return true;
      if (con.col2[t] >= 0 && focusVoxelSet.has(con.col2[t])) return true;
    }
    return false;
  };

  // Order constraints so unrelated & BLANK edges are tested for deletion first, keeping compact local cores
  const priority = (con: InternalEdgeConstraint): number => {
    const isFocus =
      focusEdge &&
      con.view === focusEdge.view &&
      con.orientation === focusEdge.orientation &&
      con.r === focusEdge.r &&
      con.c === focusEdge.c;
    if (isFocus) return 10;
    const touchesFocus = sharesFocusRay(con);
    const base = touchesFocus ? 5 : 0;
    const isBorder =
      (con.orientation === 'H' && (con.r === 0 || con.r === N)) ||
      (con.orientation === 'V' && (con.c === 0 || con.c === N));
    if (con.state === 'BLANK' && !isBorder) return base + 0;
    if (con.state === 'BLANK' && isBorder) return base + 1;
    if (con.state === 'SOLID' && isBorder) return base + 2;
    if (con.state === 'SOLID') return base + 3;
    return base + 4;
  };

  let active = [...allConstraints].sort((a, b) => priority(a) - priority(b));

  // Fast hierarchical deletion (chunk sizes 32 -> 16 -> 8 -> 4 -> 2 -> 1)
  const chunkSizes = [32, 16, 8, 4, 2, 1];
  for (const chunkSize of chunkSizes) {
    let idx = 0;
    while (idx < active.length) {
      if (nowMs() - start > timeoutMs) break;
      const end = Math.min(active.length, idx + chunkSize);
      const withoutChunk = [...active.slice(0, idx), ...active.slice(end)];
      if (withoutChunk.length > 0 && checkSubsetUnsat(withoutChunk)) {
        active = withoutChunk;
      } else {
        idx = end;
      }
    }
  }

  // Exact single-edge minimality verification pass
  let isMinimalVerified = true;
  let i = 0;
  while (i < active.length) {
    if (nowMs() - start > timeoutMs) {
      isMinimalVerified = false;
      break;
    }
    const withoutOne = [...active.slice(0, i), ...active.slice(i + 1)];
    if (withoutOne.length > 0 && checkSubsetUnsat(withoutOne)) {
      active = withoutOne;
    } else {
      i++;
    }
  }

  const musEdges: EdgeRef[] = active.map((con) => ({
    view: con.view,
    orientation: con.orientation,
    r: con.r,
    c: con.c,
    state: con.state,
  }));

  // Compute conflicting rays & 3D intersection voxels across views
  const rayMap = new Map<string, ConflictingRay>();
  const voxelViewMask = new Uint8Array(N * N * N);
  const viewBit = (v: ViewKey) => (v === 'FRONT' ? 1 : v === 'TOP' ? 2 : 4);

  const registerRay = (view: ViewKey, col: number, row: number) => {
    if (col < 0 || col >= N || row < 0 || row >= N) return;
    const key = `${view}:${col}:${row}`;
    if (rayMap.has(key)) return;
    const voxels: Array<[number, number, number]> = [];
    for (let t = 0; t < N; t++) {
      const [x, y, z] = solverMapRayVoxel(N, view, col, row, t, sideAxis);
      voxels.push([x, y, z]);
      voxelViewMask[voxelIndex(N, x, y, z)] |= viewBit(view);
    }
    rayMap.set(key, { view, col, row, voxels });
  };

  for (const e of musEdges) {
    if (e.orientation === 'H') {
      registerRay(e.view, e.c, e.r - 1);
      registerRay(e.view, e.c, e.r);
    } else {
      registerRay(e.view, e.c - 1, e.r);
      registerRay(e.view, e.c, e.r);
    }
  }

  const conflictingRays = Array.from(rayMap.values());
  const conflictingIntersectionVoxels: Array<[number, number, number]> = [];
  for (let x = 0; x < N; x++) {
    for (let y = 0; y < N; y++) {
      for (let z = 0; z < N; z++) {
        const mask = voxelViewMask[voxelIndex(N, x, y, z)];
        const bitCount = (mask & 1) + ((mask >> 1) & 1) + ((mask >> 2) & 1);
        if (bitCount >= 2) {
          conflictingIntersectionVoxels.push([x, y, z]);
        }
      }
    }
  }

  const explanation = buildMusExplanation(musEdges, conflictingIntersectionVoxels, sideAxis);

  return {
    musEdges,
    visualHullVoxels,
    visualHullCount: visualHullVoxels.length,
    conflictingRays,
    conflictingIntersectionVoxels,
    explanation,
    solveMs: nowMs() - start,
    satCalls,
    isMinimalVerified,
  };
}

/**
 * Verifies satisfiability of an explicit subset of orthographic edge constraints.
 * Used to independently prove MUS minimality (removing any edge from a MUS restores SAT).
 */
export function checkEdgeSubsetSat(
  PF: ViewEdgeMatrix,
  PT: ViewEdgeMatrix,
  PR: ViewEdgeMatrix,
  subsetEdges: Array<Pick<EdgeRef, 'view' | 'orientation' | 'r' | 'c'>>,
  sideAxis: SideAxisMode = 'RIGHT',
  timeoutMs: number = 400
): GlobalSatResult {
  const N = PF.gridN;
  const allConstraints: InternalEdgeConstraint[] = [
    ...extractViewConstraints(PF, 'FRONT', sideAxis, 0),
    ...extractViewConstraints(PT, 'TOP', sideAxis, 2 * N * (N + 1)),
    ...extractViewConstraints(PR, 'SIDE', sideAxis, 4 * N * (N + 1)),
  ];
  const wanted = new Set(
    subsetEdges.map((e) => `${e.view}:${e.orientation}:${e.r}:${e.c}`)
  );
  const filtered = allConstraints.filter((c) =>
    wanted.has(`${c.view}:${c.orientation}:${c.r}:${c.c}`)
  );
  return solveEdgeConstraints(N, filtered, sideAxis, timeoutMs, true);
}

