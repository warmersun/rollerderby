import fs from 'node:fs';
import path from 'node:path';
import express, {
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from 'express';
import {
  checkSubscription,
  createClerkAuthMiddleware,
  createConfiguredClerkClient,
  type SubscriptionCheckResult,
} from './auth.js';
import { proxyTypesafeSystemOne } from './typesafeProxy.js';

export interface CreateAppOptions {
  env?: NodeJS.ProcessEnv;
  distDir?: string;
  authMiddleware?: RequestHandler;
  getAuthState?: (req: Request, planSlug: string) => Promise<SubscriptionCheckResult>;
  fetchImpl?: typeof fetch;
  typesafeUpstreamUrl?: string;
}

export function createApp(options: CreateAppOptions = {}): express.Express {
  const env = options.env ?? process.env;
  const distDir = options.distDir ?? path.resolve(process.cwd(), 'dist');

  const publishableKey =
    env.CLERK_PUBLISHABLE_KEY?.trim() ||
    env.VITE_CLERK_PUBLISHABLE_KEY?.trim() ||
    '';
  const secretKey = env.CLERK_SECRET_KEY?.trim() || '';
  const typesafeApiKey =
    env.ROLLERDERBY_TYPESAFE_API_KEY?.trim() ||
    env.TYPESAFE_API_KEY?.trim() ||
    '';
  const planSlug = env.CLERK_PLAN_SLUG?.trim() || 'pro';
  const priceLabel = env.CLERK_MONTHLY_PRICE_LABEL?.trim() || '$5/month';
  const clerkConfigured = Boolean(publishableKey && secretKey);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (
      err instanceof SyntaxError &&
      'status' in err &&
      (err as { status?: number }).status === 400
    ) {
      res.status(400).json({ error: 'Invalid JSON request body' });
      return;
    }
    next(err);
  });

  app.get('/healthz', (_req: Request, res: Response) => {
    res.status(200).json({ ok: true });
  });

  app.get('/api/config', (_req: Request, res: Response) => {
    res.status(200).json({
      publishableKey,
      planSlug,
      priceLabel,
      clerkConfigured,
    });
  });

  const configuredClerkClient = clerkConfigured
    ? createConfiguredClerkClient({ publishableKey, secretKey })
    : undefined;

  const authMiddleware: RequestHandler =
    options.authMiddleware ??
    (clerkConfigured
      ? createClerkAuthMiddleware({ publishableKey, secretKey })
      : (_req, _res, next) => next());

  const getAuthState =
    options.getAuthState ??
    (async (req: Request, slug: string): Promise<SubscriptionCheckResult> => {
      if (!clerkConfigured) {
        return {
          authenticated: false,
          subscribed: false,
          userId: null,
          reason: 'clerk_not_configured',
        };
      }
      return checkSubscription(req, slug, configuredClerkClient);
    });

  app.get('/api/entitlement', authMiddleware, async (req: Request, res: Response) => {
    try {
      const result = await getAuthState(req, planSlug);
      const payload: Record<string, unknown> = {
        authenticated: result.authenticated,
        subscribed: result.subscribed,
        planSlug,
        userId: result.userId,
      };
      if (result.reason) {
        payload.reason = result.reason;
      }
      res.status(200).json(payload);
    } catch {
      res.status(500).json({
        error: 'Failed to verify subscription entitlement',
      });
    }
  });

  app.post('/api/typesafe/systemone', authMiddleware, async (req: Request, res: Response) => {
    let authResult: SubscriptionCheckResult;
    try {
      authResult = await getAuthState(req, planSlug);
    } catch {
      res.status(500).json({
        error: 'Failed to verify subscription entitlement',
      });
      return;
    }

    if (!authResult.authenticated) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    if (!authResult.subscribed) {
      res.status(403).json({
        error: 'Active subscription required',
        planSlug,
      });
      return;
    }

    await proxyTypesafeSystemOne(req, res, {
      apiKey: typesafeApiKey,
      upstreamUrl: options.typesafeUpstreamUrl,
      fetchImpl: options.fetchImpl,
    });
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(express.static(distDir));

  const indexHtmlPath = path.join(distDir, 'index.html');
  app.use((req: Request, res: Response) => {
    if (
      req.method === 'GET' &&
      !req.path.startsWith('/api/') &&
      req.path !== '/api' &&
      fs.existsSync(indexHtmlPath)
    ) {
      res.sendFile(indexHtmlPath);
      return;
    }
    res.status(404).send('Not found');
  });

  return app;
}
