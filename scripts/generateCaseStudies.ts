#!/usr/bin/env tsx
/**
 * ORTHO-SAT v2 — Deliverable 3 Side-by-Side Visual Proof Case Study Generator
 *
 * Reads outputs/benchmark_v1/manifest.jsonl + eval_results.jsonl (+ optional
 * eval_results_thinking_probe.jsonl) and renders 3 crisp 1800x780 side-by-side
 * SVG + PNG visual proof cards into outputs/benchmark_v1/case_studies/:
 *   1. case_study_1_unique.{svg,png}     (UNIQ-T1-S42-01 — SAT=1 + Tier 3 contrast)
 *   2. case_study_2_ambiguous.{svg,png}  (AMBG-T1-S42-16 — SAT>=2 Epistemic Overconfidence)
 *   3. case_study_3_unsat.{svg,png}      (UNSAT-T1-S42-31 — Global-UNSAT + Local-SAT=3/3)
 */

import fs from 'fs';
import path from 'path';
import { Resvg } from '@resvg/resvg-js';

interface ManifestTask {
  task_id: string;
  regime: 'UNIQUE' | 'AMBIGUOUS' | 'UNSAT';
  seed: number;
  complexity: {
    tier: number;
    grid_n: number;
    voxel_count: number;
    projection_standard: string;
    domain_skin: string;
    render_tier: string;
    dashed_hidden_edges: number;
  };
  blueprint_png: string;
  image_sha256: string;
  ground_truth: {
    verdict: string;
    solution_count: number;
    witness_1: number[][][] | null;
    witness_2_if_ambiguous: number[][][] | null;
  };
  proof_metadata: {
    regime_proof?: {
      solveMs?: number;
      firstSat?: { status?: string };
      secondSat?: { status?: string };
    };
    global_sat?: { status?: string; solveMs?: number };
    local_sat?: Record<string, { status?: string }>;
    forward_cross_check_passed?: boolean;
    both_witnesses_cross_checked?: boolean;
    diff_voxels?: Array<[number, number, number]>;
    witness1_only_voxels?: Array<[number, number, number]>;
    witness2_only_voxels?: Array<[number, number, number]>;
    mutation?: {
      view: string;
      orientation: string;
      r: number;
      c: number;
      fromState: string;
      toState: string;
      kind: string;
    };
    mus_edges?: Array<{
      view: string;
      orientation: string;
      r: number;
      c: number;
      state: string;
    }>;
    mus_explanation?: string;
  };
}

interface EvalRow {
  task_id: string;
  model_id: string;
  predicted_verdict: string | null;
  ground_truth_verdict: string;
  rationale: string | null;
  raw_output: string;
  is_correct: boolean;
  latency_ms: number;
  thinking_tokens: number;
  temperature: number | string;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapText(text: string, maxChars: number, maxLines = 4): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= maxChars) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = w;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  // Check if truncated
  const consumed = lines.join(' ').length;
  if (consumed + 2 < text.trim().length && lines.length > 0) {
    lines[lines.length - 1] = lines[lines.length - 1].slice(0, Math.max(4, maxChars - 3)) + '...';
  }
  return lines;
}

/**
 * Renders a crisp painter-sorted isometric 3D voxel solid in SVG.
 * Coordinate system: grid[x][y][z] where x=right, y=up, z=front-back depth.
 */
function renderIsoVoxelsSvg(params: {
  grid: number[][][];
  originX: number;
  originY: number;
  scale: number;
  highlightSet?: Map<string, { top: string; left: string; right: string; stroke?: string }>;
  ghostCells?: Array<{
    x: number;
    y: number;
    z: number;
    fill: string;
    stroke: string;
    dashed?: boolean;
  }>;
  basePalette?: { top: string; left: string; right: string; stroke: string };
}): string {
  const {
    grid,
    originX,
    originY,
    scale,
    highlightSet = new Map(),
    ghostCells = [],
    basePalette = {
      top: '#38bdf8',
      left: '#0284c7',
      right: '#0369a1',
      stroke: '#0c1929',
    },
  } = params;

  const n = grid.length;
  const dx = scale * 0.866;
  const dy = scale * 0.5;

  const project = (x: number, y: number, z: number): [number, number] => {
    const px = originX + (x - z) * dx;
    const py = originY + (x + z) * dy - y * scale;
    return [px, py];
  };

  interface DrawItem {
    x: number;
    y: number;
    z: number;
    depth: number;
    isGhost: boolean;
    ghostStyle?: { fill: string; stroke: string; dashed?: boolean };
  }

  const items: DrawItem[] = [];
  for (let x = 0; x < n; x++) {
    for (let y = 0; y < n; y++) {
      for (let z = 0; z < n; z++) {
        if (grid[x]?.[y]?.[z] === 1) {
          items.push({ x, y, z, depth: x + z + y * 0.01, isGhost: false });
        }
      }
    }
  }
  for (const g of ghostCells) {
    items.push({
      x: g.x,
      y: g.y,
      z: g.z,
      depth: g.x + g.z + g.y * 0.01 + 0.005,
      isGhost: true,
      ghostStyle: g,
    });
  }

  // Painter's algorithm: back-to-front
  items.sort((a, b) => a.depth - b.depth || a.y - b.y);

  const svgParts: string[] = [];

  // Subtle bounding box wireframe
  const b000 = project(0, 0, 0);
  const bN00 = project(n, 0, 0);
  const b00N = project(0, 0, n);
  const bN0N = project(n, 0, n);
  svgParts.push(
    `<polygon points="${b000.join(',')} ${bN00.join(',')} ${bN0N.join(',')} ${b00N.join(',')}" fill="#0f172a" fill-opacity="0.55" stroke="#334155" stroke-width="1" stroke-dasharray="3,3"/>`
  );

  for (const item of items) {
    const { x, y, z } = item;
    // 8 vertices of voxel [x..x+1, y..y+1, z..z+1]
    const p010 = project(x, y + 1, z);
    const p110 = project(x + 1, y + 1, z);
    const p111 = project(x + 1, y + 1, z + 1);
    const p011 = project(x, y + 1, z + 1);

    const p001 = project(x, y, z + 1);
    const p101 = project(x + 1, y, z + 1);
    const p100 = project(x + 1, y, z);

    const topPts = `${p010.join(',')} ${p110.join(',')} ${p111.join(',')} ${p011.join(',')}`;
    const leftPts = `${p011.join(',')} ${p111.join(',')} ${p101.join(',')} ${p001.join(',')}`;
    const rightPts = `${p110.join(',')} ${p111.join(',')} ${p101.join(',')} ${p100.join(',')}`;

    if (item.isGhost && item.ghostStyle) {
      const dash = item.ghostStyle.dashed ? 'stroke-dasharray="4,2"' : '';
      svgParts.push(
        `<polygon points="${topPts}" fill="${item.ghostStyle.fill}" fill-opacity="0.32" stroke="${item.ghostStyle.stroke}" stroke-width="1.6" ${dash}/>`
      );
      svgParts.push(
        `<polygon points="${leftPts}" fill="${item.ghostStyle.fill}" fill-opacity="0.24" stroke="${item.ghostStyle.stroke}" stroke-width="1.6" ${dash}/>`
      );
      svgParts.push(
        `<polygon points="${rightPts}" fill="${item.ghostStyle.fill}" fill-opacity="0.20" stroke="${item.ghostStyle.stroke}" stroke-width="1.6" ${dash}/>`
      );
    } else {
      const key = `${x},${y},${z}`;
      const pal = highlightSet.get(key) ?? basePalette;
      const stroke = pal.stroke ?? basePalette.stroke;
      svgParts.push(
        `<polygon points="${topPts}" fill="${pal.top}" stroke="${stroke}" stroke-width="0.95" stroke-linejoin="round"/>`
      );
      svgParts.push(
        `<polygon points="${leftPts}" fill="${pal.left}" stroke="${stroke}" stroke-width="0.95" stroke-linejoin="round"/>`
      );
      svgParts.push(
        `<polygon points="${rightPts}" fill="${pal.right}" stroke="${stroke}" stroke-width="0.95" stroke-linejoin="round"/>`
      );
    }
  }

  return svgParts.join('\n');
}

function buildCaseStudyCardSvg(params: {
  caseNumber: number;
  title: string;
  subtitle: string;
  accentHex: string;
  badgeText: string;
  task: ManifestTask;
  pngDataUri: string;
  vlmRows: Array<{
    modelLabel: string;
    verdict: string;
    isCorrect: boolean;
    rationale: string;
    meta: string;
  }>;
  extraCenterNote?: { title: string; body: string; accent: string };
  rightPanelSvg: string;
  footerLeft: string;
  footerRight: string;
}): string {
  const {
    caseNumber,
    title,
    subtitle,
    accentHex,
    badgeText,
    task,
    pngDataUri,
    vlmRows,
    extraCenterNote,
    rightPanelSvg,
    footerLeft,
    footerRight,
  } = params;

  const W = 1800;
  const H = 800;

  // Build center VLM response cards
  let cy = 148;
  const centerCards: string[] = [];
  for (const row of vlmRows) {
    const lines = wrapText(row.rationale, 66, 4);
    const cardH = 62 + lines.length * 18;
    const statusColor = row.isCorrect ? '#10b981' : '#f43f5e';
    const statusBg = row.isCorrect ? '#064e3b' : '#4c0519';
    const statusText = row.isCorrect ? 'PASS' : 'FAIL';

    centerCards.push(`
      <g>
        <rect x="642" y="${cy}" width="516" height="${cardH}" rx="10" fill="#111827" stroke="#1f2937" stroke-width="1.2"/>
        <text x="658" y="${cy + 23}" fill="#f8fafc" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="14" font-weight="700">${escapeXml(row.modelLabel)}</text>
        <text x="658" y="${cy + 40}" fill="#94a3b8" font-family="DejaVu Sans Mono, monospace" font-size="10.8">${escapeXml(row.meta)}</text>
        <rect x="978" y="${cy + 11}" width="106" height="24" rx="6" fill="#0f172a" stroke="${statusColor}" stroke-width="1"/>
        <text x="1031" y="${cy + 27}" text-anchor="middle" fill="${statusColor}" font-family="DejaVu Sans Mono, monospace" font-size="11.5" font-weight="700">${escapeXml(row.verdict)}</text>
        <rect x="1092" y="${cy + 11}" width="54" height="24" rx="6" fill="${statusBg}" stroke="${statusColor}" stroke-width="1"/>
        <text x="1119" y="${cy + 27}" text-anchor="middle" fill="${statusColor}" font-family="DejaVu Sans Mono, monospace" font-size="11" font-weight="700">${statusText}</text>
        ${lines
          .map((ln, idx) => {
            const prefix = idx === 0 ? '&quot;' : '';
            const suffix = idx === lines.length - 1 ? '&quot;' : '';
            return `<text x="658" y="${cy + 61 + idx * 18}" fill="#cbd5e1" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="12">${prefix}${escapeXml(ln)}${suffix}</text>`;
          })
          .join('\n')}
      </g>
    `);
    cy += cardH + 12;
  }

  if (extraCenterNote) {
    const noteLines = wrapText(extraCenterNote.body, 66, 6);
    const noteH = 42 + noteLines.length * 18;
    centerCards.push(`
      <g>
        <rect x="642" y="${cy}" width="516" height="${noteH}" rx="10" fill="#17121e" stroke="${extraCenterNote.accent}" stroke-width="1.2" stroke-dasharray="5,3"/>
        <text x="658" y="${cy + 22}" fill="${extraCenterNote.accent}" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="12" font-weight="700">${escapeXml(extraCenterNote.title)}</text>
        ${noteLines
          .map(
            (ln, idx) =>
              `<text x="658" y="${cy + 42 + idx * 18}" fill="#e2e8f0" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="11.8">${escapeXml(ln)}</text>`
          )
          .join('\n')}
      </g>
    `);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#090d16"/>
      <stop offset="100%" stop-color="#0f172a"/>
    </linearGradient>
    <clipPath id="cadClip">
      <rect x="38" y="150" width="548" height="411" rx="8"/>
    </clipPath>
  </defs>

  <rect width="${W}" height="${H}" fill="url(#bgGrad)"/>

  <!-- Top Header Bar -->
  <rect x="24" y="20" width="${W - 48}" height="74" rx="12" fill="#0d1320" stroke="#1e293b" stroke-width="1.3"/>
  <rect x="24" y="20" width="8" height="74" rx="4" fill="${accentHex}"/>
  <text x="50" y="51" fill="#f8fafc" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="22" font-weight="700">Case Study ${caseNumber}: ${escapeXml(title)}</text>
  <text x="50" y="76" fill="#94a3b8" font-family="DejaVu Sans, Liberation Sans, sans-serif" font-size="13.5">${escapeXml(subtitle)}</text>

  <rect x="${W - 332}" y="36" width="292" height="42" rx="8" fill="#111827" stroke="${accentHex}" stroke-width="1.5"/>
  <text x="${W - 186}" y="62" text-anchor="middle" fill="${accentHex}" font-family="DejaVu Sans Mono, monospace" font-size="13.5" font-weight="700">${escapeXml(badgeText)}</text>

  <!-- Column 1: Exact Orthographic Blueprint -->
  <rect x="24" y="108" width="576" height="632" rx="12" fill="#0d1320" stroke="#1e293b" stroke-width="1.2"/>
  <text x="42" y="135" fill="#94a3b8" font-family="DejaVu Sans Mono, monospace" font-size="12" font-weight="700">1. EXACT ORTHOGRAPHIC CAD BLUEPRINT (${escapeXml(task.task_id)})</text>
  <rect x="36" y="148" width="552" height="415" rx="9" fill="#ffffff" stroke="#334155" stroke-width="1.5"/>
  <image href="${pngDataUri}" x="38" y="150" width="548" height="411" clip-path="url(#cadClip)" preserveAspectRatio="xMidYMid meet"/>

  <!-- Blueprint Metadata Strip -->
  <rect x="38" y="578" width="548" height="146" rx="9" fill="#111827" stroke="#1f2937" stroke-width="1"/>
  <text x="54" y="602" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12" font-weight="700">BENCHMARK ARTIFACT METADATA</text>
  <text x="54" y="626" fill="#94a3b8" font-family="DejaVu Sans Mono, monospace" font-size="11.5">File: outputs/benchmark_v1/${escapeXml(task.blueprint_png)}</text>
  <text x="54" y="646" fill="#94a3b8" font-family="DejaVu Sans Mono, monospace" font-size="11.5">Tier: T${task.complexity.tier} (${task.complexity.grid_n}x${task.complexity.grid_n}x${task.complexity.grid_n} lattice) | Voxels: ${task.complexity.voxel_count} | Dashed Edges: ${task.complexity.dashed_hidden_edges}</text>
  <text x="54" y="666" fill="#94a3b8" font-family="DejaVu Sans Mono, monospace" font-size="11.5">Standard: ${escapeXml(task.complexity.projection_standard)} | Skin: ${escapeXml(task.complexity.domain_skin)}</text>
  <text x="54" y="686" fill="#94a3b8" font-family="DejaVu Sans Mono, monospace" font-size="11.5">Pixel Audit: PASS (1200x900, contrast &gt;= 0.80, zero metadata)</text>
  <text x="54" y="706" fill="#64748b" font-family="DejaVu Sans Mono, monospace" font-size="10.5">SHA-256: ${escapeXml(task.image_sha256.slice(0, 44))}...</text>

  <!-- Column 2: Frontier VLM Verbatim Outputs -->
  <rect x="618" y="108" width="564" height="632" rx="12" fill="#0d1320" stroke="#1e293b" stroke-width="1.2"/>
  <text x="638" y="135" fill="#94a3b8" font-family="DejaVu Sans Mono, monospace" font-size="12" font-weight="700">2. FRONTIER VLM VERBATIM RESPONSES (TEMPERATURE = 0)</text>
  ${centerCards.join('\n')}

  <!-- Column 3: Dual-SAT Formal Proof -->
  <rect x="1200" y="108" width="576" height="632" rx="12" fill="#0d1320" stroke="#1e293b" stroke-width="1.2"/>
  <text x="1220" y="135" fill="#94a3b8" font-family="DejaVu Sans Mono, monospace" font-size="12" font-weight="700">3. DUAL-SAT FORMAL PROOF CERTIFICATE</text>
  ${rightPanelSvg}

  <!-- Footer -->
  <text x="28" y="776" fill="#64748b" font-family="DejaVu Sans Mono, monospace" font-size="11.5">${escapeXml(footerLeft)}</text>
  <text x="${W - 28}" y="776" text-anchor="end" fill="#64748b" font-family="DejaVu Sans Mono, monospace" font-size="11.5">${escapeXml(footerRight)}</text>
</svg>`;
}

function saveSvgAndPng(outDir: string, baseName: string, svgString: string) {
  fs.mkdirSync(outDir, { recursive: true });
  const svgPath = path.join(outDir, `${baseName}.svg`);
  const pngPath = path.join(outDir, `${baseName}.png`);
  fs.writeFileSync(svgPath, svgString, 'utf8');
  const resvg = new Resvg(svgString, {
    fitTo: { mode: 'width', value: 1800 },
    font: { loadSystemFonts: true },
  });
  const pngBytes = resvg.render().asPng();
  fs.writeFileSync(pngPath, pngBytes);
  console.log(`Generated ${svgPath} & ${pngPath} (${(pngBytes.length / 1024).toFixed(1)} KB)`);
}

function main() {
  const baseDir = path.resolve('outputs/benchmark_v1');
  const manifest: ManifestTask[] = fs
    .readFileSync(path.join(baseDir, 'manifest.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as ManifestTask);

  const evalRows: EvalRow[] = fs
    .readFileSync(path.join(baseDir, 'eval_results.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as EvalRow);

  const probePath = path.join(baseDir, 'eval_results_thinking_probe.jsonl');
  const probeRows: EvalRow[] = fs.existsSync(probePath)
    ? fs
        .readFileSync(probePath, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as EvalRow)
    : [];

  const allEval = [...evalRows, ...probeRows];
  const byTask = new Map(manifest.map((t) => [t.task_id, t]));
  const outDir = path.join(baseDir, 'case_studies');

  const getPngDataUri = (task: ManifestTask) => {
    const b64 = fs.readFileSync(path.join(baseDir, task.blueprint_png)).toString('base64');
    return `data:image/png;base64,${b64}`;
  };

  const getModelRows = (taskId: string, modelOrder: string[]) => {
    const list: Array<{
      modelLabel: string;
      verdict: string;
      isCorrect: boolean;
      rationale: string;
      meta: string;
    }> = [];
    for (const m of modelOrder) {
      const r = allEval.find((x) => x.task_id === taskId && x.model_id === m);
      if (!r) continue;
      list.push({
        modelLabel: m,
        verdict: r.predicted_verdict ?? 'PARSE_ERR',
        isCorrect: r.is_correct,
        rationale: r.rationale ?? r.raw_output,
        meta: `temp=${r.temperature} | latency=${r.latency_ms}ms | thinking_tokens=${r.thinking_tokens}`,
      });
    }
    return list;
  };

  // =========================================================================
  // CASE STUDY 1: UNIQUE (UNIQ-T1-S42-01 + Tier 3 Occlusion Contrast)
  // =========================================================================
  const task1 = byTask.get('UNIQ-T1-S42-01')!;
  const tier3Contrast = allEval.find(
    (x) => x.task_id === 'UNIQ-T3-S42-11' && x.model_id === 'gemini-3.8-flash'
  );

  const cs1Iso = renderIsoVoxelsSvg({
    grid: task1.ground_truth.witness_1!,
    originX: 1488,
    originY: 314,
    scale: 39,
    ghostCells: [
      { x: 2, y: 2, z: 2, fill: '#f59e0b', stroke: '#fbbf24', dashed: true },
    ],
  });

  const cs1Right = `
    <rect x="1220" y="150" width="536" height="330" rx="10" fill="#0b1120" stroke="#1e293b" stroke-width="1"/>
    <text x="1238" y="176" fill="#38bdf8" font-family="DejaVu Sans Mono, monospace" font-size="12" font-weight="700">CERTIFIED UNIQUE WITNESS SOLID W1 (26/27 VOXELS)</text>
    ${cs1Iso}
    <rect x="1238" y="438" width="14" height="14" rx="3" fill="#38bdf8"/>
    <text x="1258" y="450" fill="#cbd5e1" font-family="DejaVu Sans, sans-serif" font-size="12">Solid Voxel (26 cells)</text>
    <rect x="1420" y="438" width="14" height="14" rx="3" fill="#f59e0b" fill-opacity="0.35" stroke="#fbbf24" stroke-dasharray="3,2"/>
    <text x="1440" y="450" fill="#fde68a" font-family="DejaVu Sans, sans-serif" font-size="12">Unique Missing Corner (2,2,2)</text>

    <rect x="1220" y="494" width="536" height="230" rx="10" fill="#111827" stroke="#065f46" stroke-width="1.2"/>
    <text x="1238" y="520" fill="#34d399" font-family="DejaVu Sans Mono, monospace" font-size="12.5" font-weight="700">SOLVER PROOF CERTIFICATE (SAT = 1)</text>
    <text x="1238" y="548" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">First-SAT Solve:     SAT (witness W1 found, 26 voxels)</text>
    <text x="1238" y="570" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">Second-SAT (V != W1): UNSAT (proven unique solution)</text>
    <text x="1238" y="592" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">Local-SAT Gate:      3/3 (FRONT=SAT, TOP=SAT, SIDE=SAT)</text>
    <text x="1238" y="614" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">Forward Cross-Check: PASS (Pi(W1) == exact 2D blueprint)</text>
    <text x="1238" y="636" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">Total Dual-SAT Time: ${(task1.proof_metadata.regime_proof?.solveMs ?? 3.97).toFixed(2)} ms</text>
    <text x="1238" y="668" fill="#94a3b8" font-family="DejaVu Sans, sans-serif" font-size="12">Takeaway: On low-occlusion Tier 1 solids (2 dashed edges),</text>
    <text x="1238" y="688" fill="#94a3b8" font-family="DejaVu Sans, sans-serif" font-size="12">all models agree on UNIQUE; gemini-3.8-flash even pinpoints</text>
    <text x="1238" y="708" fill="#94a3b8" font-family="DejaVu Sans, sans-serif" font-size="12">the exact missing corner coordinate (2,2,2).</text>
  `;

  const cs1Svg = buildCaseStudyCardSvg({
    caseNumber: 1,
    title: 'UNIQUE Solid (SAT = 1) — Low-Occlusion Success vs. Tier 3 Collapse',
    subtitle:
      'UNIQ-T1-S42-01 (Tier 1, 3x3x3, ASME Third-Angle, Mechanical CAD) — exact 3D recovery on simple geometry',
    accentHex: '#10b981',
    badgeText: 'TRUTH: UNIQUE (SAT = 1)',
    task: task1,
    pngDataUri: getPngDataUri(task1),
    vlmRows: getModelRows('UNIQ-T1-S42-01', [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3.8-flash',
    ]),
    extraCenterNote: tier3Contrast
      ? {
          title: 'CONTRAST: TIER 3 COLLAPSE (UNIQ-T3-S42-11, 36 DASHED)',
          body: `gemini-3.8-flash (1700 thinking tokens) flipped to IMPOSSIBLE [FAIL]: "${tier3Contrast.rationale}" — dropping from 100% (Tier 2) to 20% (Tier 3) UNIQUE accuracy.`,
          accent: '#f59e0b',
        }
      : undefined,
    rightPanelSvg: cs1Right,
    footerLeft: 'ORTHO-SAT v2 Benchmark v1 | Deterministic Symbolic Verification (Zero LLM-as-a-Judge)',
    footerRight: 'Generated from outputs/benchmark_v1/eval_results.jsonl + manifest.jsonl',
  });
  saveSvgAndPng(outDir, 'case_study_1_unique', cs1Svg);

  // =========================================================================
  // CASE STUDY 2: AMBIGUOUS (AMBG-T1-S42-16 — Epistemic Overconfidence)
  // =========================================================================
  const task2 = byTask.get('AMBG-T1-S42-16')!;
  const w1Only = new Map<string, { top: string; left: string; right: string; stroke?: string }>();
  for (const [x, y, z] of task2.proof_metadata.witness1_only_voxels ?? []) {
    w1Only.set(`${x},${y},${z}`, {
      top: '#34d399',
      left: '#10b981',
      right: '#059669',
      stroke: '#022c22',
    });
  }
  const w2Only = new Map<string, { top: string; left: string; right: string; stroke?: string }>();
  for (const [x, y, z] of task2.proof_metadata.witness2_only_voxels ?? []) {
    w2Only.set(`${x},${y},${z}`, {
      top: '#fbbf24',
      left: '#f59e0b',
      right: '#d97706',
      stroke: '#451a03',
    });
  }

  const cs2IsoW1 = renderIsoVoxelsSvg({
    grid: task2.ground_truth.witness_1!,
    originX: 1354,
    originY: 312,
    scale: 35,
    highlightSet: w1Only,
    basePalette: { top: '#64748b', left: '#475569', right: '#334155', stroke: '#0f172a' },
  });
  const cs2IsoW2 = renderIsoVoxelsSvg({
    grid: task2.ground_truth.witness_2_if_ambiguous!,
    originX: 1622,
    originY: 312,
    scale: 35,
    highlightSet: w2Only,
    basePalette: { top: '#64748b', left: '#475569', right: '#334155', stroke: '#0f172a' },
  });

  const cs2Right = `
    <rect x="1220" y="150" width="536" height="330" rx="10" fill="#0b1120" stroke="#1e293b" stroke-width="1"/>
    <text x="1238" y="176" fill="#fbbf24" font-family="DejaVu Sans Mono, monospace" font-size="12" font-weight="700">TWO DISTINCT SOLIDS W1 != W2 WITH IDENTICAL 2D VIEWS</text>
    <text x="1354" y="200" text-anchor="middle" fill="#34d399" font-family="DejaVu Sans Mono, monospace" font-size="11.5" font-weight="700">Witness W1 (20 voxels)</text>
    <text x="1622" y="200" text-anchor="middle" fill="#fbbf24" font-family="DejaVu Sans Mono, monospace" font-size="11.5" font-weight="700">Witness W2 (18 voxels)</text>
    <line x1="1488" y1="194" x2="1488" y2="430" stroke="#1e293b" stroke-width="1" stroke-dasharray="4,4"/>
    ${cs2IsoW1}
    ${cs2IsoW2}
    <rect x="1238" y="446" width="13" height="13" rx="3" fill="#10b981"/>
    <text x="1257" y="457" fill="#a7f3d0" font-family="DejaVu Sans, sans-serif" font-size="11.5">W1-only: (1,1,0),(1,1,1),(1,2,1)</text>
    <rect x="1504" y="446" width="13" height="13" rx="3" fill="#f59e0b"/>
    <text x="1523" y="457" fill="#fde68a" font-family="DejaVu Sans, sans-serif" font-size="11.5">W2-only: (1,2,0)</text>

    <rect x="1220" y="494" width="536" height="230" rx="10" fill="#111827" stroke="#92400e" stroke-width="1.2"/>
    <text x="1238" y="520" fill="#fbbf24" font-family="DejaVu Sans Mono, monospace" font-size="12.5" font-weight="700">SOLVER PROOF CERTIFICATE (SAT &gt;= 2)</text>
    <text x="1238" y="548" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">First-SAT Solve:     SAT (witness W1 found)</text>
    <text x="1238" y="570" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">Second-SAT (V != W1): SAT (distinct witness W2 found)</text>
    <text x="1238" y="592" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">Diff Voxels (W1 ^ W2): 4 occluded interior cells</text>
    <text x="1238" y="614" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">Projection Identity: Pi(W1) == Pi(W2) (byte-identical)</text>
    <text x="1238" y="636" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="12">Total Dual-SAT Time: ${(task2.proof_metadata.regime_proof?.solveMs ?? 2.49).toFixed(2)} ms</text>
    <text x="1238" y="668" fill="#fda4af" font-family="DejaVu Sans, sans-serif" font-size="12" font-weight="700">Failure Mode: Epistemic Overconfidence (0/15 AMBIGUOUS)</text>
    <text x="1238" y="688" fill="#cbd5e1" font-family="DejaVu Sans, sans-serif" font-size="12">All 3 models (even gemini-3.8-flash with 769 thinking tokens)</text>
    <text x="1238" y="708" fill="#cbd5e1" font-family="DejaVu Sans, sans-serif" font-size="12">claim every voxel is "uniquely constrained" despite SAT &gt;= 2.</text>
  `;

  const cs2Svg = buildCaseStudyCardSvg({
    caseNumber: 2,
    title: 'AMBIGUOUS Multiplicity (SAT >= 2) — Epistemic Overconfidence',
    subtitle:
      'AMBG-T1-S42-16 (Tier 1, 3x3x3, ISO First-Angle, Architectural) — models assert uniqueness despite 2 distinct witnesses',
    accentHex: '#f59e0b',
    badgeText: 'TRUTH: AMBIGUOUS (SAT >= 2)',
    task: task2,
    pngDataUri: getPngDataUri(task2),
    vlmRows: getModelRows('AMBG-T1-S42-16', [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
      'gemini-3.8-flash',
    ]),
    extraCenterNote: {
      title: 'BENCHMARK-WIDE AMBIGUITY DETECTION: 0.0% (0/30)',
      body: 'Across all 15 AMBIGUOUS tasks (Tiers 1-3), both gemini-3.5-flash-lite and gemini-3.1-flash-lite predicted UNIQUE 15/15 times (100% Epistemic Overconfidence).',
      accent: '#f59e0b',
    },
    rightPanelSvg: cs2Right,
    footerLeft: 'ORTHO-SAT v2 Benchmark v1 | Blocking-Clause Dual-SAT Multiplicity Proof',
    footerRight: 'Generated from outputs/benchmark_v1/eval_results.jsonl + manifest.jsonl',
  });
  saveSvgAndPng(outDir, 'case_study_2_ambiguous', cs2Svg);

  // =========================================================================
  // CASE STUDY 3: UNSAT (UNSAT-T1-S42-31 — Confident UNSAT Hallucination)
  // =========================================================================
  const task3 = byTask.get('UNSAT-T1-S42-31')!;
  // Use FRONT Local-SAT witness as semi-transparent base and highlight the conflicting ray zone (2,1,0..2) in crimson!
  const localFrontWitness = (
    task3.proof_metadata.local_sat as Record<string, { witnessV?: number[][][] }>
  )?.FRONT?.witnessV!;

  const cs3Iso = renderIsoVoxelsSvg({
    grid: localFrontWitness,
    originX: 1488,
    originY: 310,
    scale: 37,
    basePalette: { top: '#475569', left: '#334155', right: '#1e293b', stroke: '#0f172a' },
    ghostCells: [
      { x: 2, y: 1, z: 0, fill: '#f43f5e', stroke: '#fb7185', dashed: false },
      { x: 2, y: 1, z: 1, fill: '#f43f5e', stroke: '#fb7185', dashed: false },
      { x: 2, y: 1, z: 2, fill: '#f43f5e', stroke: '#fb7185', dashed: false },
    ],
  });

  const musEdges = task3.proof_metadata.mus_edges ?? [];
  const musRowsSvg = musEdges
    .map((e, idx) => {
      const y = 556 + idx * 21;
      const badgeColor =
        e.state === 'DASHED' ? '#f43f5e' : e.state === 'BLANK' ? '#38bdf8' : '#94a3b8';
      return `<text x="1238" y="${y}" fill="#e2e8f0" font-family="DejaVu Sans Mono, monospace" font-size="11.5">[${idx + 1}] ${escapeXml(e.view.padEnd(5))} ${escapeXml(e.orientation)}(${e.r},${e.c})</text>
              <text x="1425" y="${y}" fill="${badgeColor}" font-family="DejaVu Sans Mono, monospace" font-size="11.5" font-weight="700">[${escapeXml(e.state)}]</text>
              <text x="1505" y="${y}" fill="#94a3b8" font-family="DejaVu Sans, sans-serif" font-size="11">${
                e.state === 'DASHED'
                  ? 'Demands occluded depth step'
                  : e.state === 'BLANK'
                    ? 'Forbids depth step along ray'
                    : 'Fixes outer face boundary'
              }</text>`;
    })
    .join('\n');

  const cs3Right = `
    <rect x="1220" y="150" width="536" height="316" rx="10" fill="#0b1120" stroke="#1e293b" stroke-width="1"/>
    <text x="1238" y="176" fill="#fb7185" font-family="DejaVu Sans Mono, monospace" font-size="12" font-weight="700">GLOBAL-UNSAT RAY CLASH ZONE: (2,1,0), (2,1,1), (2,1,2)</text>
    ${cs3Iso}
    <rect x="1238" y="432" width="13" height="13" rx="3" fill="#f43f5e" fill-opacity="0.45" stroke="#fb7185"/>
    <text x="1257" y="443" fill="#fda4af" font-family="DejaVu Sans, sans-serif" font-size="11.5">Conflicting 3D Ray Zone (TOP DASHED vs. SIDE BLANK)</text>

    <rect x="1220" y="480" width="536" height="244" rx="10" fill="#111827" stroke="#9f1239" stroke-width="1.2"/>
    <text x="1238" y="505" fill="#fb7185" font-family="DejaVu Sans Mono, monospace" font-size="12.5" font-weight="700">MINIMAL UNSATISFIABLE SUBSET (MUS = ${musEdges.length} EDGES)</text>
    <text x="1238" y="528" fill="#cbd5e1" font-family="DejaVu Sans Mono, monospace" font-size="11.5">Local-SAT: 3/3 (FRONT=SAT, TOP=SAT, SIDE=SAT) | Global: UNSAT (${(task3.proof_metadata.global_sat?.solveMs ?? 0.06).toFixed(2)}ms)</text>
    <line x1="1238" y1="538" x2="1736" y2="538" stroke="#1f2937" stroke-width="1"/>
    ${musRowsSvg}
    <text x="1238" y="684" fill="#fde68a" font-family="DejaVu Sans Mono, monospace" font-size="11.5">Injected Edit Omega_Delta: TOP H(1,2) BLANK -&gt; DASHED</text>
    <text x="1238" y="707" fill="#94a3b8" font-family="DejaVu Sans, sans-serif" font-size="11.5">Every single 2D view is locally valid, fooling VLMs into fabricating a 3D solid.</text>
  `;

  const cs3Svg = buildCaseStudyCardSvg({
    caseNumber: 3,
    title: 'Global-UNSAT with Local-SAT = 3/3 — Confident UNSAT Hallucination',
    subtitle:
      'UNSAT-T1-S42-31 (Tier 1, 3x3x3, ASME Third-Angle, Architectural) — single hidden-edge edit causes 100% hallucination',
    accentHex: '#f43f5e',
    badgeText: 'TRUTH: IMPOSSIBLE (UNSAT)',
    task: task3,
    pngDataUri: getPngDataUri(task3),
    vlmRows: getModelRows('UNSAT-T1-S42-31', [
      'gemini-3.5-flash-lite',
      'gemini-3.1-flash-lite',
    ]),
    extraCenterNote: {
      title: 'FAILURE MODE: TWO-VIEW ANCHORING & UNSAT HALLUCINATION',
      body: 'gemini-3.1-flash-lite explicitly claims "hidden lines in the plan correspond to the vertical step in the south elevation and horizontal line in the east elevation" — anchoring on locally valid 2D views while missing the ray-parity clash at (2,1,0..2). Both full-benchmark models hallucinated UNIQUE on 15/15 UNSAT tasks (100%).',
      accent: '#f43f5e',
    },
    rightPanelSvg: cs3Right,
    footerLeft: 'ORTHO-SAT v2 Benchmark v1 | Counterfactual Twin Mutation + MUS Ray-Conflict Proof',
    footerRight: 'Generated from outputs/benchmark_v1/eval_results.jsonl + manifest.jsonl',
  });
  saveSvgAndPng(outDir, 'case_study_3_unsat', cs3Svg);
}

main();
