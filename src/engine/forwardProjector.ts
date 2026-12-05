import type {
  EdgeState,
  GridSize,
  OrthographicProjection,
  SideAxisMode,
  ViewEdgeMatrix,
  ViewKey,
  VoxelGrid,
} from './types.ts';

/**
 * Module 2: Independent Forward Projector.
 * Completely decoupled from dualSatSolver.ts — serves as independent re-derivation oracle.
 *
 * Coordinate convention:
 *   x in [0..N-1] (Left -> Right)
 *   y in [0..N-1] (Front -> Back)
 *   z in [0..N-1] (Bottom -> Top)
 *
 * View ray mappings (col Left->Right, row Top->Bottom, depth t in [0..N-1] closest->farthest):
 *   FRONT (P_F): XZ plane looking along +y -> x = col, z = N - 1 - row, y = t (t=0 at y=0)
 *   TOP   (P_T): XY plane looking along -z -> x = col, y = N - 1 - row, z = N - 1 - t (t=0 at z=N-1)
 *   SIDE  (P_R, ASME Third-Angle): YZ plane looking along -x -> y = col, z = N - 1 - row, x = N - 1 - t (t=0 at x=N-1)
 *   SIDE  (P_L, ISO First-Angle):  YZ plane looking along +x -> y = N - 1 - col, z = N - 1 - row, x = t (t=0 at x=0)
 */

export function mapViewRayVoxel(
  N: number,
  view: ViewKey,
  col: number,
  row: number,
  t: number,
  sideAxis: SideAxisMode = 'RIGHT'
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
  // ISO First-Angle Left-Side View
  return [t, N - 1 - col, N - 1 - row];
}

function getColumnValues(
  V: VoxelGrid,
  view: ViewKey,
  col: number,
  row: number,
  sideAxis: SideAxisMode
): number[] {
  const N = V.length;
  if (col < 0 || col >= N || row < 0 || row >= N) {
    return new Array(N).fill(0);
  }
  const arr = new Array<number>(N);
  for (let t = 0; t < N; t++) {
    const [x, y, z] = mapViewRayVoxel(N, view, col, row, t, sideAxis);
    arr[t] = V[x][y][z] ? 1 : 0;
  }
  return arr;
}

function firstOccupiedDepth(col: number[]): number {
  for (let t = 0; t < col.length; t++) {
    if (col[t] === 1) return t;
  }
  return Number.POSITIVE_INFINITY;
}

/**
 * Exact ASME Y14.3 line precedence (SOLID > DASHED > BLANK):
 *   SOLID(e)  <=> d(c1) !== d(c2)
 *   DASHED(e) <=> (d(c1) === d(c2) && d(c1) < Infinity) && exists t > d(c1) where v(c1,t) !== v(c2,t)
 *   BLANK(e)  <=> for all t in 0..N-1, v(c1,t) === v(c2,t)
 */
export function evaluateEdgeState(col1: number[], col2: number[]): EdgeState {
  const d1 = firstOccupiedDepth(col1);
  const d2 = firstOccupiedDepth(col2);

  if (d1 !== d2) {
    return 'SOLID';
  }
  if (Number.isFinite(d1)) {
    for (let t = d1 + 1; t < col1.length; t++) {
      if (col1[t] !== col2[t]) {
        return 'DASHED';
      }
    }
  }
  return 'BLANK';
}

export function projectSingleView(
  V: VoxelGrid,
  view: ViewKey,
  sideAxis: SideAxisMode = 'RIGHT'
): ViewEdgeMatrix {
  const N = V.length as GridSize;

  const hEdges: EdgeState[][] = Array.from({ length: N + 1 }, (_, r) =>
    Array.from({ length: N }, (_, c) => {
      const colAbove = getColumnValues(V, view, c, r - 1, sideAxis);
      const colBelow = getColumnValues(V, view, c, r, sideAxis);
      return evaluateEdgeState(colAbove, colBelow);
    })
  );

  const vEdges: EdgeState[][] = Array.from({ length: N }, (_, r) =>
    Array.from({ length: N + 1 }, (_, c) => {
      const colLeft = getColumnValues(V, view, c - 1, r, sideAxis);
      const colRight = getColumnValues(V, view, c, r, sideAxis);
      return evaluateEdgeState(colLeft, colRight);
    })
  );

  return { gridN: N, hEdges, vEdges };
}

export function projectSolid(
  V: VoxelGrid,
  sideAxis: SideAxisMode = 'RIGHT'
): OrthographicProjection {
  const N = V.length as GridSize;
  return {
    gridN: N,
    sideAxis,
    front: projectSingleView(V, 'FRONT', sideAxis),
    top: projectSingleView(V, 'TOP', sideAxis),
    side: projectSingleView(V, 'SIDE', sideAxis),
  };
}

export function cloneViewEdgeMatrix(view: ViewEdgeMatrix): ViewEdgeMatrix {
  return {
    gridN: view.gridN,
    hEdges: view.hEdges.map((row) => [...row]),
    vEdges: view.vEdges.map((row) => [...row]),
  };
}

export function cloneProjection(proj: OrthographicProjection): OrthographicProjection {
  return {
    gridN: proj.gridN,
    sideAxis: proj.sideAxis,
    front: cloneViewEdgeMatrix(proj.front),
    top: cloneViewEdgeMatrix(proj.top),
    side: cloneViewEdgeMatrix(proj.side),
  };
}

export function viewMatricesEqual(a: ViewEdgeMatrix, b: ViewEdgeMatrix): boolean {
  if (a.gridN !== b.gridN) return false;
  const N = a.gridN;
  for (let r = 0; r <= N; r++) {
    for (let c = 0; c < N; c++) {
      if (a.hEdges[r][c] !== b.hEdges[r][c]) return false;
    }
  }
  for (let r = 0; r < N; r++) {
    for (let c = 0; c <= N; c++) {
      if (a.vEdges[r][c] !== b.vEdges[r][c]) return false;
    }
  }
  return true;
}

export function projectionsEqual(a: OrthographicProjection, b: OrthographicProjection): boolean {
  return (
    a.gridN === b.gridN &&
    a.sideAxis === b.sideAxis &&
    viewMatricesEqual(a.front, b.front) &&
    viewMatricesEqual(a.top, b.top) &&
    viewMatricesEqual(a.side, b.side)
  );
}

/**
 * Counts both individual dashed unit edges and merged colinear dashed line segments
 * across all 3 orthographic views.
 */
export function countHiddenLineStats(proj: OrthographicProjection): {
  hiddenLineSegments: number;
  dashedUnitEdges: number;
} {
  let hiddenLineSegments = 0;
  let dashedUnitEdges = 0;
  const views = [proj.front, proj.top, proj.side];

  for (const view of views) {
    const N = view.gridN;
    // Horizontal runs
    for (let r = 0; r <= N; r++) {
      let inRun = false;
      for (let c = 0; c < N; c++) {
        if (view.hEdges[r][c] === 'DASHED') {
          dashedUnitEdges++;
          if (!inRun) {
            hiddenLineSegments++;
            inRun = true;
          }
        } else {
          inRun = false;
        }
      }
    }
    // Vertical runs
    for (let c = 0; c <= N; c++) {
      let inRun = false;
      for (let r = 0; r < N; r++) {
        if (view.vEdges[r][c] === 'DASHED') {
          dashedUnitEdges++;
          if (!inRun) {
            hiddenLineSegments++;
            inRun = true;
          }
        } else {
          inRun = false;
        }
      }
    }
  }

  return { hiddenLineSegments, dashedUnitEdges };
}
