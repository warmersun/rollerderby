import type { Request, Response } from 'express';

export const DEFAULT_TYPESAFE_UPSTREAM_URL = 'https://api.typesafe.ai/v1/systemone';

export interface TypesafeProxyOptions {
  apiKey: string;
  upstreamUrl?: string;
  fetchImpl?: typeof fetch;
}

export async function proxyTypesafeSystemOne(
  req: Request,
  res: Response,
  options: TypesafeProxyOptions,
): Promise<void> {
  const apiKey = options.apiKey.trim();
  if (!apiKey) {
    res.status(503).json({
      error: 'Typesafe API key is not configured on the server',
    });
    return;
  }

  const upstreamUrl = options.upstreamUrl ?? DEFAULT_TYPESAFE_UPSTREAM_URL;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  let upstreamResponse: globalThis.Response;
  try {
    upstreamResponse = await fetchImpl(upstreamUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(req.body ?? {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Upstream request failed';
    res.status(502).json({
      error: 'Failed to reach Typesafe upstream service',
      detail: message,
    });
    return;
  }

  const contentType = upstreamResponse.headers.get('content-type');
  const rawBody = await upstreamResponse.text();

  if (contentType) {
    res.setHeader('Content-Type', contentType);
  }
  res.status(upstreamResponse.status).send(rawBody);
}
