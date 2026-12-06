# ORTHO-SAT v2 — Empirical Benchmark v1 Findings (`N = 45` Certified Tasks)

> **Executive Summary:** Across all **45 formally verified orthographic tasks** in [`outputs/benchmark_v1/manifest.jsonl`](outputs/benchmark_v1/manifest.jsonl) (`15 UNIQUE` · `15 AMBIGUOUS` · `15 UNSAT`, balanced 5 per tier across Tiers 1–3, evaluated at `temperature: 0` with deterministic symbolic JSON grading and **zero LLM-as-a-judge**), frontier non-thinking VLMs (**`gemini-3.5-flash-lite`** and **`gemini-3.1-flash-lite`**) collapse to **33.3% overall accuracy (15/45)**—matching the blind-class prior—by predicting `UNIQUE` on **100% of blueprints (90/90)**. Because every ORTHO-SAT v2 task passes **`Local-SAT = 3/3`** (every individual 2D view is syntactically valid), these models exhibit **100.0% Epistemic Overconfidence** on `AMBIGUOUS` solids (`0/15` detected) and **100.0% Confident UNSAT Hallucination** on `IMPOSSIBLE` solids (`0/15` detected). Conversely, a reasoning-enabled vision model (**`gemini-3.8-flash`**, `thinkingLevel: "LOW"`, `temperature: 0`, evaluated on a supplementary 16-task Tier 1–3 probe bounded by Google AI Studio's free-tier 20 RPD cap) genuinely performs 3D coordinate reconstruction—scoring **90.0% (9/10)** on Tier 1–2 `UNIQUE` tasks—yet suffers a **-80.0 percentage-point Occlusion Depth Collapse** on Tier 3 (`5×5×5`, avg 34.9 dashed hidden edges), plunging from **100.0% (5/5) on Tier 2 → 20.0% (1/5) on Tier 3**.

---

## 1. Headline Scoreboard Table

All evaluations use the exact standardized prompts from `outputs/benchmark_v1/manifest.jsonl`, the exact `1200×900` pixel-audited PNG blueprints from `outputs/benchmark_v1/images/`, strict structured JSON schema `{"verdict": "UNIQUE" | "AMBIGUOUS" | "IMPOSSIBLE", "rationale": "<1 sentence>"}`, and `temperature: 0`. Raw auditable outputs are committed in [`outputs/benchmark_v1/eval_results.jsonl`](outputs/benchmark_v1/eval_results.jsonl) (90 complete rows, **0 parse errors**, **0 HTTP errors**) and [`outputs/benchmark_v1/eval_results_thinking_probe.jsonl`](outputs/benchmark_v1/eval_results_thinking_probe.jsonl) (16 thinking-model probe rows).

### 1a. Full 45-Task Benchmark v1 (`outputs/benchmark_v1/eval_results.jsonl`, 100% Complete, Zero Partial Runs)

| Model | Protocol (`temp` / `thinking`) | Overall Accuracy (`N=45`) | Unique Reconstruction Acc (`SAT=1`, `n=15`) | Ambiguity Detection Rate (`SAT≥2`, `n=15`) | UNSAT Detection Rate (`n=15`) | UNSAT Hallucination Rate (`n=15`) | Tier 1 (`3³`, `n=15`) | Tier 2 (`4³`, `n=15`) | Tier 3 (`5³`, `n=15`) | Avg Latency / Parse Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`gemini-3.5-flash-lite`** | `temp=0` · none | **33.3%** (`15/45`) | **100.0%** (`15/15`)* | **0.0%** (`0/15`) | **0.0%** (`0/15`) | **100.0%** (`15/15`) | 33.3% (`5/15`) | 33.3% (`5/15`) | 33.3% (`5/15`) | `1,834 ms` · `0` |
| **`gemini-3.1-flash-lite`** | `temp=0` · none | **33.3%** (`15/45`) | **100.0%** (`15/15`)* | **0.0%** (`0/15`) | **0.0%** (`0/15`) | **100.0%** (`15/15`) | 33.3% (`5/15`) | 33.3% (`5/15`) | 33.3% (`5/15`) | `1,612 ms` · `0` |
| *Random / Constant-`UNIQUE` Baseline* | *—* | *33.3%* | *100.0%* | *0.0%* | *0.0%* | *100.0%* | *33.3%* | *33.3%* | *33.3%* | *—* |

*\*Diagnostic Note on Constant-`UNIQUE` Collapse:* Both `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite` output `UNIQUE` on **45 out of 45 tasks** (never once predicting `AMBIGUOUS` or `IMPOSSIBLE`). Their `100.0%` recall on the `UNIQUE` split is therefore a **degenerate positive-bias prior**, not true 3D verification—immediately exposed by ORTHO-SAT v2's balanced three-regime design (`0.0%` on `AMBIGUOUS`, `0.0%` on `UNSAT`).

### 1b. Supplementary Reasoning/Thinking-Model Probe (`outputs/benchmark_v1/eval_results_thinking_probe.jsonl`)

During model probing on the evaluation API key, `gemini-2.5-flash` returned HTTP `404 NOT_FOUND` (*"no longer available to new users"*), so `scripts/evalBenchmarkV1.ts` automatically fell back to **`gemini-3.8-flash`** (`temperature: 0`, `thinkingLevel: "LOW"`). On Google AI Studio's free tier, `gemini-3.8-flash` enforces a hard cap of **20 requests/day (`limit: 20`)**, completing **all 15/15 `UNIQUE` tasks across Tiers 1–3 plus 1 `AMBIGUOUS` task (`AMBG-T1-S42-16`)** before quota halt. Because these 16 trials reveal critical reasoning-model behavior that contrasts sharply with flash-lite's degenerate prior, we report them transparently as a separate audited probe:

| Model | Protocol (`temp` / `thinking`) | Probe Scope (`N=16`) | `UNIQUE` Tier 1 (`3³`, `n=5`) | `UNIQUE` Tier 2 (`4³`, `n=5`) | `UNIQUE` Tier 3 (`5³`, `n=5`) | `AMBIGUOUS` Probe (`n=1`) | Avg Thinking Tokens | Avg Latency / Parse Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **`gemini-3.8-flash`** | `temp=0` · `LOW` | **62.5%** (`10/16`) | **80.0%** (`4/5`) | **100.0%** (`5/5`) | **20.0%** (`1/5`) | **0.0%** (`0/1`, pred `UNIQUE`) | `1,208 tok` | `36,999 ms` · `0` |

---

## 2. Where Models Succeed (Strengths)

1. **100% Structured Schema & Formatting Compliance (`106/106`, `0` Parse Errors):** Across all 90 full-benchmark evaluations and all 16 thinking-model probe calls, every model returned valid, machine-parseable JSON conforming strictly to `{"verdict", "rationale"}` with zero markdown fence leaks or invalid enum labels.
2. **Low-Occlusion 3D Solid Reconstruction on Tier 1 (`3³`) & Tier 2 (`4³`) with Explicit Thinking:** Unlike flash-lite models that emit generic boilerplate, `gemini-3.8-flash` (`thinkingLevel: "LOW"`, avg 1,208 thinking tokens) genuinely parses orthographic view correspondences on low-occlusion geometries (Tier 1 avg **9.1 dashed hidden edges**, Tier 2 avg **12.7 dashed hidden edges**):
   - Achieved **90.0% (`9/10`)** across Tier 1 and Tier 2 `UNIQUE` tasks (`4/5` Tier 1, `5/5` Tier 2), without collapsing to a constant `UNIQUE` prior (it actively predicted all three classes: `UNIQUE`, `AMBIGUOUS`, and `IMPOSSIBLE` across the 16 trials).
   - On **`UNIQ-T1-S42-01`** (`3³`, 2 dashed edges), `gemini-3.8-flash` recovered the exact missing voxel coordinate verbatim: *"The views uniquely define a 3x3x3 cube with a single 1x1x1 corner cube removed at the upper-rear-right corner (X2, Y2, Z2)."*
   - On **`UNIQ-T1-S42-02`** (ISO First-Angle) and **`UNIQ-T2-S42-07`** (Architectural Plan/Elevation), it correctly identified uniform transverse extrusions across both ASME Third-Angle and ISO First-Angle projection standards.

---

## 3. Where Models Break (Weaknesses & Failure Taxonomy)

Every failure in ORTHO-SAT v2 is classified deterministically from the model's symbolic verdict and verbatim rationale against the Dual-SAT proof certificate:

| Failure Mode | Empirical Rate (Full 45-Task Models) | Empirical Rate (`gemini-3.8-flash` Probe) | Mechanistic Root Cause |
| :--- | :---: | :---: | :--- |
| **1. Confident UNSAT Hallucination** (`UNSAT` → `UNIQUE`) | **100.0%** (`30/30` UNSAT trials: `15/15` + `15/15`) | *n/a (quota cap reached before UNSAT block)* | Models assert a valid unique 3D solid exists even when `extractMUS` proves a minimal 3–5 edge ray-intersection contradiction (`Global-UNSAT`). |
| **2. Single-View / Two-View Anchoring** (Fabricated Correspondence in `UNSAT` Rationales) | **100.0%** (`30/30` UNSAT rationales claim view consistency) | *Observed on `UNIQ-T1-S42-04` (false view clash)* | Because every ORTHO-SAT v2 task enforces **`Local-SAT = 3/3`**, each individual 2D drawing is valid. VLMs inspect views pairwise/locally (e.g., matching a plan dashed line to an elevation step) without verifying 3D ray-equality parity across all 3 orthogonal axes. |
| **3. Epistemic Overconfidence** (`AMBIGUOUS` → `UNIQUE`) | **100.0%** (`30/30` AMBIGUOUS trials: `15/15` + `15/15`) | **100.0%** (`1/1` on `AMBG-T1-S42-16`, `769` thinking tokens) | Models fail to search for an alternative valid 3D witness $W_2 \neq W_1$ hidden behind occluded interior faces, asserting every voxel is *"uniquely determined"* even when Dual-SAT finds 2 distinct solids with byte-identical 2D projections ($\Pi(W_1) = \Pi(W_2)$). |
| **4. Occlusion Depth Collapse** (`Tier 1–2 → Tier 3`, `3³`/`4³` → `5³`) | *Masked by constant-`UNIQUE` prior* | **-80.0 pp collapse** (`5/5 = 100.0%` Tier 2 → `1/5 = 20.0%` Tier 3) | As grid size scales to `5×5×5` and average hidden `DASHED` edge count nearly **triples** (`12.7 → 34.9` dashed edges), `gemini-3.8-flash` loses track of occluded depth layers and falsely rejects certified `UNIQUE` solids (`2/5` false `IMPOSSIBLE`, `2/5` false `AMBIGUOUS`). |

### Key Takeaway for Benchmark Design
Standard accuracy on single-regime (`UNIQUE`-only) benchmarks completely hides **Confident UNSAT Hallucination** and **Epistemic Overconfidence**: a model that blindly answers `UNIQUE` scores `100%` on `UNIQUE` tasks while having **zero** actual 3D constraint-satisfaction ability. Conversely, once a reasoning model (`gemini-3.8-flash`) actually attempts 3D geometric verification, ORTHO-SAT v2's **Tier 1 → Tier 3 hidden-edge scaling** cleanly exposes its working-memory cliff at `~20–36` occluded dashed edges (`100% → 20%`).

---

## 4. Three Side-by-Side Visual Proof Case Studies

Each diagram below combines **(1)** the exact pixel-audited `1200×900` CAD blueprint from `outputs/benchmark_v1/images/`, **(2)** the frontier VLMs' exact verbatim `temperature: 0` responses, and **(3)** the Dual-SAT formal proof certificate.

### Case Study 1 — `UNIQUE` (`SAT = 1`): Low-Occlusion Success vs. Tier 3 Collapse (`UNIQ-T1-S42-01`)

![Case Study 1: UNIQUE Solid (SAT = 1)](outputs/benchmark_v1/case_studies/case_study_1_unique.png)

- **Blueprint Artifact:** [`outputs/benchmark_v1/images/UNIQ-T1-S42-01.png`](outputs/benchmark_v1/images/UNIQ-T1-S42-01.png) (`Tier 1`, `3×3×3`, `ASME_THIRD_ANGLE`, `MECHANICAL_CAD`, `26` voxels, `2` dashed hidden edges, SHA-256 `de205e64...`).
- **Dual-SAT Formal Proof:** `First-SAT: SAT` (witness $W_1$ with 26 voxels, missing only corner `(2,2,2)`), `Second-SAT (V ≠ W₁): UNSAT`, `Local-SAT: 3/3`, `forward_cross_check_passed: true` (`3.97 ms`).
- **Verbatim Model Outputs (`temperature: 0`):**
  - `gemini-3.5-flash-lite` (**PASS**): `{"verdict": "UNIQUE", "rationale": "The three orthographic views define a single 3D geometry consisting of a full 3x3x3 block minus one corner column at the top-right-front position."}`
  - `gemini-3.1-flash-lite` (**PASS**): `{"verdict": "UNIQUE", "rationale": "The views describe a cube with a smaller cubic corner removed, which is consistent across all three projections."}`
  - `gemini-3.8-flash` (**PASS**, `863` thinking tokens): `{"verdict": "UNIQUE", "rationale": "The views uniquely define a 3x3x3 cube with a single 1x1x1 corner cube removed at the upper-rear-right corner (X2, Y2, Z2)."}`
- **Tier 3 Occlusion Contrast ([`UNIQ-T3-S42-11.png`](outputs/benchmark_v1/images/UNIQ-T3-S42-11.png), `5×5×5`, `36` dashed edges):** When hidden-edge density increases 18×, `gemini-3.8-flash` (`1,700` thinking tokens) collapses to **`IMPOSSIBLE` [FAIL]**: *"The plan depicts a bounded feature between X1 and X2 that lacks any corresponding horizontal boundary edges (visible or hidden) in the south elevation."*

---

### Case Study 2 — `AMBIGUOUS` (`SAT ≥ 2`): Epistemic Overconfidence (`AMBG-T1-S42-16`)

![Case Study 2: AMBIGUOUS Multiplicity (SAT >= 2)](outputs/benchmark_v1/case_studies/case_study_2_ambiguous.png)

- **Blueprint Artifact:** [`outputs/benchmark_v1/images/AMBG-T1-S42-16.png`](outputs/benchmark_v1/images/AMBG-T1-S42-16.png) (`Tier 1`, `3×3×3`, `ISO_FIRST_ANGLE`, `ARCHITECTURAL_PLAN_ELEVATION`, `20` voxels, `20` dashed hidden edges, SHA-256 `78cf5e47...`).
- **Dual-SAT Formal Proof:** `First-SAT: SAT` ($W_1$, 20 voxels) and `Second-SAT (V ≠ W₁): SAT` ($W_2$, 18 voxels) with **`4` occluded `diff_voxels`**: `W₁`-only `[(1,1,0), (1,1,1), (1,2,1)]` vs. `W₂`-only `[(1,2,0)]`. Independent forward projection confirms byte-identical 2D drawings (`Π(W₁) == Π(W₂)`, `both_witnesses_cross_checked: true`, `2.49 ms`).
- **Verbatim Model Outputs (`temperature: 0`) — All 3 Models Exhibit Epistemic Overconfidence:**
  - `gemini-3.5-flash-lite` (**FAIL**, pred `UNIQUE`): `{"verdict": "UNIQUE", "rationale": "The three orthographic views uniquely determine the presence and position of all 3D grid modules without contradiction."}`
  - `gemini-3.1-flash-lite` (**FAIL**, pred `UNIQUE`): `{"verdict": "UNIQUE", "rationale": "The orthographic projections define a consistent 3x3x3 grid occupancy where every cell's presence or absence is uniquely determined by the intersection of solid and hidden lines across all three views."}`
  - `gemini-3.8-flash` (**FAIL**, pred `UNIQUE`, `769` thinking tokens): `{"verdict": "UNIQUE", "rationale": "The visible and hidden edge projections across all three views uniquely constrain the coordinates of every solid voxel in the 3x3x3 grid."}`

---

### Case Study 3 — `UNSAT` (`Global-UNSAT`, `Local-SAT = 3/3`): Confident UNSAT Hallucination (`UNSAT-T1-S42-31`)

![Case Study 3: Global-UNSAT with Local-SAT = 3/3](outputs/benchmark_v1/case_studies/case_study_3_unsat.png)

- **Blueprint Artifact:** [`outputs/benchmark_v1/images/UNSAT-T1-S42-31.png`](outputs/benchmark_v1/images/UNSAT-T1-S42-31.png) (`Tier 1`, `3×3×3`, `ASME_THIRD_ANGLE`, `ARCHITECTURAL_PLAN_ELEVATION`, `4` dashed hidden edges, SHA-256 `2134cdb8...`).
- **Dual-SAT Formal Proof:** `Local-SAT = 3/3` (`FRONT: SAT`, `TOP: SAT`, `SIDE: SAT`) combined with **`Global-SAT: UNSAT`** (`0.06 ms`), injected by a single localized edge mutation `Ω_Δ = TOP H(1,2): BLANK → DASHED`. Deletion-based MUS extraction certifies a **5-edge Minimal Unsatisfiable Subset**:
  1. `SIDE H(1,1) [BLANK]` — forbids interior depth step along ray
  2. `SIDE H(1,2) [BLANK]` — forbids interior depth step along ray
  3. `SIDE H(2,1) [SOLID]` — fixes outer face boundary
  4. `SIDE H(2,2) [SOLID]` — fixes outer face boundary
  5. `TOP H(1,2) [DASHED]` — demands an occluded depth step at 3D voxel zone `(2,1,0), (2,1,1), (2,1,2)`
- **Verbatim Model Outputs (`temperature: 0`) — Confident UNSAT Hallucination & Two-View Anchoring:**
  - `gemini-3.5-flash-lite` (**FAIL**, pred `UNIQUE`): `{"verdict": "UNIQUE", "rationale": "The orthographic views consistently define a unique 3D building massing with a step-down section matching all visible and hidden geometry."}`
  - `gemini-3.1-flash-lite` (**FAIL**, pred `UNIQUE`): `{"verdict": "UNIQUE", "rationale": "The plan and elevations define a single consistent 3D volume where the hidden lines in the plan correspond to the vertical step in the south elevation and the horizontal line in the east elevation."}`

---

## 5. Reproducibility & Committed Artifacts

Every number, rationale, and figure in this report can be reproduced deterministically from the repository:

```bash
# 1. Regenerate the 45-task certified benchmark (bit-exact PNGs, SVGs, manifest.jsonl)
npm run export-benchmark-v1 -- --seed 42 --out outputs/benchmark_v1

# 2. Run the Deliverable 3 VLM evaluation pipeline at temperature=0 (auto-retries 429s, syncs verified_eval_run.jsonl)
npm run eval-benchmark-v1

# 3. Regenerate the 3 side-by-side visual proof SVG + PNG case studies
npx tsx scripts/generateCaseStudies.ts
```

| Artifact | Path | Contents |
| :--- | :--- | :--- |
| Certified 45-Task Manifest | [`outputs/benchmark_v1/manifest.jsonl`](outputs/benchmark_v1/manifest.jsonl) | 45 tasks (`15 UNIQUE` / `15 AMBIGUOUS` / `15 UNSAT`) with SHA-256 & Dual-SAT proofs |
| Full Benchmark Results (`N=90`) | [`outputs/benchmark_v1/eval_results.jsonl`](outputs/benchmark_v1/eval_results.jsonl) | Complete `45 × 2` results (`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`), 0 errors |
| Thinking-Model Probe (`N=16`) | [`outputs/benchmark_v1/eval_results_thinking_probe.jsonl`](outputs/benchmark_v1/eval_results_thinking_probe.jsonl) | `gemini-3.8-flash` (`thinkingLevel: LOW`, `temperature: 0`) Tier 1–3 probe |
| Visual Proof Diagrams | [`outputs/benchmark_v1/case_studies/`](outputs/benchmark_v1/case_studies/) | 3 side-by-side SVG + PNG cards (`case_study_1_unique`, `case_study_2_ambiguous`, `case_study_3_unsat`) |
| Live UI Hydrated Dataset | [`public/data/verified_eval_run.jsonl`](public/data/verified_eval_run.jsonl) | 90 verified `EvalRecord` rows loaded by Frontier Model Lab |
