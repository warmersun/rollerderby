import './gateStyles.css';
import { Clerk } from '@clerk/clerk-js';
import { ui } from '@clerk/ui';
import { setJevAuthTokenProvider } from '../ai/jevBrains';

export interface ClerkGateOptions {
  gateRoot: HTMLElement;
  userBadgeRoot: HTMLElement;
  onUnlocked: () => void;
  onLocked: () => void;
}

export interface ClerkGateHandle {
  dispose: () => void;
}

interface PublicConfig {
  publishableKey: string;
  planSlug: string;
  priceLabel: string;
  clerkConfigured: boolean;
}

interface EntitlementResponse {
  authenticated: boolean;
  subscribed: boolean;
  planSlug?: string;
  userId?: string | null;
  reason?: string;
}

type GateView = 'loading' | 'setup' | 'signin' | 'pricing' | 'error' | 'unlocked';

const CLERK_APPEARANCE = {
  variables: {
    colorPrimary: '#22d3ee',
    colorBackground: '#0b1220',
    colorInputBackground: '#0f172a',
    colorInputText: '#f4f8fc',
    colorText: '#f4f8fc',
    colorTextSecondary: 'rgba(214, 228, 245, 0.78)',
    colorDanger: '#fb7185',
    borderRadius: '10px',
    fontFamily: "'Inter', 'Segoe UI', system-ui, -apple-system, BlinkMacSystemFont, sans-serif",
  },
  elements: {
    card: {
      backgroundColor: 'rgba(11, 18, 30, 0.92)',
      border: '1px solid rgba(220, 238, 255, 0.18)',
      boxShadow: 'none',
    },
    headerTitle: {
      color: '#f8fafc',
    },
    headerSubtitle: {
      color: 'rgba(214, 228, 245, 0.76)',
    },
    socialButtonsBlockButton: {
      backgroundColor: 'rgba(24, 38, 64, 0.85)',
      borderColor: 'rgba(220, 238, 255, 0.2)',
      color: '#f8fafc',
    },
    formButtonPrimary: {
      background: 'linear-gradient(135deg, #22d3ee 0%, #0284c7 100%)',
      color: '#041220',
      fontWeight: '800',
    },
  },
};

function readVitePublishableKey(): string {
  const meta = import.meta as unknown as { env?: Record<string, string | undefined> };
  return (meta.env?.VITE_CLERK_PUBLISHABLE_KEY ?? '').trim();
}

async function fetchPublicConfig(): Promise<PublicConfig> {
  const fallbackKey = readVitePublishableKey();
  const fallback: PublicConfig = {
    publishableKey: fallbackKey,
    planSlug: 'pro',
    priceLabel: '$5/month',
    clerkConfigured: Boolean(fallbackKey),
  };

  try {
    const res = await fetch('/api/config', {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return fallback;
    }
    const data = (await res.json()) as Partial<PublicConfig>;
    const publishableKey = (data.publishableKey ?? fallbackKey).trim();
    const planSlug = (data.planSlug ?? 'pro').trim() || 'pro';
    const priceLabel = (data.priceLabel ?? '$5/month').trim() || '$5/month';
    return {
      publishableKey,
      planSlug,
      priceLabel,
      clerkConfigured: Boolean(data.clerkConfigured && publishableKey) || Boolean(publishableKey),
    };
  } catch {
    return fallback;
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderShell(innerHtml: string): string {
  return `
    <div class="gate-backdrop-tracks" aria-hidden="true">
      <div class="gate-track-ring"></div>
    </div>
    <div class="gate-shell">
      ${innerHtml}
    </div>
  `;
}

export async function mountClerkGate(options: ClerkGateOptions): Promise<ClerkGateHandle> {
  const { gateRoot, userBadgeRoot, onUnlocked, onLocked } = options;

  let disposed = false;
  let clerk: Clerk | null = null;
  let unsubscribeListener: (() => void) | null = null;
  let currentView: GateView | null = null;
  let isUnlocked = false;
  let isChecking = false;
  let recheckQueued = false;
  let lastSessionId: string | null = null;
  let lastUserId: string | null = null;

  let signInMountEl: HTMLDivElement | null = null;
  let pricingMountEl: HTMLDivElement | null = null;
  let pricingUserBtnEl: HTMLDivElement | null = null;
  let floatingUserBtnEl: HTMLDivElement | null = null;

  const showGate = () => {
    gateRoot.classList.add('is-visible');
  };

  const hideGate = () => {
    gateRoot.classList.remove('is-visible');
  };

  const unmountGateWidgets = () => {
    if (!clerk) return;
    if (signInMountEl) {
      try {
        clerk.unmountSignIn(signInMountEl);
      } catch {
        // Widget may already be unmounted
      }
      signInMountEl = null;
    }
    if (pricingMountEl) {
      try {
        clerk.unmountPricingTable(pricingMountEl);
      } catch {
        // Widget may already be unmounted
      }
      pricingMountEl = null;
    }
    if (pricingUserBtnEl) {
      try {
        clerk.unmountUserButton(pricingUserBtnEl);
      } catch {
        // Widget may already be unmounted
      }
      pricingUserBtnEl = null;
    }
  };

  const unmountFloatingUserButton = () => {
    if (clerk && floatingUserBtnEl) {
      try {
        clerk.unmountUserButton(floatingUserBtnEl);
      } catch {
        // Ignore unmount error
      }
    }
    floatingUserBtnEl = null;
    userBadgeRoot.classList.remove('is-visible');
    userBadgeRoot.innerHTML = '';
  };

  const lockGame = () => {
    setJevAuthTokenProvider(null);
    unmountFloatingUserButton();
    if (isUnlocked) {
      isUnlocked = false;
      onLocked();
    }
  };

  const renderLoading = (message = 'Checking rink credentials...') => {
    unmountGateWidgets();
    currentView = 'loading';
    showGate();
    gateRoot.innerHTML = renderShell(`
      <div class="gate-card gate-card-centered">
        <span class="gate-brand-star" aria-hidden="true">&#9733;</span>
        <div class="gate-spinner" role="status" aria-label="Loading"></div>
        <div style="font-size:15px;font-weight:700;color:#f8fafc;">${escapeHtml(message)}</div>
        <p class="gate-footnote">Flat Track Roller Derby</p>
      </div>
    `);
  };

  const renderSetupRequired = (priceLabel: string) => {
    lockGame();
    unmountGateWidgets();
    currentView = 'setup';
    showGate();
    gateRoot.innerHTML = renderShell(`
      <div class="gate-card gate-card-centered">
        <span class="gate-pill-rose">Setup Required</span>
        <h2 style="margin:0;font-size:26px;font-weight:900;letter-spacing:-0.015em;">
          Clerk Authentication Not Configured
        </h2>
        <p style="margin:0;font-size:14.5px;line-height:1.55;color:rgba(214,228,245,0.82);">
          Flat Track Roller Derby requires Clerk environment variables to protect the
          <strong>${escapeHtml(priceLabel)}</strong> subscription gate and AI backend proxy.
        </p>
        <div class="gate-code-block">CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_SECRET_KEY=sk_test_...
CLERK_PLAN_SLUG=pro
CLERK_MONTHLY_PRICE_LABEL=${escapeHtml(priceLabel)}</div>
        <p class="gate-footnote">
          Add these variables to <code>.env.local</code> (or Render environment settings) and restart the server.
        </p>
        <div class="gate-actions">
          <button type="button" class="gate-btn gate-btn-primary" id="gate-setup-retry">
            Retry Connection
          </button>
        </div>
      </div>
    `);
    const retryBtn = gateRoot.querySelector<HTMLButtonElement>('#gate-setup-retry');
    retryBtn?.addEventListener('click', () => {
      if (!disposed) {
        void initialize();
      }
    });
  };

  const renderError = (detail: string, onRetry: () => void) => {
    lockGame();
    unmountGateWidgets();
    currentView = 'error';
    showGate();
    gateRoot.innerHTML = renderShell(`
      <div class="gate-card gate-card-centered">
        <span class="gate-pill-rose">Verification Issue</span>
        <h2 style="margin:0;font-size:24px;font-weight:900;">Could Not Verify Access</h2>
        <div class="gate-status-note error">${escapeHtml(detail)}</div>
        <div class="gate-actions">
          <button type="button" class="gate-btn gate-btn-primary" id="gate-error-retry">
            Try Again
          </button>
        </div>
      </div>
    `);
    const retryBtn = gateRoot.querySelector<HTMLButtonElement>('#gate-error-retry');
    retryBtn?.addEventListener('click', onRetry);
  };

  const renderSignIn = (priceLabel: string) => {
    lockGame();
    if (currentView === 'signin' && signInMountEl && gateRoot.contains(signInMountEl)) {
      showGate();
      return;
    }
    unmountGateWidgets();
    currentView = 'signin';
    showGate();

    gateRoot.innerHTML = renderShell(`
      <div class="gate-signin-grid">
        <section class="gate-hero">
          <div class="gate-pass-badge">
            <span class="gate-pass-dot" aria-hidden="true"></span>
            <span>${escapeHtml(priceLabel)} All-Access Pass</span>
          </div>
          <h1 class="gate-title">
            Flat Track
            <span class="gate-title-accent">Roller Derby</span>
          </h1>
          <p class="gate-subtitle">
            Step onto the oval for high-speed 3D flat-track action. Sign in to unlock your
            <strong>${escapeHtml(priceLabel)}</strong> pass and skate with live AI referees and coaching.
          </p>
          <ul class="gate-features">
            <li class="gate-feature-item">
              <span class="gate-feature-icon cyan" aria-hidden="true">&#9889;</span>
              <div class="gate-feature-text">
                <strong>3D Flat-Track Jammer &amp; Blocker Gameplay</strong>
                <span>Play offense, defense, or both — execute apex jumps, jukes, spins, hip checks, and star passes.</span>
              </div>
            </li>
            <li class="gate-feature-item">
              <span class="gate-feature-icon gold" aria-hidden="true">&#9733;</span>
              <div class="gate-feature-text">
                <strong>AI Referees &amp; Coach</strong>
                <span>Live WFTDA penalty reviews, pack awareness, and real-time bench coaching powered by TypeSafe AI.</span>
              </div>
            </li>
            <li class="gate-feature-item">
              <span class="gate-feature-icon rose" aria-hidden="true">&#9654;</span>
              <div class="gate-feature-text">
                <strong>Jam Replays</strong>
                <span>Rewind key scoring passes, big hits, and close referee calls from every angle.</span>
              </div>
            </li>
          </ul>
        </section>

        <section class="gate-card" aria-label="Sign in">
          <div id="gate-signin-mount" class="gate-auth-mount"></div>
        </section>
      </div>
    `);

    signInMountEl = gateRoot.querySelector<HTMLDivElement>('#gate-signin-mount');
    if (clerk && signInMountEl) {
      clerk.mountSignIn(signInMountEl, {
        appearance: CLERK_APPEARANCE,
      });
    }
  };

  const renderPricing = (
    config: PublicConfig,
    statusMessage?: { kind: 'info' | 'error'; text: string },
    onRefresh?: () => Promise<void>,
  ) => {
    lockGame();
    const canReuse =
      currentView === 'pricing' &&
      pricingMountEl &&
      pricingUserBtnEl &&
      gateRoot.contains(pricingMountEl);

    if (canReuse) {
      showGate();
      const noteEl = gateRoot.querySelector<HTMLDivElement>('#gate-pricing-status');
      if (noteEl) {
        if (statusMessage) {
          noteEl.className = `gate-status-note ${statusMessage.kind}`;
          noteEl.textContent = statusMessage.text;
          noteEl.hidden = false;
        } else {
          noteEl.hidden = true;
          noteEl.textContent = '';
        }
      }
      return;
    }

    unmountGateWidgets();
    currentView = 'pricing';
    showGate();

    gateRoot.innerHTML = renderShell(`
      <header class="gate-topbar">
        <div class="gate-brand-mini">
          <span class="gate-brand-star" aria-hidden="true">&#9733;</span>
          <span>Flat Track Roller Derby</span>
        </div>
        <div class="gate-topbar-account">
          <span>Signed in</span>
          <div id="gate-pricing-user-btn"></div>
        </div>
      </header>

      <section class="gate-card gate-card-billing">
        <div class="gate-callout">
          <span class="gate-pill-rose">${escapeHtml(config.priceLabel)} Subscription Required</span>
          <h2>Unlock Your All-Access Derby Pass</h2>
          <p>
            Subscribe to the <strong>${escapeHtml(config.priceLabel)}</strong> plan below to enter
            the rink with full 3D gameplay, AI Referees &amp; Coach, and Jam Replays.
          </p>
        </div>

        <div id="gate-pricing-mount" class="gate-pricing-mount"></div>

        <div
          id="gate-pricing-status"
          class="gate-status-note ${statusMessage ? statusMessage.kind : 'info'}"
          ${statusMessage ? '' : 'hidden'}
        >${statusMessage ? escapeHtml(statusMessage.text) : ''}</div>

        <div class="gate-actions">
          <button type="button" class="gate-btn gate-btn-primary" id="gate-refresh-sub">
            Refresh Subscription Status
          </button>
        </div>
        <p class="gate-footnote">
          Already completed checkout? Your pass unlocks automatically once your session updates, or click refresh above.
        </p>
      </section>
    `);

    pricingUserBtnEl = gateRoot.querySelector<HTMLDivElement>('#gate-pricing-user-btn');
    pricingMountEl = gateRoot.querySelector<HTMLDivElement>('#gate-pricing-mount');
    const refreshBtn = gateRoot.querySelector<HTMLButtonElement>('#gate-refresh-sub');

    if (clerk && pricingUserBtnEl) {
      clerk.mountUserButton(pricingUserBtnEl, {
        appearance: CLERK_APPEARANCE,
      });
    }

    if (clerk && pricingMountEl) {
      clerk.mountPricingTable(pricingMountEl, {
        for: 'user',
        highlightedPlan: config.planSlug,
        appearance: CLERK_APPEARANCE,
        checkoutProps: {
          appearance: CLERK_APPEARANCE,
        },
      });
    }

    refreshBtn?.addEventListener('click', () => {
      if (!onRefresh || disposed) return;
      refreshBtn.disabled = true;
      const originalLabel = refreshBtn.textContent ?? 'Refresh Subscription Status';
      refreshBtn.textContent = 'Checking status...';
      void onRefresh().finally(() => {
        if (!disposed) {
          refreshBtn.disabled = false;
          refreshBtn.textContent = originalLabel;
        }
      });
    });
  };

  const unlockGame = () => {
    if (!clerk) return;
    unmountGateWidgets();
    hideGate();
    currentView = 'unlocked';

    setJevAuthTokenProvider(async () => {
      try {
        return (await clerk?.session?.getToken()) ?? null;
      } catch {
        return null;
      }
    });

    if (!floatingUserBtnEl) {
      userBadgeRoot.classList.add('is-visible');
      const mountNode = document.createElement('div');
      userBadgeRoot.appendChild(mountNode);
      clerk.mountUserButton(mountNode, {
        appearance: CLERK_APPEARANCE,
      });
      floatingUserBtnEl = mountNode;
    }

    if (!isUnlocked) {
      isUnlocked = true;
      onUnlocked();
    }
  };

  const verifyServerEntitlement = async (
    token: string | null,
  ): Promise<{ ok: true; data: EntitlementResponse } | { ok: false; error: string }> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    try {
      const res = await fetch('/api/entitlement', {
        method: 'GET',
        credentials: 'include',
        headers,
      });
      if (!res.ok) {
        return {
          ok: false,
          error: `Entitlement check returned HTTP ${res.status}. Please try again.`,
        };
      }
      const data = (await res.json()) as EntitlementResponse;
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        error: `Unable to reach subscription server (${err instanceof Error ? err.message : 'network error'}).`,
      };
    }
  };

  const evaluateAccess = async (config: PublicConfig, forceReload = false): Promise<void> => {
    if (disposed || !clerk) return;
    if (isChecking) {
      recheckQueued = true;
      return;
    }

    isChecking = true;
    try {
      const session = clerk.session;
      const user = clerk.user;

      if (!session || !user) {
        renderSignIn(config.priceLabel);
        return;
      }

      let token: string | null = null;
      if (forceReload) {
        try {
          await session.reload();
        } catch {
          // Proceed with forced token refresh below
        }
        try {
          token = await session.getToken({ skipCache: true });
        } catch {
          token = null;
        }
      } else {
        try {
          token = await session.getToken();
        } catch {
          token = null;
        }
      }

      let clientHasPlan = false;
      try {
        clientHasPlan = Boolean(session.checkAuthorization({ plan: config.planSlug }));
      } catch {
        clientHasPlan = false;
      }

      const serverResult = await verifyServerEntitlement(token);
      if (disposed) return;

      if (!serverResult.ok) {
        if (currentView === 'pricing') {
          renderPricing(
            config,
            { kind: 'error', text: serverResult.error },
            () => evaluateAccess(config, true),
          );
        } else if (!isUnlocked) {
          renderError(serverResult.error, () => {
            void evaluateAccess(config, true);
          });
        }
        return;
      }

      const ent = serverResult.data;
      if (ent.authenticated && ent.subscribed) {
        unlockGame();
        return;
      }

      if (!ent.authenticated) {
        renderSignIn(config.priceLabel);
        return;
      }

      const statusNote = forceReload
        ? clientHasPlan
          ? {
              kind: 'info' as const,
              text: 'Checkout detected on your session — waiting for server confirmation. Click Refresh in a moment.',
            }
          : {
              kind: 'info' as const,
              text: `No active "${config.planSlug}" subscription found yet. Complete checkout above and try refreshing again.`,
            }
        : undefined;

      renderPricing(config, statusNote, () => evaluateAccess(config, true));
    } finally {
      isChecking = false;
      if (recheckQueued && !disposed) {
        recheckQueued = false;
        void evaluateAccess(config, false);
      }
    }
  };

  let activeConfig: PublicConfig | null = null;

  const initialize = async (): Promise<void> => {
    renderLoading('Connecting to Flat Track Roller Derby...');

    const config = await fetchPublicConfig();
    if (disposed) return;
    activeConfig = config;

    if (!config.publishableKey) {
      renderSetupRequired(config.priceLabel);
      return;
    }

    try {
      if (!clerk) {
        clerk = new Clerk(config.publishableKey);
      }
      await clerk.load({
        ui,
        appearance: CLERK_APPEARANCE,
      });
    } catch (err) {
      if (disposed) return;
      renderError(
        `Failed to initialize authentication (${err instanceof Error ? err.message : String(err)}).`,
        () => {
          void initialize();
        },
      );
      return;
    }

    if (disposed) return;

    lastSessionId = clerk.session?.id ?? null;
    lastUserId = clerk.user?.id ?? null;

    await evaluateAccess(config, false);
    if (disposed) return;

    if (!unsubscribeListener) {
      unsubscribeListener = clerk.addListener((resources) => {
        if (disposed || !activeConfig) return;

        const nextSessionId = resources.session?.id ?? null;
        const nextUserId = resources.user?.id ?? null;
        const sessionChanged = nextSessionId !== lastSessionId || nextUserId !== lastUserId;
        lastSessionId = nextSessionId;
        lastUserId = nextUserId;

        if (!resources.session || !resources.user) {
          renderSignIn(activeConfig.priceLabel);
          return;
        }

        if (sessionChanged) {
          void evaluateAccess(activeConfig, true);
          return;
        }

        let clientHasPlan = false;
        try {
          clientHasPlan = Boolean(resources.session.checkAuthorization({ plan: activeConfig.planSlug }));
        } catch {
          clientHasPlan = false;
        }

        // Auto-unlock when checkout completes, or re-verify if entitlement drops.
        if (!isUnlocked && clientHasPlan) {
          void evaluateAccess(activeConfig, true);
        } else if (isUnlocked && !clientHasPlan) {
          void evaluateAccess(activeConfig, true);
        }
      });
    }
  };

  void initialize();

  return {
    dispose: () => {
      disposed = true;
      if (unsubscribeListener) {
        unsubscribeListener();
        unsubscribeListener = null;
      }
      setJevAuthTokenProvider(null);
      unmountGateWidgets();
      unmountFloatingUserButton();
      hideGate();
    },
  };
}
