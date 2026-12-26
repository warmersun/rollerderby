import {
  clerkClient,
  clerkMiddleware,
  createClerkClient,
  getAuth,
  type BillingSubscription,
  type ClerkClient,
} from '@clerk/express';
import type { Request, RequestHandler } from 'express';

export interface SubscriptionCheckResult {
  authenticated: boolean;
  subscribed: boolean;
  userId: string | null;
  reason?: string;
}

export interface ClerkMiddlewareConfig {
  publishableKey: string;
  secretKey: string;
}

export function createClerkAuthMiddleware(config: ClerkMiddlewareConfig): RequestHandler {
  return clerkMiddleware({
    publishableKey: config.publishableKey,
    secretKey: config.secretKey,
  });
}

export function createConfiguredClerkClient(config: ClerkMiddlewareConfig): ClerkClient {
  return createClerkClient({
    publishableKey: config.publishableKey,
    secretKey: config.secretKey,
  });
}

function hasActivePlanItem(subscription: BillingSubscription, planSlug: string): boolean {
  for (const item of subscription.subscriptionItems ?? []) {
    const isActive =
      item.status === 'active' || item.status === 'past_due' || item.isFreeTrial === true;
    if (!isActive) continue;
    if (item.plan?.slug === planSlug) {
      return true;
    }
  }
  return false;
}

export async function checkSubscription(
  req: Request,
  planSlug: string,
  client: ClerkClient = clerkClient,
): Promise<SubscriptionCheckResult> {
  const auth = getAuth(req);
  const userId = auth?.userId ?? null;

  if (!userId) {
    return {
      authenticated: false,
      subscribed: false,
      userId: null,
      reason: 'unauthenticated',
    };
  }

  if (typeof auth.has === 'function' && auth.has({ plan: planSlug }) === true) {
    return {
      authenticated: true,
      subscribed: true,
      userId,
    };
  }

  // Fallback to Clerk Billing API so newly purchased plans unlock immediately before JWT refresh.
  try {
    if (typeof client.billing?.getUserBillingSubscription === 'function') {
      const subscription = await client.billing.getUserBillingSubscription(userId);
      if (hasActivePlanItem(subscription, planSlug)) {
        return {
          authenticated: true,
          subscribed: true,
          userId,
        };
      }
    }
  } catch {
    // Non-fatal: fall through to subscription_required if billing lookup fails.
  }

  return {
    authenticated: true,
    subscribed: false,
    userId,
    reason: 'subscription_required',
  };
}
