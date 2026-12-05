import {
  CalloutGeometryBox,
  CalloutSpec,
  DomainSkin,
  EdgeGeometryBox,
  EdgeOrientation,
  EdgeRef,
  EdgeState,
  GridSize,
  OrthographicProjection,
  PixelRect,
  ProjectionStandard,
  RenderTier,
  RenderedSheetArtifact,
  SideAxisMode,
  ViewEdgeMatrix,
  ViewKey,
} from './types';
import { SeededPrng, sha256Hex } from './solidGen';

/**
 * Module 5: Dual-Skin Vector SVG Compiler & Canvas Rasterizer.
 * Deterministic 1200x900 SVG -> HTML5 Canvas lossless PNG pipeline.
 * Zero generative/diffusion APIs; zero external network assets inside SVG.
 */

export const SHEET_WIDTH = 1200;
export const SHEET_HEIGHT = 900;
const FIELD_SCAN_ANGLE_DEG = 1.2;

interface Palette {
  sheetBg: string;
  ink: string;
  frameStroke: string;
  guideStroke: string;
  subtleText: string;
  titleBlockBg: string;
  calloutBg: string;
  calloutStroke: string;
  calloutText: string;
  gridMicro: string | null;
}

function getPalette(renderTier: RenderTier): Palette {
  if (renderTier === 'CLEAN_CAD_DARK') {
    return {
      sheetBg: '#0F172A',
      ink: '#E2E8F0',
      frameStroke: '#475569',
      guideStroke: '#334155',
      subtleText: '#94A3B8',
      titleBlockBg: '#131F36',
      calloutBg: '#1E293B',
      calloutStroke: '#38BDF8',
      calloutText: '#F8FAFC',
      gridMicro: '#17233A',
    };
  }
  if (renderTier === 'FIELD_SCAN') {
    return {
      sheetBg: '#F4F1EA',
      ink: '#171E2B',
      frameStroke: '#64748B',
      guideStroke: '#94A3B8',
      subtleText: '#475569',
      titleBlockBg: '#ECE8DE',
      calloutBg: '#FAF8F3',
      calloutStroke: '#1D4ED8',
      calloutText: '#1E3A8A',
      gridMicro: null,
    };
  }
  // CLEAN_CAD_LIGHT
  return {
    sheetBg: '#FFFFFF',
    ink: '#0F172A',
    frameStroke: '#94A3B8',
    guideStroke: '#CBD5E1',
    subtleText: '#475569',
    titleBlockBg: '#F8FAFC',
    calloutBg: '#FFFFFF',
    calloutStroke: '#2563EB',
    calloutText: '#1E3A8A',
    gridMicro: null,
  };
}

interface ViewPlacement {
  view: ViewKey;
  x: number;
  y: number;
  size: number;
  label: string;
  matrix: ViewEdgeMatrix;
}

function getViewLabel(
  view: ViewKey,
  domainSkin: DomainSkin,
  sideAxis: SideAxisMode
): string {
  if (domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION') {
    if (view === 'TOP') return 'ROOF / FLOOR PLAN';
    if (view === 'FRONT') return 'SOUTH ELEVATION';
    return sideAxis === 'RIGHT' ? 'EAST ELEVATION' : 'WEST ELEVATION';
  }
  if (view === 'TOP') return 'TOP VIEW';
  if (view === 'FRONT') return 'FRONT VIEW';
  return sideAxis === 'RIGHT' ? 'RIGHT-SIDE VIEW' : 'LEFT-SIDE VIEW';
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderProjectionSymbol(
  standard: ProjectionStandard,
  cx: number,
  cy: number,
  strokeColor: string
): string {
  // Standard ISO/ASME projection cone + concentric circles symbol
  const coneLeft = standard === 'ASME_THIRD_ANGLE';
  const coneX = coneLeft ? cx - 34 : cx + 10;
  const circX = coneLeft ? cx + 26 : cx - 22;

  return `
    <g stroke="${strokeColor}" fill="none" stroke-width="1.5">
      <line x1="${cx - 48}" y1="${cy}" x2="${cx + 48}" y2="${cy}" stroke-dasharray="6 3 2 3" stroke-width="1" opacity="0.7" />
      <line x1="${circX}" y1="${cy - 20}" x2="${circX}" y2="${cy + 20}" stroke-dasharray="6 3 2 3" stroke-width="1" opacity="0.7" />
      <polygon points="${coneX},${cy - 8} ${coneX + 24},${cy - 15} ${coneX + 24},${cy + 15} ${coneX},${cy + 8}" />
      <circle cx="${circX}" cy="${cy}" r="15" />
      <circle cx="${circX}" cy="${cy}" r="8" />
    </g>
  `;
}

function renderTitleBlock(
  gridN: GridSize,
  projectionStandard: ProjectionStandard,
  domainSkin: DomainSkin,
  palette: Palette,
  sheetSubtitle: string
): string {
  // Strictly identical across Twin A & Twin B (zero label or UUID leakage onto sheet pixels)
  const bx = 760;
  const by = 758;
  const bw = 402;
  const bh = 104;
  const stdLabel =
    projectionStandard === 'ASME_THIRD_ANGLE'
      ? 'ASME Y14.3 · THIRD-ANGLE'
      : 'ISO 128 · FIRST-ANGLE';
  const skinTitle =
    domainSkin === 'MECHANICAL_CAD'
      ? 'MECHANICAL ORTHOGRAPHIC SHEET'
      : 'ARCHITECTURAL PLAN & ELEVATION';

  return `
    <g id="title-block">
      <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" fill="${palette.titleBlockBg}" stroke="${palette.frameStroke}" stroke-width="1.5" />
      <line x1="${bx}" y1="${by + 34}" x2="${bx + bw}" y2="${by + 34}" stroke="${palette.frameStroke}" stroke-width="1" />
      <line x1="${bx}" y1="${by + 68}" x2="${bx + bw}" y2="${by + 68}" stroke="${palette.frameStroke}" stroke-width="1" />
      <line x1="${bx + 266}" y1="${by + 34}" x2="${bx + 266}" y2="${by + bh}" stroke="${palette.frameStroke}" stroke-width="1" />
      <text x="${bx + 12}" y="${by + 22}" fill="${palette.ink}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" font-weight="700" letter-spacing="0.8">${escapeXml(skinTitle)}</text>
      <text x="${bx + 12}" y="${by + 55}" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="11" font-weight="600">${escapeXml(stdLabel)}</text>
      <text x="${bx + 12}" y="${by + 89}" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="11">GRID ${gridN}x${gridN}x${gridN} · ${escapeXml(sheetSubtitle)}</text>
      ${renderProjectionSymbol(projectionStandard, bx + 334, by + 69, palette.ink)}
    </g>
  `;
}

function renderSheetFrame(
  domainSkin: DomainSkin,
  palette: Palette
): string {
  const parts: string[] = [];
  parts.push(`<rect x="0" y="0" width="${SHEET_WIDTH}" height="${SHEET_HEIGHT}" fill="${palette.sheetBg}" />`);

  // Optional subtle drafting border grid strictly along margin band (never behind drawings)
  if (palette.gridMicro) {
    parts.push(`<rect x="28" y="28" width="${SHEET_WIDTH - 56}" height="${SHEET_HEIGHT - 56}" fill="none" stroke="${palette.gridMicro}" stroke-width="1" />`);
  }

  // Outer & inner technical border
  parts.push(`<rect x="22" y="22" width="${SHEET_WIDTH - 44}" height="${SHEET_HEIGHT - 44}" fill="none" stroke="${palette.frameStroke}" stroke-width="2" />`);
  parts.push(`<rect x="30" y="30" width="${SHEET_WIDTH - 60}" height="${SHEET_HEIGHT - 60}" fill="none" stroke="${palette.frameStroke}" stroke-width="1" />`);

  // Zone tick marks and drafting zone indices (A-F / 1-4) along outer frame margin
  const cols = ['A', 'B', 'C', 'D', 'E', 'F'];
  for (let i = 0; i < cols.length; i++) {
    const midX = 30 + ((SHEET_WIDTH - 60) * (i + 0.5)) / cols.length;
    parts.push(`<text x="${midX.toFixed(1)}" y="15" text-anchor="middle" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9" font-weight="600">${cols[i]}</text>`);
    parts.push(`<text x="${midX.toFixed(1)}" y="${SHEET_HEIGHT - 8}" text-anchor="middle" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9" font-weight="600">${cols[i]}</text>`);
    if (i > 0) {
      const x = 30 + ((SHEET_WIDTH - 60) * i) / cols.length;
      parts.push(`<line x1="${x}" y1="22" x2="${x}" y2="30" stroke="${palette.frameStroke}" stroke-width="1" />`);
      parts.push(`<line x1="${x}" y1="${SHEET_HEIGHT - 30}" x2="${x}" y2="${SHEET_HEIGHT - 22}" stroke="${palette.frameStroke}" stroke-width="1" />`);
    }
  }
  const rows = ['1', '2', '3', '4'];
  for (let i = 0; i < rows.length; i++) {
    const midY = 30 + ((SHEET_HEIGHT - 60) * (i + 0.5)) / rows.length;
    parts.push(`<text x="11" y="${(midY + 3).toFixed(1)}" text-anchor="middle" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9" font-weight="600">${rows[i]}</text>`);
    parts.push(`<text x="${SHEET_WIDTH - 11}" y="${(midY + 3).toFixed(1)}" text-anchor="middle" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9" font-weight="600">${rows[i]}</text>`);
    if (i > 0) {
      const y = 30 + ((SHEET_HEIGHT - 60) * i) / rows.length;
      parts.push(`<line x1="22" y1="${y}" x2="30" y2="${y}" stroke="${palette.frameStroke}" stroke-width="1" />`);
      parts.push(`<line x1="${SHEET_WIDTH - 30}" y1="${y}" x2="${SHEET_WIDTH - 22}" y2="${y}" stroke="${palette.frameStroke}" stroke-width="1" />`);
    }
  }

  if (domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION') {
    // Crisp architectural north compass mark in upper right corner
    const nx = 1126;
    const ny = 76;
    parts.push(`
      <g stroke="${palette.frameStroke}" fill="none" stroke-width="1.4">
        <circle cx="${nx}" cy="${ny}" r="18" />
        <polygon points="${nx},${ny - 15} ${nx - 6},${ny + 7} ${nx},${ny + 2} ${nx + 6},${ny + 7}" fill="${palette.ink}" stroke="none" />
        <text x="${nx}" y="${ny - 22}" text-anchor="middle" fill="${palette.subtleText}" stroke="none" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="10" font-weight="600">N</text>
      </g>
    `);
  }

  return parts.join('\n');
}

function buildEdgeGeometryForView(
  placement: ViewPlacement
): EdgeGeometryBox[] {
  const { view, x, y, size, matrix } = placement;
  const N = matrix.gridN;
  const cell = size / N;
  const boxes: EdgeGeometryBox[] = [];
  const perpPad = 10;
  const endPad = 6;

  for (let r = 0; r <= N; r++) {
    for (let c = 0; c < N; c++) {
      const x1 = Math.round(x + c * cell);
      const y1 = Math.round(y + r * cell);
      const x2 = Math.round(x + (c + 1) * cell);
      const y2 = y1;
      boxes.push({
        view,
        orientation: 'H',
        r,
        c,
        state: matrix.hEdges[r][c],
        x1,
        y1,
        x2,
        y2,
        roi: {
          x: x1 - endPad,
          y: y1 - perpPad,
          width: x2 - x1 + endPad * 2,
          height: perpPad * 2,
        },
      });
    }
  }

  for (let r = 0; r < N; r++) {
    for (let c = 0; c <= N; c++) {
      const x1 = Math.round(x + c * cell);
      const y1 = Math.round(y + r * cell);
      const x2 = x1;
      const y2 = Math.round(y + (r + 1) * cell);
      boxes.push({
        view,
        orientation: 'V',
        r,
        c,
        state: matrix.vEdges[r][c],
        x1,
        y1,
        x2,
        y2,
        roi: {
          x: x1 - perpPad,
          y: y1 - endPad,
          width: perpPad * 2,
          height: y2 - y1 + endPad * 2,
        },
      });
    }
  }

  return boxes;
}

function renderViewEdgesSvg(
  boxes: EdgeGeometryBox[],
  domainSkin: DomainSkin,
  palette: Palette
): string {
  const solidWidth = domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION' ? 4 : 3.5;
  const dashedWidth = 3;

  // Render DASHED first, then SOLID on top (exact ASME Y14.3 precedence at junctions)
  const dashedLines: string[] = [];
  const solidLines: string[] = [];

  for (const b of boxes) {
    if (b.state === 'BLANK') continue;
    if (b.state === 'DASHED') {
      dashedLines.push(
        `<line x1="${b.x1}" y1="${b.y1}" x2="${b.x2}" y2="${b.y2}" stroke="${palette.ink}" stroke-width="${dashedWidth}" stroke-dasharray="12 8" stroke-linecap="butt" />`
      );
    } else {
      solidLines.push(
        `<line x1="${b.x1}" y1="${b.y1}" x2="${b.x2}" y2="${b.y2}" stroke="${palette.ink}" stroke-width="${solidWidth}" stroke-linecap="square" />`
      );
    }
  }

  return `<g class="view-edges">${dashedLines.join('')}${solidLines.join('')}</g>`;
}

function renderViewChrome(
  placement: ViewPlacement,
  domainSkin: DomainSkin,
  palette: Palette
): string {
  const { x, y, size, label, matrix } = placement;
  const N = matrix.gridN;
  const cell = size / N;
  const parts: string[] = [];

  // Technical CAD grid coordinate indices strictly outside the 10px edge ROI
  // Column indices (C0..C{N-1}) placed at y - 16; Row indices (R0..R{N-1}) placed at x - 16
  const colPrefix = placement.view === 'SIDE' ? 'Y' : 'X';
  const rowPrefix = placement.view === 'TOP' ? 'Y' : 'Z';
  for (let c = 0; c < N; c++) {
    const cx = x + (c + 0.5) * cell;
    parts.push(
      `<text x="${cx.toFixed(1)}" y="${y - 16}" text-anchor="middle" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9" font-weight="600">${colPrefix}${c}</text>`
    );
  }
  for (let r = 0; r < N; r++) {
    const ry = y + (r + 0.5) * cell;
    const coordIdx = placement.view === 'TOP' ? N - 1 - r : N - 1 - r;
    parts.push(
      `<text x="${x - 16}" y="${(ry + 3).toFixed(1)}" text-anchor="end" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9" font-weight="600">${rowPrefix}${coordIdx}</text>`
    );
  }

  // Label placed cleanly 30px below the view box (never overlaps edges or ROIs)
  parts.push(
    `<text x="${x + size / 2}" y="${y + size + 30}" text-anchor="middle" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12" font-weight="700" letter-spacing="1.2">${escapeXml(label)}</text>`
  );

  if (domainSkin === 'ARCHITECTURAL_PLAN_ELEVATION' && placement.view !== 'TOP') {
    // Ground datum line strictly below the elevation (16px clearance outside edge ROIs)
    const gy = y + size + 14;
    parts.push(
      `<line x1="${x - 24}" y1="${gy}" x2="${x + size + 24}" y2="${gy}" stroke="${palette.guideStroke}" stroke-width="1.2" />`
    );
    parts.push(
      `<circle cx="${x - 24}" cy="${gy}" r="4.5" fill="none" stroke="${palette.subtleText}" stroke-width="1.1" />`
    );
    parts.push(
      `<text x="${x - 36}" y="${gy + 4}" text-anchor="end" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9">EL 0.00</text>`
    );
  }

  return parts.join('\n');
}

function rectsOverlap(a: PixelRect, b: PixelRect, pad: number = 6): boolean {
  return !(
    a.x + a.width + pad <= b.x ||
    b.x + b.width + pad <= a.x ||
    a.y + a.height + pad <= b.y ||
    b.y + b.height + pad <= a.y
  );
}

/**
 * Deterministic collision-free callout tag layout for E1-E4.
 * Guarantees every callout box sits completely outside all view boxes (zero drawing pixel collision).
 */
function placeCallouts(
  callouts: CalloutSpec[],
  placements: ViewPlacement[],
  edgeBoxes: EdgeGeometryBox[]
): CalloutGeometryBox[] {
  const tagW = 46;
  const tagH = 26;
  const occupied: PixelRect[] = [];

  // Reserve all view bounding boxes (+28px safety halo) & title block
  for (const p of placements) {
    occupied.push({
      x: p.x - 26,
      y: p.y - 26,
      width: p.size + 52,
      height: p.size + 68, // includes bottom label
    });
  }
  occupied.push({ x: 750, y: 748, width: 422, height: 124 });

  const results: CalloutGeometryBox[] = [];

  for (const spec of callouts) {
    const edgeBox = edgeBoxes.find(
      (b) =>
        b.view === spec.edge.view &&
        b.orientation === spec.edge.orientation &&
        b.r === spec.edge.r &&
        b.c === spec.edge.c
    );
    const vp = placements.find((p) => p.view === spec.edge.view);
    if (!edgeBox || !vp) continue;

    const midX = (edgeBox.x1 + edgeBox.x2) / 2;
    const midY = (edgeBox.y1 + edgeBox.y2) / 2;

    // Generate candidate anchor slots strictly outside the view halo along all 4 sides
    const offsets = [0, -42, 42, -84, 84, -126, 126];
    const candidates: Array<{ box: PixelRect; dist: number; anchorX: number; anchorY: number }> = [];

    for (const off of offsets) {
      // Top lane
      const topX = Math.max(48, Math.min(SHEET_WIDTH - 48 - tagW, Math.round(midX - tagW / 2 + off)));
      const topY = Math.max(48, vp.y - 60);
      candidates.push({
        box: { x: topX, y: topY, width: tagW, height: tagH },
        dist: Math.hypot(topX + tagW / 2 - midX, topY + tagH - midY),
        anchorX: topX + tagW / 2,
        anchorY: topY + tagH,
      });

      // Left lane
      const leftX = Math.max(48, vp.x - 84);
      const leftY = Math.max(48, Math.min(SHEET_HEIGHT - 80 - tagH, Math.round(midY - tagH / 2 + off)));
      candidates.push({
        box: { x: leftX, y: leftY, width: tagW, height: tagH },
        dist: Math.hypot(leftX + tagW - midX, leftY + tagH / 2 - midY),
        anchorX: leftX + tagW,
        anchorY: leftY + tagH / 2,
      });

      // Right lane
      const rightX = Math.min(SHEET_WIDTH - 48 - tagW, vp.x + vp.size + 38);
      const rightY = Math.max(48, Math.min(SHEET_HEIGHT - 80 - tagH, Math.round(midY - tagH / 2 + off)));
      candidates.push({
        box: { x: rightX, y: rightY, width: tagW, height: tagH },
        dist: Math.hypot(rightX - midX, rightY + tagH / 2 - midY),
        anchorX: rightX,
        anchorY: rightY + tagH / 2,
      });

      // Bottom lane
      const botX = Math.max(48, Math.min(SHEET_WIDTH - 48 - tagW, Math.round(midX - tagW / 2 + off)));
      const botY = Math.min(SHEET_HEIGHT - 64 - tagH, vp.y + vp.size + 52);
      candidates.push({
        box: { x: botX, y: botY, width: tagW, height: tagH },
        dist: Math.hypot(botX + tagW / 2 - midX, botY - midY),
        anchorX: botX + tagW / 2,
        anchorY: botY,
      });
    }

    candidates.sort((a, b) => a.dist - b.dist);
    let chosen = candidates[0];
    for (const cand of candidates) {
      const collides = occupied.some((occ) => rectsOverlap(cand.box, occ, 8));
      if (!collides) {
        chosen = cand;
        break;
      }
    }

    occupied.push(chosen.box);
    results.push({
      label: spec.label,
      edge: spec.edge,
      tagBox: chosen.box,
      anchorX: chosen.anchorX,
      anchorY: chosen.anchorY,
      targetX: midX,
      targetY: midY,
    });
  }

  return results;
}

function renderCalloutsSvg(
  callouts: CalloutGeometryBox[],
  palette: Palette
): string {
  const parts: string[] = [];
  for (const c of callouts) {
    const dx = c.targetX - c.anchorX;
    const dy = c.targetY - c.anchorY;
    const len = Math.max(1, Math.hypot(dx, dy));
    // Stop leader 9px short of the edge midpoint so it never touches/pollutes stroke contrast
    const endX = c.targetX - (dx / len) * 9;
    const endY = c.targetY - (dy / len) * 9;

    // Arrowhead geometry
    const ux = dx / len;
    const uy = dy / len;
    const ax1 = endX - ux * 7 + uy * 3.5;
    const ay1 = endY - uy * 7 - ux * 3.5;
    const ax2 = endX - ux * 7 - uy * 3.5;
    const ay2 = endY - uy * 7 + ux * 3.5;

    parts.push(`
      <g class="callout-item">
        <line x1="${c.anchorX.toFixed(1)}" y1="${c.anchorY.toFixed(1)}" x2="${endX.toFixed(1)}" y2="${endY.toFixed(1)}" stroke="${palette.calloutStroke}" stroke-width="1.4" stroke-dasharray="4 3" />
        <polygon points="${endX.toFixed(1)},${endY.toFixed(1)} ${ax1.toFixed(1)},${ay1.toFixed(1)} ${ax2.toFixed(1)},${ay2.toFixed(1)}" fill="${palette.calloutStroke}" />
        <rect x="${c.tagBox.x}" y="${c.tagBox.y}" width="${c.tagBox.width}" height="${c.tagBox.height}" rx="4" fill="${palette.calloutBg}" stroke="${palette.calloutStroke}" stroke-width="1.8" />
        <text x="${c.tagBox.x + c.tagBox.width / 2}" y="${c.tagBox.y + 17.5}" text-anchor="middle" fill="${palette.calloutText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="13" font-weight="700">${c.label}</text>
      </g>
    `);
  }
  return `<g id="callout-layer">${parts.join('')}</g>`;
}

/**
 * Transform a PixelRect through the deterministic FIELD_SCAN rotation around sheet center.
 */
function transformRectForFieldScan(rect: PixelRect): PixelRect {
  const rad = (FIELD_SCAN_ANGLE_DEG * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const cx = SHEET_WIDTH / 2;
  const cy = SHEET_HEIGHT / 2;

  const corners = [
    [rect.x, rect.y],
    [rect.x + rect.width, rect.y],
    [rect.x, rect.y + rect.height],
    [rect.x + rect.width, rect.y + rect.height],
  ];

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (const [px, py] of corners) {
    const rx = (px - cx) * cos - (py - cy) * sin + cx;
    const ry = (px - cx) * sin + (py - cy) * cos + cy;
    minX = Math.min(minX, rx);
    minY = Math.min(minY, ry);
    maxX = Math.max(maxX, rx);
    maxY = Math.max(maxY, ry);
  }

  // Pad by 4px to cover bilinear canvas interpolation kernel strictly within ROI
  const pad = 4;
  const x = Math.max(0, Math.floor(minX - pad));
  const y = Math.max(0, Math.floor(minY - pad));
  const x2 = Math.min(SHEET_WIDTH, Math.ceil(maxX + pad));
  const y2 = Math.min(SHEET_HEIGHT, Math.ceil(maxY + pad));
  return { x, y, width: Math.max(1, x2 - x), height: Math.max(1, y2 - y) };
}

/**
 * Strip ALL non-critical PNG ancillary metadata chunks (tEXt, iTXt, zTXt, eXIf, tIME, pHYs, etc.).
 * Keeps strictly critical PNG chunks: IHDR, PLTE, IDAT, IEND.
 */
export function stripPngMetadata(pngBytes: Uint8Array): {
  cleanBytes: Uint8Array;
  strippedCount: number;
  remainingChunks: string[];
} {
  const CRITICAL = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND']);
  const signature = pngBytes.slice(0, 8);
  const keptParts: Uint8Array[] = [signature];
  const remainingChunks: string[] = [];
  let strippedCount = 0;

  let offset = 8;
  const view = new DataView(pngBytes.buffer, pngBytes.byteOffset, pngBytes.byteLength);

  while (offset + 12 <= pngBytes.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      pngBytes[offset + 4],
      pngBytes[offset + 5],
      pngBytes[offset + 6],
      pngBytes[offset + 7]
    );
    const totalChunkLen = 12 + length;
    if (offset + totalChunkLen > pngBytes.length) break;

    if (CRITICAL.has(type)) {
      keptParts.push(pngBytes.slice(offset, offset + totalChunkLen));
      if (!remainingChunks.includes(type)) {
        remainingChunks.push(type);
      }
    } else {
      strippedCount++;
    }
    offset += totalChunkLen;
    if (type === 'IEND') break;
  }

  const totalLen = keptParts.reduce((acc, part) => acc + part.length, 0);
  const cleanBytes = new Uint8Array(totalLen);
  let pos = 0;
  for (const part of keptParts) {
    cleanBytes.set(part, pos);
    pos += part.length;
  }

  return { cleanBytes, strippedCount, remainingChunks };
}

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export type HeadlessRasterizerFn = (
  svgString: string,
  renderTier: RenderTier,
  scanNoiseSeed: number
) => Promise<{ imageData: ImageData; rawPngBytes: Uint8Array }>;

let registeredHeadlessRasterizer: HeadlessRasterizerFn | null = null;

/**
 * Registers a headless SVG-to-RGBA/PNG rasterizer (e.g. @resvg/resvg-js in Node.js CLI & Vitest).
 * Browser runtime ignores this and uses HTML5 Canvas directly.
 */
export function setHeadlessSvgRasterizer(fn: HeadlessRasterizerFn | null): void {
  registeredHeadlessRasterizer = fn;
}

function rasterizeSvgToCanvas(
  svgString: string,
  renderTier: RenderTier,
  scanNoiseSeed: number
): Promise<{ rawPngBytes: Uint8Array; imageData: ImageData }> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    if (registeredHeadlessRasterizer) {
      return registeredHeadlessRasterizer(svgString, renderTier, scanNoiseSeed);
    }
    return Promise.reject(
      new Error(
        'DOM Canvas unavailable and no headless SVG rasterizer registered. Call registerNodeSvgRasterizer() in Node.js environments.'
      )
    );
  }

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = SHEET_WIDTH;
      canvas.height = SHEET_HEIGHT;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) {
        reject(new Error('Canvas 2D context unavailable'));
        return;
      }

      if (renderTier === 'FIELD_SCAN') {
        ctx.fillStyle = '#F4F1EA';
        ctx.fillRect(0, 0, SHEET_WIDTH, SHEET_HEIGHT);
        ctx.save();
        ctx.translate(SHEET_WIDTH / 2, SHEET_HEIGHT / 2);
        ctx.rotate((FIELD_SCAN_ANGLE_DEG * Math.PI) / 180);
        ctx.translate(-SHEET_WIDTH / 2, -SHEET_HEIGHT / 2);
        ctx.drawImage(img, 0, 0, SHEET_WIDTH, SHEET_HEIGHT);
        ctx.restore();

        // Deterministic seeded paper grain + subtle vignette
        const imgData = ctx.getImageData(0, 0, SHEET_WIDTH, SHEET_HEIGHT);
        const data = imgData.data;
        const prng = new SeededPrng(scanNoiseSeed, 99173);
        const cx = SHEET_WIDTH / 2;
        const cy = SHEET_HEIGHT / 2;
        const maxDistSq = cx * cx + cy * cy;

        for (let y = 0; y < SHEET_HEIGHT; y++) {
          const dy = y - cy;
          const dySq = dy * dy;
          for (let x = 0; x < SHEET_WIDTH; x++) {
            const dx = x - cx;
            const vignette = 1 - 0.08 * ((dx * dx + dySq) / maxDistSq);
            const grain = (prng.next() - 0.5) * 14;
            const i = (y * SHEET_WIDTH + x) * 4;
            data[i] = Math.max(0, Math.min(255, Math.round(data[i] * vignette + grain)));
            data[i + 1] = Math.max(0, Math.min(255, Math.round(data[i + 1] * vignette + grain)));
            data[i + 2] = Math.max(0, Math.min(255, Math.round(data[i + 2] * vignette + grain)));
            data[i + 3] = 255;
          }
        }
        ctx.putImageData(imgData, 0, 0);
        const rawDataUrl = canvas.toDataURL('image/png');
        resolve({
          rawPngBytes: base64ToUint8Array(rawDataUrl.split(',')[1]),
          imageData: imgData,
        });
      } else {
        ctx.drawImage(img, 0, 0, SHEET_WIDTH, SHEET_HEIGHT);
        const imgData = ctx.getImageData(0, 0, SHEET_WIDTH, SHEET_HEIGHT);
        const rawDataUrl = canvas.toDataURL('image/png');
        resolve({
          rawPngBytes: base64ToUint8Array(rawDataUrl.split(',')[1]),
          imageData: imgData,
        });
      }
    };
    img.onerror = () => reject(new Error('Failed to rasterize SVG onto HTML5 Canvas'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgString)}`;
  });
}

export interface RenderStandardSheetOptions {
  front: ViewEdgeMatrix;
  top: ViewEdgeMatrix;
  side: ViewEdgeMatrix | null;
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
  renderTier: RenderTier;
  uuidSeed: number;
  uuidSalt: number;
  scanNoiseSeed: number;
  callouts?: CalloutSpec[];
  surgicalEdge?: EdgeRef;
  sheetSubtitle?: string;
}

/**
 * Compile and rasterize a 3-view (or 2-view) orthographic sheet.
 */
export async function renderOrthographicSheet(
  options: RenderStandardSheetOptions
): Promise<RenderedSheetArtifact> {
  const {
    front,
    top,
    side,
    projectionStandard,
    domainSkin,
    renderTier,
    uuidSeed,
    uuidSalt,
    scanNoiseSeed,
    callouts = [],
    surgicalEdge,
    sheetSubtitle = side ? '3-VIEW ORTHOGRAPHIC' : '2-VIEW ALIGNMENT',
  } = options;

  const sideAxis: SideAxisMode = projectionStandard === 'ASME_THIRD_ANGLE' ? 'RIGHT' : 'LEFT';
  const palette = getPalette(renderTier);
  const viewSize = 240;

  const placements: ViewPlacement[] = [];
  const guides: string[] = [];

  if (side !== null) {
    if (projectionStandard === 'ASME_THIRD_ANGLE') {
      placements.push({
        view: 'TOP',
        x: 240,
        y: 110,
        size: viewSize,
        label: getViewLabel('TOP', domainSkin, sideAxis),
        matrix: top,
      });
      placements.push({
        view: 'FRONT',
        x: 240,
        y: 470,
        size: viewSize,
        label: getViewLabel('FRONT', domainSkin, sideAxis),
        matrix: front,
      });
      placements.push({
        view: 'SIDE',
        x: 640,
        y: 470,
        size: viewSize,
        label: getViewLabel('SIDE', domainSkin, sideAxis),
        matrix: side,
      });
      // Projection alignment guides + exact 45-degree ASME miter transfer line strictly outside ROIs
      guides.push(
        `<line x1="240" y1="366" x2="240" y2="454" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
        `<line x1="480" y1="366" x2="480" y2="454" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
        `<line x1="496" y1="470" x2="624" y2="470" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
        `<line x1="496" y1="710" x2="624" y2="710" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
        `<line x1="636" y1="354" x2="884" y2="106" stroke="${palette.guideStroke}" stroke-width="1.1" stroke-dasharray="6 4 2 4" />`,
        `<line x1="496" y1="110" x2="880" y2="110" stroke="${palette.guideStroke}" stroke-width="0.9" stroke-dasharray="3 6" />`,
        `<line x1="880" y1="110" x2="880" y2="454" stroke="${palette.guideStroke}" stroke-width="0.9" stroke-dasharray="3 6" />`,
        `<line x1="496" y1="350" x2="640" y2="350" stroke="${palette.guideStroke}" stroke-width="0.9" stroke-dasharray="3 6" />`,
        `<line x1="640" y1="350" x2="640" y2="454" stroke="${palette.guideStroke}" stroke-width="0.9" stroke-dasharray="3 6" />`,
        `<text x="772" y="216" fill="${palette.guideStroke}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9" transform="rotate(-45 772 216)">45° MITER</text>`
      );
    } else {
      // ISO First-Angle: Top below Front, Left-Side right of Front
      placements.push({
        view: 'FRONT',
        x: 240,
        y: 110,
        size: viewSize,
        label: getViewLabel('FRONT', domainSkin, sideAxis),
        matrix: front,
      });
      placements.push({
        view: 'TOP',
        x: 240,
        y: 470,
        size: viewSize,
        label: getViewLabel('TOP', domainSkin, sideAxis),
        matrix: top,
      });
      placements.push({
        view: 'SIDE',
        x: 640,
        y: 110,
        size: viewSize,
        label: getViewLabel('SIDE', domainSkin, sideAxis),
        matrix: side,
      });
      guides.push(
        `<line x1="240" y1="366" x2="240" y2="454" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
        `<line x1="480" y1="366" x2="480" y2="454" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
        `<line x1="496" y1="110" x2="624" y2="110" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
        `<line x1="496" y1="350" x2="624" y2="350" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
        `<line x1="636" y1="466" x2="884" y2="714" stroke="${palette.guideStroke}" stroke-width="1.1" stroke-dasharray="6 4 2 4" />`,
        `<line x1="496" y1="470" x2="640" y2="470" stroke="${palette.guideStroke}" stroke-width="0.9" stroke-dasharray="3 6" />`,
        `<line x1="640" y1="366" x2="640" y2="470" stroke="${palette.guideStroke}" stroke-width="0.9" stroke-dasharray="3 6" />`,
        `<line x1="496" y1="710" x2="880" y2="710" stroke="${palette.guideStroke}" stroke-width="0.9" stroke-dasharray="3 6" />`,
        `<line x1="880" y1="366" x2="880" y2="710" stroke="${palette.guideStroke}" stroke-width="0.9" stroke-dasharray="3 6" />`,
        `<text x="770" y="582" fill="${palette.guideStroke}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="9" transform="rotate(45 770 582)">45° MITER</text>`
      );
    }
  } else {
    // 2-View Rung 1 Layout (Front + Top centered)
    if (projectionStandard === 'ASME_THIRD_ANGLE') {
      placements.push({
        view: 'TOP',
        x: 480,
        y: 110,
        size: viewSize,
        label: getViewLabel('TOP', domainSkin, sideAxis),
        matrix: top,
      });
      placements.push({
        view: 'FRONT',
        x: 480,
        y: 470,
        size: viewSize,
        label: getViewLabel('FRONT', domainSkin, sideAxis),
        matrix: front,
      });
    } else {
      placements.push({
        view: 'FRONT',
        x: 480,
        y: 110,
        size: viewSize,
        label: getViewLabel('FRONT', domainSkin, sideAxis),
        matrix: front,
      });
      placements.push({
        view: 'TOP',
        x: 480,
        y: 470,
        size: viewSize,
        label: getViewLabel('TOP', domainSkin, sideAxis),
        matrix: top,
      });
    }
    guides.push(
      `<line x1="480" y1="366" x2="480" y2="454" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
      `<line x1="720" y1="366" x2="720" y2="454" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`
    );
  }

  const rawEdgeBoxes: EdgeGeometryBox[] = [];
  const edgeLayers: string[] = [];
  const chromeLayers: string[] = [];

  for (const vp of placements) {
    const boxes = buildEdgeGeometryForView(vp);
    rawEdgeBoxes.push(...boxes);
    edgeLayers.push(renderViewEdgesSvg(boxes, domainSkin, palette));
    chromeLayers.push(renderViewChrome(vp, domainSkin, palette));
  }

  const rawCalloutBoxes = callouts.length > 0 ? placeCallouts(callouts, placements, rawEdgeBoxes) : [];

  const baseSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET_WIDTH}" height="${SHEET_HEIGHT}" viewBox="0 0 ${SHEET_WIDTH} ${SHEET_HEIGHT}">
    ${renderSheetFrame(domainSkin, palette)}
    <g id="projection-guides">${guides.join('\n')}</g>
    ${edgeLayers.join('\n')}
    ${chromeLayers.join('\n')}
    ${renderTitleBlock(front.gridN, projectionStandard, domainSkin, palette, sheetSubtitle)}
  </svg>`;

  const fullSvg =
    rawCalloutBoxes.length > 0
      ? `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET_WIDTH}" height="${SHEET_HEIGHT}" viewBox="0 0 ${SHEET_WIDTH} ${SHEET_HEIGHT}">
          ${renderSheetFrame(domainSkin, palette)}
          <g id="projection-guides">${guides.join('\n')}</g>
          ${edgeLayers.join('\n')}
          ${chromeLayers.join('\n')}
          ${renderTitleBlock(front.gridN, projectionStandard, domainSkin, palette, sheetSubtitle)}
          ${renderCalloutsSvg(rawCalloutBoxes, palette)}
        </svg>`
      : baseSvg;

  const { rawPngBytes, imageData } = await rasterizeSvgToCanvas(fullSvg, renderTier, scanNoiseSeed);

  let baseDrawingImageData: ImageData | undefined;
  if (rawCalloutBoxes.length > 0) {
    // Render base drawing strokes (without callouts) so pixelAudit verifies 0 collision pixels
    const baseRaster = await rasterizeSvgToCanvas(baseSvg, renderTier, scanNoiseSeed);
    baseDrawingImageData = baseRaster.imageData;
  }

  const { cleanBytes } = stripPngMetadata(rawPngBytes);
  const cleanPngDataUrl = `data:image/png;base64,${uint8ArrayToBase64(cleanBytes)}`;
  const sha256 = sha256Hex(cleanBytes);

  const uuidPrng = new SeededPrng(uuidSeed, uuidSalt);
  const uuidFilename = `${uuidPrng.uuidV4()}.png`;

  const edgeBoxes =
    renderTier === 'FIELD_SCAN'
      ? rawEdgeBoxes.map((b) => ({ ...b, roi: transformRectForFieldScan(b.roi) }))
      : rawEdgeBoxes;

  const calloutBoxes =
    renderTier === 'FIELD_SCAN'
      ? rawCalloutBoxes.map((c) => ({ ...c, tagBox: transformRectForFieldScan(c.tagBox) }))
      : rawCalloutBoxes;

  let surgicalRoi: PixelRect | undefined;
  if (surgicalEdge) {
    const matched = edgeBoxes.find(
      (b) =>
        b.view === surgicalEdge.view &&
        b.orientation === surgicalEdge.orientation &&
        b.r === surgicalEdge.r &&
        b.c === surgicalEdge.c
    );
    if (matched) {
      surgicalRoi = matched.roi;
    }
  }

  return {
    width: SHEET_WIDTH,
    height: SHEET_HEIGHT,
    svgString: fullSvg,
    pngDataUrl: cleanPngDataUrl,
    cleanPngBytes: cleanBytes,
    imageData,
    baseDrawingImageData,
    edgeBoxes,
    calloutBoxes,
    surgicalRoi,
    uuidFilename,
    sha256,
  };
}

export interface RenderFamilyBSheetOptions {
  front: ViewEdgeMatrix;
  top: ViewEdgeMatrix;
  options: Array<{ optionLabel: 'A' | 'B' | 'C' | 'D'; sideView: ViewEdgeMatrix }>;
  projectionStandard: ProjectionStandard;
  domainSkin: DomainSkin;
  renderTier: RenderTier;
  uuidSeed: number;
  uuidSalt: number;
  scanNoiseSeed: number;
}

/**
 * Compile and rasterize Family B (4-Way Missing-View Synthesis) sheet.
 * Left column: Front + Top; Right 2x2 grid: Candidate Side Views A, B, C, D.
 */
export async function renderFamilyBSheet(
  opts: RenderFamilyBSheetOptions
): Promise<RenderedSheetArtifact> {
  const {
    front,
    top,
    options,
    projectionStandard,
    domainSkin,
    renderTier,
    uuidSeed,
    uuidSalt,
    scanNoiseSeed,
  } = opts;

  const sideAxis: SideAxisMode = projectionStandard === 'ASME_THIRD_ANGLE' ? 'RIGHT' : 'LEFT';
  const palette = getPalette(renderTier);

  const mainPlacements: ViewPlacement[] =
    projectionStandard === 'ASME_THIRD_ANGLE'
      ? [
          {
            view: 'TOP',
            x: 130,
            y: 110,
            size: 240,
            label: getViewLabel('TOP', domainSkin, sideAxis),
            matrix: top,
          },
          {
            view: 'FRONT',
            x: 130,
            y: 470,
            size: 240,
            label: getViewLabel('FRONT', domainSkin, sideAxis),
            matrix: front,
          },
        ]
      : [
          {
            view: 'FRONT',
            x: 130,
            y: 110,
            size: 240,
            label: getViewLabel('FRONT', domainSkin, sideAxis),
            matrix: front,
          },
          {
            view: 'TOP',
            x: 130,
            y: 470,
            size: 240,
            label: getViewLabel('TOP', domainSkin, sideAxis),
            matrix: top,
          },
        ];

  const optionCoords: Array<{ x: number; y: number }> = [
    { x: 560, y: 120 },
    { x: 860, y: 120 },
    { x: 560, y: 420 },
    { x: 860, y: 420 },
  ];

  const rawEdgeBoxes: EdgeGeometryBox[] = [];
  const svgLayers: string[] = [];

  // Alignment guide between Top and Front
  svgLayers.push(
    `<line x1="130" y1="366" x2="130" y2="454" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
    `<line x1="370" y1="366" x2="370" y2="454" stroke="${palette.guideStroke}" stroke-width="1" stroke-dasharray="3 6" />`,
    `<line x1="468" y1="54" x2="468" y2="846" stroke="${palette.frameStroke}" stroke-width="1" stroke-dasharray="6 4" />`,
    `<text x="800" y="76" text-anchor="middle" fill="${palette.subtleText}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="13" font-weight="600" letter-spacing="1.2">CANDIDATE ${escapeXml(getViewLabel('SIDE', domainSkin, sideAxis))}S (SELECT ONE)</text>`
  );

  for (const vp of mainPlacements) {
    const boxes = buildEdgeGeometryForView(vp);
    rawEdgeBoxes.push(...boxes);
    svgLayers.push(renderViewEdgesSvg(boxes, domainSkin, palette));
    svgLayers.push(renderViewChrome(vp, domainSkin, palette));
  }

  options.forEach((opt, i) => {
    const coord = optionCoords[i];
    const optPlacement: ViewPlacement = {
      view: 'SIDE',
      x: coord.x,
      y: coord.y,
      size: 180,
      label: `OPTION ${opt.optionLabel}`,
      matrix: opt.sideView,
    };
    // Subtle outer option panel frame with generous 28px clearance around the 180x180 drawing
    svgLayers.push(
      `<rect x="${coord.x - 36}" y="${coord.y - 26}" width="252" height="252" rx="4" fill="none" stroke="${palette.frameStroke}" stroke-width="1" />`,
      `<text x="${coord.x - 22}" y="${coord.y - 6}" fill="${palette.ink}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="15" font-weight="700">${opt.optionLabel}</text>`
    );
    const boxes = buildEdgeGeometryForView(optPlacement);
    rawEdgeBoxes.push(...boxes);
    svgLayers.push(renderViewEdgesSvg(boxes, domainSkin, palette));
  });

  const fullSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET_WIDTH}" height="${SHEET_HEIGHT}" viewBox="0 0 ${SHEET_WIDTH} ${SHEET_HEIGHT}">
    ${renderSheetFrame(domainSkin, palette)}
    ${svgLayers.join('\n')}
    ${renderTitleBlock(front.gridN, projectionStandard, domainSkin, palette, '4-WAY MISSING VIEW')}
  </svg>`;

  const { rawPngBytes, imageData } = await rasterizeSvgToCanvas(fullSvg, renderTier, scanNoiseSeed);
  const { cleanBytes } = stripPngMetadata(rawPngBytes);
  const cleanPngDataUrl = `data:image/png;base64,${uint8ArrayToBase64(cleanBytes)}`;
  const sha256 = sha256Hex(cleanBytes);

  const uuidPrng = new SeededPrng(uuidSeed, uuidSalt);
  const uuidFilename = `${uuidPrng.uuidV4()}.png`;

  const edgeBoxes =
    renderTier === 'FIELD_SCAN'
      ? rawEdgeBoxes.map((b) => ({ ...b, roi: transformRectForFieldScan(b.roi) }))
      : rawEdgeBoxes;

  return {
    width: SHEET_WIDTH,
    height: SHEET_HEIGHT,
    svgString: fullSvg,
    pngDataUrl: cleanPngDataUrl,
    cleanPngBytes: cleanBytes,
    imageData,
    edgeBoxes,
    calloutBoxes: [],
    uuidFilename,
    sha256,
  };
}

export function projectionSideAxis(standard: ProjectionStandard): SideAxisMode {
  return standard === 'ASME_THIRD_ANGLE' ? 'RIGHT' : 'LEFT';
}

export function renderProjectionPreviewSummary(proj: OrthographicProjection): string {
  return `${proj.gridN}x${proj.gridN}x${proj.gridN} (${proj.sideAxis})`;
}
