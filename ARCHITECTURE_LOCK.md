# ARCHITECTURE LOCK — ORTHO-SAT v2

These four architectural invariants are permanent and non-negotiable across every milestone and edit. Verify compliance before every code change:

1. **Zero mocked/hardcoded SAT proofs, pixel audits, or model evaluation scores.**
   Every realizability proof, Local-SAT verification, Minimal Unsatisfiable Subset (MUS) extraction, forward projection cross-check, and post-render pixel audit must execute real, deterministic computation over the actual geometry and rasterized PNG `ImageData`.

2. **Zero diffusion/generative image calls for synthetic blueprints (deterministic SVG/Canvas only).**
   All orthographic drawings, drafting frames, projection icons, architectural skins, and field-scan degradations must be deterministically compiled via vector SVG and rasterized to lossless PNG via HTML5 Canvas.

3. **Zero LLM-as-a-judge grading (all ground truth must come strictly from `forwardProjector.ts` and `dualSatSolver.ts`).**
   Ground-truth realizability, missing-view answers, contradiction localization keys, and perception labels are derived solely from exact mathematical certification and independent forward re-derivation.

4. **Never weaken `dualSatSolver.ts` or `pixelAudit.ts` to fix a UI error.**
   If a generated task fails SAT verification, connectivity, forward-projection cross-check, or any pixel-sufficiency gate, enforce the strict DROP-NEVER-EDIT policy and advance deterministically to the next sub-nonce.
