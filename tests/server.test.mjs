import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before, describe } from 'node:test';
import { createApp } from '../dist-server/app.js';

function startServer(app) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

describe('Express backend server', () => {
  let tmpDistDir;

  before(async () => {
    tmpDistDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rollerderby-dist-'));
    await fs.writeFile(
      path.join(tmpDistDir, 'index.html'),
      '<!doctype html><html><body><div id="auth-gate-root"></div><div id="clerk-user-badge"></div></body></html>',
      'utf8',
    );
    await fs.writeFile(path.join(tmpDistDir, 'hello.txt'), 'static-ok', 'utf8');
  });

  after(async () => {
    if (tmpDistDir) {
      await fs.rm(tmpDistDir, { recursive: true, force: true });
    }
  });

  test('GET /healthz returns 200 { ok: true }', async () => {
    const app = createApp({
      env: {},
      distDir: tmpDistDir,
      authMiddleware: (_req, _res, next) => next(),
      getAuthState: async () => ({
        authenticated: false,
        subscribed: false,
        userId: null,
        reason: 'unauthenticated',
      }),
    });
    const { server, baseUrl } = await startServer(app);
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { ok: true });
    } finally {
      await closeServer(server);
    }
  });

  test('GET /api/config returns public config and never leaks secrets', async () => {
    const app = createApp({
      env: {
        CLERK_PUBLISHABLE_KEY: 'pk_test_example123',
        CLERK_SECRET_KEY: 'sk_test_SUPER_SECRET_DO_NOT_LEAK',
        TYPESAFE_API_KEY: 'ts_SECRET_DO_NOT_LEAK',
        CLERK_PLAN_SLUG: 'pro',
        CLERK_MONTHLY_PRICE_LABEL: '$5/month',
      },
      distDir: tmpDistDir,
      authMiddleware: (_req, _res, next) => next(),
      getAuthState: async () => ({
        authenticated: false,
        subscribed: false,
        userId: null,
      }),
    });
    const { server, baseUrl } = await startServer(app);
    try {
      const res = await fetch(`${baseUrl}/api/config`);
      assert.equal(res.status, 200);
      const raw = await res.text();
      assert.equal(raw.includes('sk_test_'), false);
      assert.equal(raw.includes('SUPER_SECRET'), false);
      assert.equal(raw.includes('ts_SECRET'), false);
      assert.equal(raw.includes('TYPESAFE_API_KEY'), false);
      assert.equal(raw.includes('CLERK_SECRET_KEY'), false);

      const json = JSON.parse(raw);
      assert.deepEqual(json, {
        publishableKey: 'pk_test_example123',
        planSlug: 'pro',
        priceLabel: '$5/month',
        clerkConfigured: true,
      });
    } finally {
      await closeServer(server);
    }
  });

  test('GET /api/entitlement reflects unauth, auth-no-plan, and auth-with-plan states', async () => {
    let mode = 'unauth';
    const app = createApp({
      env: {
        CLERK_PUBLISHABLE_KEY: 'pk_test_abc',
        CLERK_SECRET_KEY: 'sk_test_xyz',
        CLERK_PLAN_SLUG: 'pro',
      },
      distDir: tmpDistDir,
      authMiddleware: (_req, _res, next) => next(),
      getAuthState: async () => {
        if (mode === 'unauth') {
          return {
            authenticated: false,
            subscribed: false,
            userId: null,
            reason: 'unauthenticated',
          };
        }
        if (mode === 'no-plan') {
          return {
            authenticated: true,
            subscribed: false,
            userId: 'user_no_plan',
            reason: 'subscription_required',
          };
        }
        return {
          authenticated: true,
          subscribed: true,
          userId: 'user_subscribed',
        };
      },
    });
    const { server, baseUrl } = await startServer(app);
    try {
      mode = 'unauth';
      let res = await fetch(`${baseUrl}/api/entitlement`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        authenticated: false,
        subscribed: false,
        planSlug: 'pro',
        userId: null,
        reason: 'unauthenticated',
      });

      mode = 'no-plan';
      res = await fetch(`${baseUrl}/api/entitlement`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        authenticated: true,
        subscribed: false,
        planSlug: 'pro',
        userId: 'user_no_plan',
        reason: 'subscription_required',
      });

      mode = 'subscribed';
      res = await fetch(`${baseUrl}/api/entitlement`);
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        authenticated: true,
        subscribed: true,
        planSlug: 'pro',
        userId: 'user_subscribed',
      });
    } finally {
      await closeServer(server);
    }
  });

  test('POST /api/typesafe/systemone enforces 401/403 and proxies 200 with Bearer header', async () => {
    let authState = {
      authenticated: false,
      subscribed: false,
      userId: null,
      reason: 'unauthenticated',
    };
    const capturedCalls = [];
    const mockFetch = async (url, init) => {
      capturedCalls.push({ url, init });
      return new Response(JSON.stringify({ decision: 'clean_jam' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const app = createApp({
      env: {
        CLERK_PUBLISHABLE_KEY: 'pk_test_abc',
        CLERK_SECRET_KEY: 'sk_test_xyz',
        CLERK_PLAN_SLUG: 'pro',
        TYPESAFE_API_KEY: 'ts_test_bearer_key',
      },
      distDir: tmpDistDir,
      authMiddleware: (_req, _res, next) => next(),
      getAuthState: async () => authState,
      fetchImpl: mockFetch,
    });
    const { server, baseUrl } = await startServer(app);
    try {
      // Unauthenticated -> 401
      let res = await fetch(`${baseUrl}/api/typesafe/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'jam' }),
      });
      assert.equal(res.status, 401);
      assert.equal(capturedCalls.length, 0);

      // Authenticated without subscription -> 403
      authState = {
        authenticated: true,
        subscribed: false,
        userId: 'user_123',
        reason: 'subscription_required',
      };
      res = await fetch(`${baseUrl}/api/typesafe/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'jam' }),
      });
      assert.equal(res.status, 403);
      assert.deepEqual(await res.json(), {
        error: 'Active subscription required',
        planSlug: 'pro',
      });
      assert.equal(capturedCalls.length, 0);

      // Authenticated & subscribed -> 200 proxied with Bearer header
      authState = {
        authenticated: true,
        subscribed: true,
        userId: 'user_pro',
      };
      res = await fetch(`${baseUrl}/api/typesafe/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: 'jam', score: 12 }),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { decision: 'clean_jam' });
      assert.equal(capturedCalls.length, 1);
      assert.equal(capturedCalls[0].url, 'https://api.typesafe.ai/v1/systemone');
      assert.equal(capturedCalls[0].init.method, 'POST');
      assert.equal(capturedCalls[0].init.headers.Authorization, 'Bearer ts_test_bearer_key');
      assert.equal(capturedCalls[0].init.headers['Content-Type'], 'application/json');
      assert.deepEqual(JSON.parse(capturedCalls[0].init.body), { state: 'jam', score: 12 });
    } finally {
      await closeServer(server);
    }
  });

  test('POST /api/typesafe/systemone returns 503 when TYPESAFE_API_KEY is missing and 502 on network error', async () => {
    const missingKeyApp = createApp({
      env: {
        CLERK_PUBLISHABLE_KEY: 'pk_test_abc',
        CLERK_SECRET_KEY: 'sk_test_xyz',
      },
      distDir: tmpDistDir,
      authMiddleware: (_req, _res, next) => next(),
      getAuthState: async () => ({
        authenticated: true,
        subscribed: true,
        userId: 'user_pro',
      }),
    });
    const missingSrv = await startServer(missingKeyApp);
    try {
      const res = await fetch(`${missingSrv.baseUrl}/api/typesafe/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 503);
    } finally {
      await closeServer(missingSrv.server);
    }

    const netErrApp = createApp({
      env: {
        CLERK_PUBLISHABLE_KEY: 'pk_test_abc',
        CLERK_SECRET_KEY: 'sk_test_xyz',
        TYPESAFE_API_KEY: 'ts_key',
      },
      distDir: tmpDistDir,
      authMiddleware: (_req, _res, next) => next(),
      getAuthState: async () => ({
        authenticated: true,
        subscribed: true,
        userId: 'user_pro',
      }),
      fetchImpl: async () => {
        throw new Error('ECONNRESET');
      },
    });
    const netSrv = await startServer(netErrApp);
    try {
      const res = await fetch(`${netSrv.baseUrl}/api/typesafe/systemone`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 502);
    } finally {
      await closeServer(netSrv.server);
    }
  });

  test('Static files, SPA fallback, and API 404 behave correctly', async () => {
    const app = createApp({
      env: {},
      distDir: tmpDistDir,
      authMiddleware: (_req, _res, next) => next(),
      getAuthState: async () => ({
        authenticated: false,
        subscribed: false,
        userId: null,
      }),
    });
    const { server, baseUrl } = await startServer(app);
    try {
      const staticRes = await fetch(`${baseUrl}/hello.txt`);
      assert.equal(staticRes.status, 200);
      assert.equal(await staticRes.text(), 'static-ok');

      const rootRes = await fetch(`${baseUrl}/`);
      assert.equal(rootRes.status, 200);
      const rootHtml = await rootRes.text();
      assert.ok(rootHtml.includes('auth-gate-root'));

      const spaRes = await fetch(`${baseUrl}/play/replay/42`);
      assert.equal(spaRes.status, 200);
      assert.ok((await spaRes.text()).includes('clerk-user-badge'));

      const api404 = await fetch(`${baseUrl}/api/unknown-endpoint`);
      assert.equal(api404.status, 404);
      assert.deepEqual(await api404.json(), { error: 'Not found' });
    } finally {
      await closeServer(server);
    }
  });
});
