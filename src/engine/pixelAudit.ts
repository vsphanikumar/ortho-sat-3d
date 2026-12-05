import {
  EdgeGeometryBox,
  PixelAuditReport,
  PixelRect,
  RenderTier,
  RenderedSheetArtifact,
} from './types';
import { stripPngMetadata } from './renderer';

/**
 * Module 6: Post-Render Pixel Sufficiency & Anti-Shortcut Gate.
 * Inspects FINAL rasterized PNG ImageData (never SVG geometry alone).
 * Enforces strict DROP-NEVER-EDIT policy.
 */

function pixelLuminance(data: Uint8ClampedArray, idx: number): number {
  return 0.2126 * data[idx] + 0.7152 * data[idx + 1] + 0.0722 * data[idx + 2];
}

function isDarkModeTier(renderTier: RenderTier): boolean {
  return renderTier === 'CLEAN_CAD_DARK';
}

function getContrastThreshold(renderTier: RenderTier): number {
  return renderTier === 'FIELD_SCAN' ? 0.55 : 0.8;
}

/**
 * Measure local Michelson contrast (L_max - L_min) / (L_max + L_min) inside a causal edge ROI.
 */
function computeRoiMichelsonContrast(imageData: ImageData, roi: PixelRect): number {
  const { width, height, data } = imageData;
  const x0 = Math.max(0, Math.floor(roi.x));
  const y0 = Math.max(0, Math.floor(roi.y));
  const x1 = Math.min(width - 1, Math.ceil(roi.x + roi.width));
  const y1 = Math.min(height - 1, Math.ceil(roi.y + roi.height));

  let lMin = 255;
  let lMax = 0;

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const idx = (y * width + x) * 4;
      const lum = pixelLuminance(data, idx);
      if (lum < lMin) lMin = lum;
      if (lum > lMax) lMax = lum;
    }
  }

  if (lMax + lMin <= 1e-6) return 0;
  return (lMax - lMin) / (lMax + lMin);
}

/**
 * Measure perpendicular stroke width (in actual raster pixels) along a rendered SOLID/DASHED edge.
 */
function measureEdgeStrokeWidthPx(
  imageData: ImageData,
  edge: EdgeGeometryBox,
  renderTier: RenderTier
): number {
  const { width, height, data } = imageData;
  const darkBg = isDarkModeTier(renderTier);
  const midLum = 128;
  const isInk = (x: number, y: number): boolean => {
    if (x < 0 || x >= width || y < 0 || y >= height) return false;
    const lum = pixelLuminance(data, (y * width + x) * 4);
    return darkBg ? lum > midLum : lum < midLum;
  };

  // Sample interior cross-sections perpendicular to the edge (4px clear of corner T-junctions)
  const samples: number[] = [];
  const xStart = edge.roi.x + 10;
  const xEnd = edge.roi.x + edge.roi.width - 10;
  const yStart = edge.roi.y + 10;
  const yEnd = edge.roi.y + edge.roi.height - 10;

  if (edge.orientation === 'H') {
    const steps = 7;
    for (let s = 1; s <= steps; s++) {
      const sx = Math.round(xStart + ((xEnd - xStart) * s) / (steps + 1));
      let maxRun = 0;
      let curRun = 0;
      for (let y = Math.max(0, Math.floor(edge.roi.y)); y <= Math.min(height - 1, Math.ceil(edge.roi.y + edge.roi.height)); y++) {
        if (isInk(sx, y)) {
          curRun++;
          if (curRun > maxRun) maxRun = curRun;
        } else {
          curRun = 0;
        }
      }
      if (maxRun > 0) samples.push(maxRun);
    }
  } else {
    const steps = 7;
    for (let s = 1; s <= steps; s++) {
      const sy = Math.round(yStart + ((yEnd - yStart) * s) / (steps + 1));
      let maxRun = 0;
      let curRun = 0;
      for (let x = Math.max(0, Math.floor(edge.roi.x)); x <= Math.min(width - 1, Math.ceil(edge.roi.x + edge.roi.width)); x++) {
        if (isInk(x, sy)) {
          curRun++;
          if (curRun > maxRun) maxRun = curRun;
        } else {
          curRun = 0;
        }
      }
      if (maxRun > 0) samples.push(maxRun);
    }
  }

  if (samples.length === 0) return 0;
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

/**
 * Measure minimum dash-gap clearance (in actual raster pixels) along a rendered DASHED edge.
 */
function measureDashGapClearancePx(
  imageData: ImageData,
  edge: EdgeGeometryBox,
  renderTier: RenderTier
): number | null {
  const { width, height, data } = imageData;
  const darkBg = isDarkModeTier(renderTier);
  const midLum = 128;

  const isInk = (x: number, y: number): boolean => {
    if (x < 0 || x >= width || y < 0 || y >= height) return false;
    const lum = pixelLuminance(data, (y * width + x) * 4);
    return darkBg ? lum > midLum : lum < midLum;
  };

  // Scan along the edge's longitudinal axis inside its ROI (4px clear of perpendicular corner caps)
  const profile: boolean[] = [];

  if (edge.orientation === 'H') {
    const cy = Math.round(edge.roi.y + edge.roi.height / 2);
    const x0 = Math.max(0, Math.floor(edge.roi.x + 10));
    const x1 = Math.min(width - 1, Math.ceil(edge.roi.x + edge.roi.width - 10));
    for (let x = x0; x <= x1; x++) {
      let hit = false;
      const band = renderTier === 'FIELD_SCAN' ? 6 : 2;
      for (let dy = -band; dy <= band; dy++) {
        if (isInk(x, cy + dy)) {
          hit = true;
          break;
        }
      }
      profile.push(hit);
    }
  } else {
    const cx = Math.round(edge.roi.x + edge.roi.width / 2);
    const y0 = Math.max(0, Math.floor(edge.roi.y + 10));
    const y1 = Math.min(height - 1, Math.ceil(edge.roi.y + edge.roi.height - 10));
    for (let y = y0; y <= y1; y++) {
      let hit = false;
      const band = renderTier === 'FIELD_SCAN' ? 6 : 2;
      for (let dx = -band; dx <= band; dx++) {
        if (isInk(cx + dx, y)) {
          hit = true;
          break;
        }
      }
      profile.push(hit);
    }
  }

  // Extract strictly interior gaps (false runs bounded on BOTH sides by true runs)
  const gaps: number[] = [];
  let seenInk = false;
  let curGap = 0;

  for (let i = 0; i < profile.length; i++) {
    if (profile[i]) {
      if (seenInk && curGap > 0) {
        gaps.push(curGap);
      }
      seenInk = true;
      curGap = 0;
    } else if (seenInk) {
      curGap++;
    }
  }

  if (gaps.length === 0) return 0;
  return Math.min(...gaps);
}

/**
 * Count drawing-stroke ink pixels colliding inside callout tag bounding boxes.
 * Uses baseDrawingImageData (rendered without callouts) so ink pixels are strictly drawing strokes.
 */
function measureCalloutCollisionPixels(
  artifact: RenderedSheetArtifact,
  renderTier: RenderTier
): number {
  if (artifact.calloutBoxes.length === 0 || !artifact.baseDrawingImageData) {
    return 0;
  }

  const { width, height, data } = artifact.baseDrawingImageData;
  const darkBg = isDarkModeTier(renderTier);
  // Strict ink threshold (distinguishes drawing strokes from sheet background & paper grain)
  let collisions = 0;

  for (const box of artifact.calloutBoxes) {
    const r = box.tagBox;
    const x0 = Math.max(0, Math.floor(r.x));
    const y0 = Math.max(0, Math.floor(r.y));
    const x1 = Math.min(width - 1, Math.ceil(r.x + r.width));
    const y1 = Math.min(height - 1, Math.ceil(r.y + r.height));

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const lum = pixelLuminance(data, (y * width + x) * 4);
        if (darkBg ? lum > 100 : lum < 120) {
          collisions++;
        }
      }
    }
  }

  return collisions;
}

/**
 * Audit a single rasterized PNG artifact against all Module 6 gates.
 */
export function auditSingleSheet(
  artifact: RenderedSheetArtifact,
  renderTier: RenderTier
): PixelAuditReport {
  const reasonCodes: string[] = [];
  const contrastThreshold = getContrastThreshold(renderTier);

  const activeEdges = artifact.edgeBoxes.filter((e) => e.state !== 'BLANK');
  const cadStrokeImage = artifact.baseDrawingImageData ?? artifact.imageData;

  let minStrokeWidthPx = Number.POSITIVE_INFINITY;
  let minDashGapPx: number | null = null;
  let minMichelsonContrast = Number.POSITIVE_INFINITY;

  for (const edge of activeEdges) {
    const contrast = computeRoiMichelsonContrast(artifact.imageData, edge.roi);
    if (contrast < minMichelsonContrast) {
      minMichelsonContrast = contrast;
    }

    const strokeW = measureEdgeStrokeWidthPx(cadStrokeImage, edge, renderTier);
    if (strokeW < minStrokeWidthPx) {
      minStrokeWidthPx = strokeW;
    }

    if (edge.state === 'DASHED') {
      const gap = measureDashGapClearancePx(cadStrokeImage, edge, renderTier);
      if (gap !== null) {
        minDashGapPx = minDashGapPx === null ? gap : Math.min(minDashGapPx, gap);
      }
    }
  }

  if (!Number.isFinite(minStrokeWidthPx)) minStrokeWidthPx = 0;
  if (!Number.isFinite(minMichelsonContrast)) minMichelsonContrast = 0;

  if (minStrokeWidthPx < 2) {
    reasonCodes.push(`STROKE_WIDTH_TOO_THIN(${minStrokeWidthPx}px<2px)`);
  }
  if (minDashGapPx !== null && minDashGapPx < 5) {
    reasonCodes.push(`DASH_GAP_BELOW_5PX(${minDashGapPx}px<5px)`);
  }
  if (minMichelsonContrast < contrastThreshold) {
    reasonCodes.push(
      `MICHELSON_CONTRAST_LOW(${minMichelsonContrast.toFixed(3)}<${contrastThreshold.toFixed(2)})`
    );
  }

  const calloutCollisionPixels = measureCalloutCollisionPixels(artifact, renderTier);
  if (calloutCollisionPixels > 0) {
    reasonCodes.push(`CALLOUT_PIXEL_COLLISION(${calloutCollisionPixels}px)`);
  }

  // Verify PNG binary has zero ancillary metadata chunks
  const chunkCheck = stripPngMetadata(artifact.cleanPngBytes);
  if (chunkCheck.strippedCount > 0) {
    reasonCodes.push(`UNSTRIPPED_PNG_METADATA(${chunkCheck.strippedCount})`);
  }

  return {
    status: reasonCodes.length === 0 ? 'PASS' : 'DROP',
    reasonCodes,
    minStrokeWidthPx,
    minDashGapPx,
    minMichelsonContrast,
    contrastThreshold,
    calloutCollisionPixels,
    outsideRoiMaxPixelDiff: null,
    insideRoiChangedPixels: null,
    metadataChunksStripped: chunkCheck.strippedCount,
    remainingPngChunks: chunkCheck.remainingChunks,
    sha256: artifact.sha256,
    uuidFilename: artifact.uuidFilename,
  };
}

/**
 * Audit a Family A counterfactual twin pair (Twin A vs Twin B).
 * Verifies:
 *  - Both individual sheets pass stroke, dash-gap, Michelson contrast, and metadata checks
 *  - Exact outsideRoiMaxPixelDiff === 0 everywhere outside the single edited edge ROI
 *  - Non-zero visible pixel change strictly inside the surgical ROI
 */
export function auditCounterfactualTwinPair(
  twinA: RenderedSheetArtifact,
  twinB: RenderedSheetArtifact,
  surgicalRoi: PixelRect,
  renderTier: RenderTier
): {
  auditA: PixelAuditReport;
  auditB: PixelAuditReport;
  pairAudit: PixelAuditReport;
} {
  const auditA = auditSingleSheet(twinA, renderTier);
  const auditB = auditSingleSheet(twinB, renderTier);

  const reasonCodes: string[] = [...auditA.reasonCodes, ...auditB.reasonCodes];

  const dataA = twinA.imageData.data;
  const dataB = twinB.imageData.data;
  const w = twinA.width;
  const h = twinA.height;

  const rx0 = Math.floor(surgicalRoi.x);
  const ry0 = Math.floor(surgicalRoi.y);
  const rx1 = Math.ceil(surgicalRoi.x + surgicalRoi.width);
  const ry1 = Math.ceil(surgicalRoi.y + surgicalRoi.height);

  let outsideRoiMaxPixelDiff = 0;
  let insideRoiChangedPixels = 0;

  for (let y = 0; y < h; y++) {
    const inY = y >= ry0 && y <= ry1;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const dr = Math.abs(dataA[idx] - dataB[idx]);
      const dg = Math.abs(dataA[idx + 1] - dataB[idx + 1]);
      const db = Math.abs(dataA[idx + 2] - dataB[idx + 2]);
      const da = Math.abs(dataA[idx + 3] - dataB[idx + 3]);
      const maxD = Math.max(dr, dg, db, da);

      if (inY && x >= rx0 && x <= rx1) {
        if (maxD > 16) insideRoiChangedPixels++;
      } else if (maxD > outsideRoiMaxPixelDiff) {
        outsideRoiMaxPixelDiff = maxD;
      }
    }
  }

  if (outsideRoiMaxPixelDiff !== 0) {
    reasonCodes.push(`OUTSIDE_ROI_PIXEL_LEAK(${outsideRoiMaxPixelDiff})`);
  }
  if (insideRoiChangedPixels === 0) {
    reasonCodes.push('SURGICAL_ROI_NO_VISIBLE_DIFF');
  }
  if (twinA.sha256 === twinB.sha256) {
    reasonCodes.push('IDENTICAL_TWIN_HASH');
  }

  const minDash =
    auditA.minDashGapPx !== null && auditB.minDashGapPx !== null
      ? Math.min(auditA.minDashGapPx, auditB.minDashGapPx)
      : auditA.minDashGapPx ?? auditB.minDashGapPx;

  const pairAudit: PixelAuditReport = {
    status: reasonCodes.length === 0 ? 'PASS' : 'DROP',
    reasonCodes,
    minStrokeWidthPx: Math.min(auditA.minStrokeWidthPx, auditB.minStrokeWidthPx),
    minDashGapPx: minDash,
    minMichelsonContrast: Math.min(auditA.minMichelsonContrast, auditB.minMichelsonContrast),
    contrastThreshold: auditA.contrastThreshold,
    calloutCollisionPixels: auditA.calloutCollisionPixels + auditB.calloutCollisionPixels,
    outsideRoiMaxPixelDiff,
    insideRoiChangedPixels,
    metadataChunksStripped: auditA.metadataChunksStripped + auditB.metadataChunksStripped,
    remainingPngChunks: auditA.remainingPngChunks,
    sha256: twinB.sha256,
    uuidFilename: twinB.uuidFilename,
  };

  return { auditA, auditB, pairAudit };
}
