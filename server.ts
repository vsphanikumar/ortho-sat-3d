import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  createEvalRouter,
  getConfiguredModelIds,
  getVerifiedProviderAvailability,
  isAdminPasscodeConfigured,
  SINGLE_PROBE_LIMIT_PER_HOUR,
} from './server/evalRoutes.ts';
import { createEnterpriseRouter } from './server/enterpriseRoutes.ts';
import { generateMachinableSolid } from './src/engine/solidGen.ts';
import { projectSolid, projectionsEqual } from './src/engine/forwardProjector.ts';
import { checkGlobalSat } from './src/engine/dualSatSolver.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Trust first proxy hop (Cloud Run / load balancer) for accurate per-IP rate limiting
  app.set('trust proxy', 1);

  // Defensive security headers (keep framing allowed for AI Studio preview iframe)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Support certified 1200x900 lossless PNG payloads for batch evaluations
  app.use(express.json({ limit: '50mb' }));

  // Clean JSON error response for malformed or oversized JSON payloads (no stack trace leakage)
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction
    ) => {
      if (err && typeof err === 'object' && 'status' in err) {
        const status = Number((err as { status?: number }).status) || 400;
        res.status(status).json({
          error:
            status === 413
              ? 'Request payload exceeds maximum allowed size.'
              : 'Malformed JSON request body.',
        });
        return;
      }
      next(err);
    }
  );

  // Mount server-side Frontier Model Lab & Enterprise RLVR/CI-CD routes
  app.use('/api/eval', createEvalRouter());
  app.use('/api/v1', createEnterpriseRouter());

  app.get('/api/health', async (_req, res) => {
    try {
      const solid = generateMachinableSolid({
        seed: 42,
        tier: 1,
        subNonce: 0,
        sideAxis: 'RIGHT',
      });
      const proj = projectSolid(solid.voxels, 'RIGHT');
      const sat = checkGlobalSat(proj.front, proj.top, proj.side, 'RIGHT', 300);
      let forwardProjectorVerified = false;
      if (sat.status === 'SAT' && sat.witnessV) {
        const reprojected = projectSolid(sat.witnessV, 'RIGHT');
        forwardProjectorVerified = projectionsEqual(reprojected, proj);
      }
      const passed = sat.status === 'SAT' && forwardProjectorVerified;
      const providers = await getVerifiedProviderAvailability();
      res.status(passed ? 200 : 503).json({
        status: passed ? 'ok' : 'degraded',
        service: 'ortho-sat-v2',
        timestampIso: new Date().toISOString(),
        solverSelfTest: {
          passed,
          seed: 42,
          tier: 1,
          satStatus: sat.status,
          forwardProjectorVerified,
          solveMs: Number(sat.solveMs.toFixed(3)),
        },
        providers,
        configuredModels: getConfiguredModelIds(),
        quotaPolicy: {
          singleProbeLimitPerHour: SINGLE_PROBE_LIMIT_PER_HOUR,
          batchSuitesRequireAuthOrByok: true,
          adminPasscodeConfigured: isAdminPasscodeConfigured(),
        },
      });
    } catch (err) {
      res.status(503).json({
        status: 'error',
        service: 'ortho-sat-v2',
        error: err instanceof Error ? err.message : 'Solver self-test failed',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/data/')) {
        res.status(404).end();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ORTHO-SAT v2 server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start ORTHO-SAT v2 server:', err);
  process.exit(1);
});
