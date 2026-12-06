# ORTHO-SAT v2 — Certified Benchmark v1 (`outputs/benchmark_v1/`)

Deterministic, formally verified 45-task Three-Regime 3D orthographic reasoning benchmark generated directly by `scripts/exportBenchmarkV1.ts` (base seed `42`). Every blueprint PNG is `1200×900`, stripped of non-critical PNG metadata chunks, audited pixel-by-pixel via `pixelAudit.ts`, and backed by an exact Dual-SAT proof (`SAT = 1`, `SAT ≥ 2`, or `Global-UNSAT + Local-SAT 3/3 + MUS`).

- **Total Tasks:** `45`
- **Audited Blueprint PNGs:** `45` (`images/<task_id>.png`, `44` distinct SHA-256 hashes)
- **Vector CAD Sheets:** `45` (`svgs/<task_id>.svg`)
- **Manifest SHA-256:** `a3c561975a4e2d03249bc6f5204cc7dca26bc7bc1a9db84aa8361c4edbe4847b`

---

## 1. 45-Task Distribution

| Regime | Ground Truth Verdict | Tier 1 (`3×3×3`) | Tier 2 (`4×4×4`) | Tier 3 (`5×5×5`) | Total |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **Uniquely Determinable (`SAT = 1`)** | `UNIQUE` | 5 | 5 | 5 | **15** |
| **Provably Ambiguous (`SAT ≥ 2`)** | `AMBIGUOUS` | 5 | 5 | 5 | **15** |
| **Provably Impossible (`UNSAT`)** | `IMPOSSIBLE` | 5 | 5 | 5 | **15** |
| **Total** | — | **15** | **15** | **15** | **45** |

### Projection Standards & Domain Skins
- **ASME Third-Angle:** 23 tasks · **ISO First-Angle:** 22 tasks
- **Mechanical CAD:** 23 tasks · **Architectural Plan & Elevation:** 22 tasks
- **Render Tier:** `CLEAN_CAD_LIGHT` (100% `pixelAudit.status === "PASS"`)

---

## 2. `manifest.jsonl` Schema

Each of the 45 lines in `manifest.jsonl` is a self-contained JSON record:

| Field | Type / Description |
| :--- | :--- |
| `task_id` | Stable deterministic ID (`UNIQ-T{tier}-S42-01` .. `UNSAT-T{tier}-S42-45`) |
| `regime` | `"UNIQUE"` \| `"AMBIGUOUS"` \| `"UNSAT"` |
| `seed`, `sub_nonce` | Exact deterministic PRNG seed and certified sub-nonce |
| `complexity` | `{ tier, grid_n, voxel_count, projection_standard, domain_skin, render_tier, dashed_hidden_edges }` |
| `prompt` | Standardized Three-Regime VLM prompt from `src/engine/evalBatchCompiler.ts` matching `domain_skin` |
| `blueprint_png` | Relative path to audited `1200×900` PNG (`images/<task_id>.png`) |
| `blueprint_svg` | Relative path to vector CAD drawing (`svgs/<task_id>.svg`) |
| `image_sha256` | SHA-256 digest of the clean PNG bytes |
| `solver_verdict` | Formal Dual-SAT verdict (`"UNIQUE"` \| `"AMBIGUOUS"` \| `"UNSAT"`) |
| `ground_truth` | `{ verdict: "UNIQUE" | "AMBIGUOUS" | "IMPOSSIBLE", solution_count (0 / 1 / 2 lower bound), witness_1, witness_2_if_ambiguous }` |
| `proof_metadata` | Regime-specific formal certificate: `UNIQUE` (`regime_proof`, `local_sat`, `forward_cross_check_passed`, `pixel_audit`); `AMBIGUOUS` (`regime_proof`, `diff_voxels`, `witness1_only_voxels`, `witness2_only_voxels`, `local_sat`, `both_witnesses_cross_checked`, `pixel_audit`); `UNSAT` (`global_sat`, `local_sat`, `mutation`, `mus_edges`, `mus_explanation`, `pixel_audit`) |

---

## 3. Exact Regeneration Command

Re-run from the repository root to reproduce this exact 45-task bundle deterministically:

```bash
npm run export-benchmark-v1 -- --seed 42 --out outputs/benchmark_v1
```
