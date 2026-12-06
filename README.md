# ORTHO-SAT v2 — Deterministic Visual Task Factory for 3D Orthographic Reasoning

**ORTHO-SAT v2** is a formal-verification visual benchmark factory built for **Track 2: Visual Task Factory**. Rather than relying on diffusion image generation, manual drawing annotation, or LLM-as-a-judge grading, ORTHO-SAT compiles bitwise-reproducible CAD & architectural orthographic blueprints directly from a discrete 3D voxel geometry kernel, certifies every task via an exact **Dual-SAT** solver (`Global-SAT` vs. `Global-UNSAT + Local-SAT` + **Minimal Unsatisfiable Subset (MUS)** proof), and enforces pixel-level anti-shortcut invariants on the final rasterized PNGs.

> **📊 Empirical Evaluation Report (Deliverable 3):** Read [**`FINDINGS.md`**](FINDINGS.md) for the complete 45-task Benchmark v1 scoreboard (`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, and `gemini-3.8-flash` thinking probe at `temperature: 0`), quantitative failure taxonomy (*100% Confident UNSAT Hallucination*, *100% Epistemic Overconfidence*, *-80 pp Tier 3 Occlusion Depth Collapse*), and **3 side-by-side visual proof case studies** ([`outputs/benchmark_v1/case_studies/`](outputs/benchmark_v1/case_studies/)).

---

## 1. Problem Statement & Track 2 Alignment

Frontier multimodal models achieve high scores on single-view visual recognition yet collapse when asked to synthesize multi-view 3D geometry under occlusion (hidden dashed edges). Existing spatial benchmarks often suffer from:
1. **Textual / statistical shortcuts** (class imbalance, ink-density leakage, PNG metadata leakage, or non-local distractor artifacts).
2. **Unverified ground truth** (heuristic distractors that accidentally admit an alternate valid 3D solid, or subjective LLM-as-a-judge scoring).
3. **Confounded perception vs. reasoning** (failing to separate 2D line-style legibility from 3D spatial synthesis).

ORTHO-SAT v2 directly satisfies every **Track 2 Visual Task Factory** contract invariant:
- **`Needs vision`**: Verified via a built-in **Blind-Image Control** (exact same prompt evaluated with no image attached) and paired counterfactual twins whose answers flip (`POSSIBLE` $\leftrightarrow$ `IMPOSSIBLE`) across a single localized edge edit $\Omega_\Delta$.
- **`Answer known` (Independent Ground Truth)**: Every `SAT` witness solid is cross-checked by an **independent deterministic forward orthographic projector** (`src/engine/forwardProjector.ts`) that shares zero solver backtracking code with `src/engine/dualSatSolver.ts`.
- **Zero-Shortcut Pixel Certification (`DROP-NEVER-EDIT`)**: `src/engine/pixelAudit.ts` inspects the final rasterized `1200×900` PNG `ImageData` (stroke width, dash-gap clearance, Michelson contrast, zero callout-stroke collision, `outsideRoiMaxPixelDiff === 0` outside $\Omega_\Delta$, and stripped non-critical PNG chunks leaving only `IHDR`/`PLTE`/`IDAT`/`IEND`).
- **4-Rung Diagnostic Ladder & Prompt Templates**: Separates **Rung 0** (Control D single-edge perception on the byte-identical PNG), **Rung 1** (2-view width/depth alignment), **Rung 2** (3-view visible-only 3D), and **Rung 3** (full 3-view hidden-line 3D synthesis across Families A, B, and C, plus Three-Regime `UNIQUE` / `AMBIGUOUS` / `IMPOSSIBLE` classification). All canonical evaluation prompt templates live in **`src/engine/evalBatchCompiler.ts`** (`THREE_REGIME_PROMPT_MECH`, `THREE_REGIME_PROMPT_ARCH`, `FAMILY_A_PROMPT_*`, `FAMILY_B_PROMPT`, `FAMILY_C_PROMPT`, `RUNG_1_PROMPT`, `RUNG_2_PROMPT`), dataset export prompt strings in **`src/engine/batchFactory.ts`**, and strict JSON system instructions in **`server/evalRoutes.ts`** (`buildStrictJsonPrompt`).

---

## 2. Dual-SAT Mathematical Formulation

Given a discrete machinable 3D solid $V \in \{0,1\}^{N \times N \times N}$ ($N \in \{3,4,5\}$ for Tiers 1–3) satisfying 6-connectivity:
- **Forward Projection** $\Pi(V) = (P_F, P_T, P_S)$ computes exact `SOLID` (visible silhouette/step), `DASHED` (occluded interior step), and `BLANK` edge matrices for Front, Top, and Right/Left Side views under both **ASME Third-Angle** and **ISO First-Angle** standards.
- **Global-SAT / Global-UNSAT (`checkGlobalSat`)**: Uses Visual-Hull Flood-Fill Pre-Pruning + exact backtracking with Lazy 6-Connectivity Cuts to decide whether $\exists\, V \in \{0,1\}^{N^3}$ (6-connected) such that $\Pi(V) = (P_F, P_T, P_S)$.
- **Local-SAT (`checkLocalSat`)**: Proves each individual view $P_F$, $P_T$, and $P_S$ is independently realizable by a valid 3D solid, ensuring **Twin B** cannot be solved by spotting a 2D drawing syntax glitch—only genuine cross-view 3D reasoning resolves the contradiction.
- **Minimal Unsatisfiable Subset (`extractMUS`)**: Performs deletion-based minimization over the edge constraint set $C$ to extract a certified core $M \subseteq C$ such that:
  $$\text{SAT}(M) = \bot \quad \land \quad \forall e \in M,\; \text{SAT}(M \setminus \{e\}) = \top$$
  The MUS powers the interactive 3D Visual-Hull clash visualization, the Family C (`E1`–`E4`) unique-repair tasks, and the live step-level **RLVR / GRPO reward API** (`POST /api/v1/verify-action`).

---

## 2b. Meaningful Variation Controls (Structural Difficulty & Regime Knobs)

Rather than superficial visual jitter (random color swaps or arbitrary rotations), ORTHO-SAT v2 varies tasks along **four formal structural axes** exposed in both the CLI (`scripts/rebuild.ts`) and **Paradox Studio → CAD Parameters**:

| Structural Knob | Parameter / Control | How It Varies Task Geometry & Difficulty |
| :--- | :--- | :--- |
| **1. Grid Dimensions & Projection Standard** | `tier ∈ {1, 2, 3}` (`N ∈ {3, 4, 5}`), `standard ∈ {ASME, ISO}`, `style ∈ {MECH, ARCH}` | Scales the discrete voxel lattice from `3×3×3` (27 cells, Tier 1) to `5×5×5` (125 cells, Tier 3), flips Third-Angle vs. First-Angle view layouts, and switches mechanical vs. architectural drafting conventions. |
| **2. Voxel Density & Occlusion Depth** | Visual-hull occupancy ratio & Rung `0 → 3` hidden-step count (`DASHED` interior edges) | Controls solid-to-void fill density and internal cavity/step complexity—progressing from unoccluded outer silhouettes (**Rung 1–2**) to deeply occluded interior steps requiring multi-view dashed-line parity reasoning (**Rung 3**). |
| **3. Ambiguity Multiplicity (`SAT ≥ 2`)** | Regime `AMBIGUOUS` (`countGlobalSatSolutions >= 2`) | Synthesizes distinct 6-connected witness solids $W_1 \neq W_2$ that project to **byte-identical** 2D views ($\Pi(W_1) = \Pi(W_2)$), forcing models to detect genuine under-constrained 3D multiplicity rather than guessing a single arbitrary solid. |
| **4. Cross-View Contradiction Injection (`Ω_Δ`)** | Counterfactual Twin mutation (`Twin A` → `Twin B`) + `Local-SAT 3/3` gate | Applies a minimal localized edge edit $\Omega_\Delta$ (e.g., flipping a single `SOLID` / `DASHED` / `BLANK` edge) that keeps every individual 2D view valid (**`Local-SAT = 3/3`**) while injecting a global 3D ray-intersection clash (**`Global-UNSAT`**, certified by `extractMUS`). |

---

## 3. Clean-Environment Commands

Requires Node.js 20+.

```bash
# 1. Install dependencies
npm install

# 2. Run the automated Vitest mathematical & anti-shortcut verification suite
#    Verifies: bitwise repeatability, Global-UNSAT + 3-view Local-SAT,
#    independent forwardProjector agreement, outsideRoiMaxPixelDiff === 0,
#    zero PNG metadata leaks, and exact single-edge MUS minimality.
npm test

# 3. Headless deterministic 48-task dataset rebuild (default --seed 42; Rungs 0-3, Families A/B/C, ASME/ISO, Mech/Arch)
#    Exports dist-dataset/ (tasks.jsonl, answer_key.jsonl, audit_report.json, images/<uuid>.png)
#    and prints the deterministic Manifest SHA-256 hash.
npm run rebuild-all -- --seed 42

# 3b. Fast 1-second literal seed reproducibility check (same --seed produces the exact same blueprint PNGs & SHA-256):
#     Re-running with --seed 42 always yields MANIFEST SHA-256: 2ccc0f378743a14071c9b52d3c5cc7f41fb0db3ac6a6f98907f2d743a7fa63bd
npx tsx scripts/rebuild.ts --seed 42 --count 2 --out dist-seed42

# 3c. Export the committed 45-task Three-Regime Benchmark v1 (15 UNIQUE / 15 AMBIGUOUS / 15 UNSAT across Tiers 1–3)
#     Writes 45 audited 1200x900 PNGs, 45 vector SVGs, manifest.jsonl, and README.md into outputs/benchmark_v1/
npm run export-benchmark-v1 -- --seed 42 --out outputs/benchmark_v1

# 3d. Evaluate frontier VLMs on outputs/benchmark_v1/manifest.jsonl at temperature=0 (Deliverable 3)
#     Writes raw verbatim outputs to outputs/benchmark_v1/eval_results.jsonl & syncs public/data/verified_eval_run.jsonl
npm run eval-benchmark-v1

# 3e. Regenerate the 3 side-by-side visual proof case study diagrams (SVG + PNG) in outputs/benchmark_v1/case_studies/
npx tsx scripts/generateCaseStudies.ts

# 4. (Optional) Export into the official Hack2skill / Innodata schema adapter template
npx tsx scripts/exportInnodataFormat.ts --in dist-dataset --out dist-innodata

# 5. Start the full-stack ORTHO-SAT Studio web app & API server (port 3000)
npm run dev
```

### Pre-Generated Certified Dataset & Empirical Findings (`outputs/benchmark_v1/` & `FINDINGS.md`)
Reviewers can inspect the committed 45-task Three-Regime benchmark and Deliverable 3 empirical results directly in this repository without running any build step:
- **Empirical Findings & Failure Analysis Report:** [**`FINDINGS.md`**](FINDINGS.md) (Headline Scoreboard, Strengths, Failure Taxonomy, and 3 Side-by-Side Visual Proof Case Studies)
- **Raw VLM Evaluation Results (`temperature: 0`):** [`outputs/benchmark_v1/eval_results.jsonl`](outputs/benchmark_v1/eval_results.jsonl) (90 complete evaluations, 0 errors) & [`outputs/benchmark_v1/eval_results_thinking_probe.jsonl`](outputs/benchmark_v1/eval_results_thinking_probe.jsonl) (16-task `gemini-3.8-flash` thinking probe)
- **Side-by-Side Visual Proof Cards (SVG + PNG):** [`outputs/benchmark_v1/case_studies/`](outputs/benchmark_v1/case_studies/)
- **Dataset Overview & Schema:** [`outputs/benchmark_v1/README.md`](outputs/benchmark_v1/README.md) (15 `UNIQUE` · 15 `AMBIGUOUS` · 15 `UNSAT`, evenly split 5 per tier across Tiers 1–3, ASME/ISO & Mechanical/Architectural)
- **45-Task Manifest & Formal Proofs:** [`outputs/benchmark_v1/manifest.jsonl`](outputs/benchmark_v1/manifest.jsonl)
- **Audited `1200×900` CAD Blueprints (45 PNGs):** [`outputs/benchmark_v1/images/`](outputs/benchmark_v1/images/)
- **Exact Vector CAD Sheets (45 SVGs):** [`outputs/benchmark_v1/svgs/`](outputs/benchmark_v1/svgs/)

### Key Implementation Paths
- **Formal Dual-SAT & MUS Solver**: `src/engine/dualSatSolver.ts`
- **Independent Forward Projector Oracle**: `src/engine/forwardProjector.ts`
- **Deterministic CAD Vector Renderer & Post-Render Pixel Audit**: `src/engine/renderer.ts`, `src/engine/pixelAudit.ts`
- **Evaluation Prompt Templates & Strict JSON Schemas**: `src/engine/evalBatchCompiler.ts`, `src/engine/batchFactory.ts`, `server/evalRoutes.ts` (`buildStrictJsonPrompt`)
- **Headless Seeded Rebuild, Benchmark v1 Export & Eval CLIs**: `scripts/rebuild.ts`, `scripts/exportBenchmarkV1.ts`, `scripts/evalBenchmarkV1.ts`, `scripts/generateCaseStudies.ts`

### Environment Variables (`.env.example`)
All API secrets stay strictly server-side (`process.env`):
- `GEMINI_API_KEY`: Required on server for live Gemini evaluations in Tab 3.
- `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`: Strictly optional; unset or `"NOT_CONFIGURED"` values are safely ignored.
- `ADMIN_EVAL_PASSCODE`: Optional server-side secret that unlocks full multi-task batch suites (`PILOT_16`, `BENCHMARK_48`) on public Cloud Run deployments.

---

## 4. Cloud Run Persistence, API Endpoints & Quota Protection

- **Zero-Cost Interactive Exploration**: Tab 1 (Twin Forge & 3D Visual-Hull Proof), Tab 2 (60-Second Human Calibration Test with `human_calibration.json` export/import merge), Tab 4 (Local Dual-SAT RLVR Verifier & Reproducible Batch ZIP Builder), and browsing recorded charts in Tab 3 consume **zero LLM tokens**.
- **Pre-Loaded Verified Run (`public/data/verified_eval_run.jsonl`)**: Because Cloud Run containers are ephemeral, Tab 3 automatically loads `public/data/verified_eval_run.jsonl` on startup when non-empty and badges it as `"Verified Recorded Run — <timestamp> | <model checkpoints>"`. By default this file is intentionally empty (zero synthetic/placeholder numbers) until a real Tab 3 evaluation JSONL is exported and committed.
- **Public URL Quota Guard**:
  - `POST /api/eval/run-task` (and single-task probes): Free up to **5 live probes/hour per IP** using the server's `GEMINI_API_KEY`.
  - `POST /api/eval/run-suite` (multi-task suites $>1$ task): Protected behind either an in-memory session **Bring-Your-Own-Key (BYOK)** (never stored on disk or `localStorage`) or the server-side **`ADMIN_EVAL_PASSCODE`**.
- **Health & Enterprise Endpoints**:
  - `GET /api/health`: Runs a live sub-millisecond Dual-SAT + `forwardProjector` self-test and reports configured provider availability (never exposing secret values).
  - `POST /api/v1/verify-action`: Live server-side Dual-SAT + MUS dense RLVR step-reward verifier (`0.00`–`1.00`).
  - `POST /api/v1/gate-model`: Zero-PII CI/CD model release gate producing signed JSON passports + JUnit XML.

---

## 5. Honest Scope: What Is Verified vs. Limitations

### What Is Formally Verified
- **Exact discrete 3D realizability**: Within the $N^3$ voxel lattice ($N \in \{3,4,5\}$) under 6-connected solid semantics, every `POSSIBLE` (`Global-SAT`) label carries an explicit 3D witness solid verified by the independent `forwardProjector.ts` oracle, and every `IMPOSSIBLE` (`Global-UNSAT`) label is backed by an exhaustive proof and a minimal unsatisfiable edge subset (`MUS`).
- **Deterministic pixel integrity**: Every exported PNG is rasterized deterministically, audited pixel-by-pixel via `pixelAudit.ts`, stripped of non-critical PNG metadata chunks, and checksummed with SHA-256.
- **Zero LLM-as-a-judge**: All model responses in Tab 3 are parsed deterministically against strict JSON schemas (`verdict`, `choice`, `edge`, `style`) with exact model checkpoint IDs, token counts (`thoughtsTokenCount`, `promptTokenCount`, `candidatesTokenCount`), latencies, and timestamps logged per record.

### Current Limitations
- **Discrete orthogonal geometry scope**: Voxels model rectilinear machined/architectural solids on $3^3$, $4^3$, and $5^3$ grids. Curved fillets, chamfers, oblique planes, GD&T tolerances, and non-orthogonal cuts are outside the current discrete Dual-SAT kernel.
- **Cross-renderer PNG hashing**: Bitwise PNG SHA-256 repeatability is guaranteed identically within a given rasterizer backend (headless `@resvg/resvg-js` CLI across clean Linux/CI environments, or HTML5 Canvas within the same browser engine). Exact PNG byte digests can differ slightly between Chrome Canvas font hinting and `@resvg/resvg-js`, though the underlying SVG, Dual-SAT proofs, MUS edge cores, and `pixelAudit` invariants remain 100% identical.
- **Public rate-limiter storage**: The per-IP 5-probe/hour limiter is held in server process memory (sufficient for single-instance Cloud Run demos; multi-replica production deployments should back it with Redis/Memorystore).
