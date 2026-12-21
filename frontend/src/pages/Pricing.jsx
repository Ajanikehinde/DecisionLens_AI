import React, { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams, useNavigate } from "react-router-dom";
import api, { formatApiError } from "@/lib/api";
import {
  billingConfigMessage,
  canManageBilling,
  describeBilling,
  isCheckoutAvailable,
  isPlanChangeConflict,
  isSafeBillingUrl,
  notifyTierChanged,
} from "@/lib/billing";
import { Check, Sparkles, Crown, Rocket, ArrowRight, AlertTriangle, CreditCard } from "lucide-react";

const TIER_ICONS = {
  starter: Rocket,
  pro: Sparkles,
  team: Crown,
};

const TIER_THEME = {
  starter: {
    border: "border-white/10",
    ring: "",
    badge: "text-slate-300 border-white/10 bg-white/5",
    glow: "",
  },
  pro: {
    border: "border-violet-500/40",
    ring: "ring-2 ring-violet-500/30",
    badge: "text-violet-200 border-violet-500/40 bg-violet-500/10",
    glow: "shadow-[0_0_60px_-10px_rgba(139,92,246,0.45)]",
  },
  team: {
    border: "border-blue-500/30",
    ring: "",
    badge: "text-blue-200 border-blue-500/30 bg-blue-500/10",
    glow: "",
  },
};

// Test-card instructions are only useful against the Stripe sandbox. Gated on an explicit
// build flag so a production bundle never tells a real customer to type 4242.
const SHOW_TEST_CARDS =
  process.env.REACT_APP_SHOW_TEST_CARDS === "true" && process.env.NODE_ENV !== "production";

// How many times we ask the server whether the webhook has landed yet. 10 x 2s is plenty for
// a normal webhook; past that the copy says the payment is confirmed but activation is still
// in progress, rather than claiming a tier the server has not granted.
const MAX_POLLS = 10;
const POLL_INTERVAL_MS = 2000;

function PollingBanner({ status }) {
  return (
    <div
      data-testid="checkout-polling-banner"
      className="card p-4 border border-violet-500/30 bg-violet-500/5 flex items-center gap-3"
    >
      <span className="inline-flex gap-1">
        <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse" />
        <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse [animation-delay:200ms]" />
        <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse [animation-delay:400ms]" />
      </span>
      <span className="text-sm text-violet-200">{status}</span>
    </div>
  );
}

export default function Pricing() {
  const [tiers, setTiers] = useState([]);
  const [loadError, setLoadError] = useState(null);
  const [me, setMe] = useState(null);
  const [loadingTier, setLoadingTier] = useState(null);
  const [openingPortal, setOpeningPortal] = useState(false);
  const [polling, setPolling] = useState(null); // {status, kind:"pending|success|failed"}
  const [err, setErr] = useState("");
  const [planChangeHint, setPlanChangeHint] = useState("");
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const aliveRef = useRef(true);
  const tiersRef = useRef([]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    setLoadError(null);
    try {
      const [t, m] = await Promise.all([
        api.get("/billing/tiers"),
        api.get("/billing/me"),
      ]);
      setTiers(t.data);
      tiersRef.current = t.data;
      setMe(m.data);
      return m.data;
    } catch (e) {
      // Without this, a failure left `tiers` empty and the page rendered as a blank
      // area with no message at all.
      setLoadError(`Could not load pricing: ${formatApiError(e.response?.data?.detail)}`);
      return null;
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const clearParam = useCallback(
    (key) => {
      const next = new URLSearchParams(params);
      next.delete(key);
      setParams(next, { replace: true });
    },
    [params, setParams]
  );

  // Handle the return from Stripe. The browser redirect is NOT evidence of payment: the
  // server writes entitlement only from a verified webhook, so we poll the status endpoint
  // until it reports that the entitlement actually landed, and never announce a tier we
  // cannot see.
  useEffect(() => {
    const sessionId = params.get("session_id");
    const canceled = params.get("canceled");
    if (canceled) {
      setPolling({ status: "Checkout canceled. No charge was made.", kind: "failed" });
      clearParam("canceled");
      return;
    }
    if (!sessionId) return;

    let attempts = 0;
    let stopped = false;
    let timer = null;
    setPolling({ status: "Confirming payment with Stripe…", kind: "pending" });

    const finish = () => {
      stopped = true;
    };
    const schedule = () => {
      timer = setTimeout(poll, POLL_INTERVAL_MS);
    };

    const poll = async () => {
      if (stopped || !aliveRef.current) return;
      attempts += 1;
      let body = null;
      try {
        const r = await api.get(`/billing/status/${sessionId}`);
        body = r.data;
      } catch (e) {
        if (attempts < MAX_POLLS) {
          schedule();
          return;
        }
        setPolling({
          status:
            formatApiError(e.response?.data?.detail?.message) ||
            "Could not verify the payment. Check Settings → Billing in a minute.",
          kind: "failed",
        });
        clearParam("session_id");
        return;
      }

      // The entitlement is written by the webhook, which can arrive a moment after the
      // browser redirect. `entitlement_tier` is what the server will actually enforce.
      if (body.tier && body.entitlement_tier === body.tier) {
        const known = tiersRef.current.find((t) => t.id === body.tier)?.name;
        const name = known || body.tier.charAt(0).toUpperCase() + body.tier.slice(1);
        setPolling({ status: `Payment confirmed — ${name} is active.`, kind: "success" });
        finish();
        notifyTierChanged(body.tier);
        await refresh();
        clearParam("session_id");
        return;
      }

      if (body.status === "expired") {
        setPolling({ status: "The Stripe session expired. Try again.", kind: "failed" });
        finish();
        clearParam("session_id");
        return;
      }

      if (body.payment_status === "paid") {
        setPolling({
          status: "Payment confirmed. Activating your subscription…",
          kind: "pending",
        });
      }

      if (attempts < MAX_POLLS) {
        schedule();
        return;
      }
      finish();
      setPolling({
        status:
          "Payment confirmed. Activation is still in progress — reload in a minute; you will not be charged twice.",
        kind: "pending",
      });
      clearParam("session_id");
    };

    poll();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
    // Tiers only affect the success copy, and re-running would restart polling.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function subscribe(tierId) {
    if (tierId === "starter") return;
    setErr("");
    setPlanChangeHint("");
    setLoadingTier(tierId);
    try {
      // No origin_url: the backend builds Stripe redirects from its own configuration.
      const r = await api.post("/billing/checkout", { tier: tierId });
      const url = r.data?.url;
      if (!isSafeBillingUrl(url)) {
        setErr("Stripe returned an unexpected checkout address, so the redirect was blocked.");
        setLoadingTier(null);
        return;
      }
      window.location.assign(url);
    } catch (e) {
      const detail = e.response?.data?.detail;
      if (isPlanChangeConflict(e)) {
        setPlanChangeHint(formatApiError(detail));
      } else {
        setErr(formatApiError(detail) || e.message);
      }
      setLoadingTier(null);
    }
  }

  async function openPortal() {
    setErr("");
    setPlanChangeHint("");
    setOpeningPortal(true);
    try {
      const r = await api.post("/billing/portal", {});
      const url = r.data?.url;
      if (!isSafeBillingUrl(url)) {
        setErr("Stripe returned an unexpected billing address, so the redirect was blocked.");
        setOpeningPortal(false);
        return;
      }
      window.location.assign(url);
    } catch (e) {
      setErr(formatApiError(e.response?.data?.detail) || e.message);
      setOpeningPortal(false);
    }
  }

  const billing = me?.billing;
  const summary = describeBilling(billing, me?.tier_meta?.name);
  const configMessage = billingConfigMessage(billing?.configuration_error);
  const portalAvailable = canManageBilling(me);
  const hasRecurring =
    billing?.mode === "subscription" && me?.tier && me.tier !== "starter";

  return (
    <div className="space-y-8" data-testid="pricing-page">
      <div className="text-center max-w-2xl mx-auto">
        <div className="label-eyebrow">Pricing</div>
        <h1 className="font-sora text-4xl font-semibold mt-2 leading-tight">
          Pay for the decisions that matter.
        </h1>
        <p className="text-slate-400 text-sm mt-3 leading-relaxed">
          Monthly subscriptions, billed through Stripe. Start free, upgrade when you need
          more AI critique, and cancel any time — you keep access until the end of the
          period you have already paid for.
        </p>
        {me && me.tier !== "starter" && (
          <div
            data-testid="current-tier-banner"
            data-state={summary.tone}
            className={`mt-4 inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs border rounded-full px-3 py-1.5 ${
              summary.tone === "warning"
                ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                : summary.tone === "danger"
                ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
            }`}
          >
            <Check size={12} />
            <span data-testid="current-tier-summary">{summary.headline}</span>
            {billing?.mode === "subscription" && (
              <span className="opacity-60">
                · {summary.date ? "monthly plan" : "renewal date pending"}
              </span>
            )}
          </div>
        )}
      </div>

      {billing?.payment_failed && (
        <div
          role="alert"
          data-testid="payment-failed-banner"
          className="max-w-2xl mx-auto card p-4 border border-amber-500/40 bg-amber-500/10 flex items-start gap-3"
        >
          <AlertTriangle size={16} className="text-amber-400 mt-0.5 shrink-0" />
          <div className="flex-1">
            <p className="text-sm text-amber-100 font-medium">Your last payment failed.</p>
            <p className="text-xs text-amber-200/80 mt-1">{summary.detail}</p>
            {portalAvailable && (
              <button
                onClick={openPortal}
                disabled={openingPortal}
                className="btn btn-secondary mt-3 disabled:opacity-60"
                data-testid="payment-failed-manage"
              >
                <CreditCard size={14} />
                {openingPortal ? "Opening…" : "Update payment method"}
              </button>
            )}
          </div>
        </div>
      )}

      {configMessage && (
        <div
          role="alert"
          data-testid="billing-config-banner"
          className="max-w-2xl mx-auto card p-4 border border-rose-500/30 bg-rose-500/5 flex items-start gap-3"
        >
          <AlertTriangle size={16} className="text-rose-400 mt-0.5 shrink-0" />
          <p className="text-sm text-rose-200">{configMessage}</p>
        </div>
      )}

      {portalAvailable && (
        <div className="max-w-2xl mx-auto flex flex-wrap items-center justify-between gap-3 card p-4">
          <div>
            <div className="text-sm text-slate-200">Manage Billing</div>
            <div className="text-xs text-slate-500">
              Change plan, cancel, update your card, or download invoices — all handled by
              Stripe.
            </div>
          </div>
          <button
            onClick={openPortal}
            disabled={openingPortal}
            className="btn btn-secondary disabled:opacity-60"
            data-testid="manage-billing-button"
          >
            <CreditCard size={14} />
            {openingPortal ? "Opening…" : "Manage Billing"}
          </button>
        </div>
      )}

      {polling && (
        <div className="max-w-2xl mx-auto">
          {polling.kind === "pending" && <PollingBanner status={polling.status} />}
          {polling.kind === "success" && (
            <div
              data-testid="checkout-success-banner"
              className="card p-4 border border-emerald-500/30 bg-emerald-500/5 text-emerald-200 text-sm"
            >
              {polling.status}
            </div>
          )}
          {polling.kind === "failed" && (
            <div
              data-testid="checkout-fail-banner"
              className="card p-4 border border-rose-500/30 bg-rose-500/5 text-rose-200 text-sm"
            >
              {polling.status}
            </div>
          )}
        </div>
      )}

      {planChangeHint && (
        <div
          role="status"
          data-testid="plan-change-banner"
          className="max-w-2xl mx-auto card p-4 border border-violet-500/30 bg-violet-500/5 flex items-start gap-3"
        >
          <AlertTriangle size={16} className="text-violet-300 mt-0.5 shrink-0" />
          <div className="flex-1">
            <p className="text-sm text-violet-100">{planChangeHint}</p>
            {portalAvailable && (
              <button
                onClick={openPortal}
                disabled={openingPortal}
                className="btn btn-secondary mt-3 disabled:opacity-60"
                data-testid="plan-change-manage"
              >
                Open Manage Billing
              </button>
            )}
          </div>
        </div>
      )}

      {err && (
        <div className="max-w-2xl mx-auto text-sm text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2">
          {err}
        </div>
      )}

      {loadError && (
        <div
          role="alert"
          data-testid="pricing-error"
          className="max-w-2xl mx-auto card p-4 border-rose-500/30 bg-rose-500/5 flex items-start gap-3"
        >
          <AlertTriangle size={16} className="text-rose-400 mt-0.5 shrink-0" />
          <div className="flex-1">
            <p className="text-sm text-rose-200">{loadError}</p>
            <button onClick={refresh} className="btn btn-secondary mt-2" data-testid="pricing-retry">
              Try again
            </button>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-3 gap-5 max-w-6xl mx-auto">
        {tiers.map((t) => {
          const Icon = TIER_ICONS[t.id] || Sparkles;
          const theme = TIER_THEME[t.id] || TIER_THEME.starter;
          const isCurrent = me?.tier === t.id;
          const isFree = t.price === 0;
          const purchasable = isCheckoutAvailable(me, t.id);
          return (
            <div
              key={t.id}
              className={`card p-6 relative ${theme.border} ${theme.ring} ${theme.glow}`}
              data-testid={`tier-card-${t.id}`}
            >
              {t.id === "pro" && (
                <div className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-violet-600 text-white text-[10px] font-mono uppercase tracking-widest shadow-[0_0_20px_rgba(139,92,246,0.5)]">
                  Most Popular
                </div>
              )}
              <div className="flex items-center gap-3 mb-4">
                <div
                  className={`w-10 h-10 rounded-lg border flex items-center justify-center ${theme.badge}`}
                >
                  <Icon size={16} />
                </div>
                <div>
                  <div className="font-sora text-lg font-semibold">{t.name}</div>
                  <div className="text-xs text-slate-500">{t.tagline}</div>
                </div>
              </div>

              <div className="flex items-baseline gap-1">
                <span className="metric-num text-4xl">
                  ${t.price.toFixed(0)}
                </span>
                {!isFree && <span className="text-slate-500 text-sm">/ month</span>}
              </div>
              <div className="text-xs text-slate-500 font-mono mt-1">{t.billed}</div>

              <div className="my-5 h-px bg-white/5" />

              <ul className="space-y-2.5 mb-6">
                {t.features.map((f) => (
                  <li key={f} className="flex items-start gap-2 text-sm text-slate-300">
                    <Check size={14} className="text-emerald-400 shrink-0 mt-0.5" />
                    {f}
                  </li>
                ))}
              </ul>

              {isCurrent ? (
                <button
                  disabled
                  className="btn btn-secondary w-full justify-center opacity-60 cursor-not-allowed"
                  data-testid={`tier-current-${t.id}`}
                >
                  <Check size={14} /> Your current plan
                </button>
              ) : isFree ? (
                <button
                  onClick={() => navigate("/")}
                  className="btn btn-secondary w-full justify-center"
                  data-testid={`tier-btn-${t.id}`}
                >
                  Continue free
                </button>
              ) : hasRecurring ? (
                // Changing a live subscription goes through Stripe so proration and the
                // downgrade schedule are applied by the party that owns the billing. An
                // expired subscription is not live: the backend allows a fresh Checkout
                // (see _checkout_blocker), so it falls through to the subscribe button.
                <button
                  onClick={portalAvailable ? openPortal : undefined}
                  disabled={!portalAvailable || openingPortal}
                  className={`btn w-full justify-center disabled:opacity-60 ${
                    t.id === "pro" ? "btn-primary" : "btn-secondary"
                  }`}
                  data-testid={`tier-btn-${t.id}`}
                  title={
                    portalAvailable
                      ? "Change plans from Manage Billing"
                      : "Plan changes need a Stripe billing profile"
                  }
                >
                  <CreditCard size={14} />
                  {portalAvailable ? "Change plan" : "Unavailable"}
                </button>
              ) : (
                <button
                  onClick={() => subscribe(t.id)}
                  disabled={loadingTier === t.id || !purchasable}
                  className={`btn w-full justify-center ${
                    t.id === "pro" ? "btn-primary" : "btn-secondary"
                  } disabled:opacity-60`}
                  data-testid={`tier-btn-${t.id}`}
                  title={purchasable ? undefined : "Subscription billing is not configured"}
                >
                  {loadingTier === t.id
                    ? "Redirecting…"
                    : purchasable
                    ? `Subscribe to ${t.name}`
                    : "Unavailable"}
                  {purchasable && <ArrowRight size={14} />}
                </button>
              )}
            </div>
          );
        })}
      </div>

      <div className="max-w-3xl mx-auto text-center text-[11px] font-mono text-slate-600 leading-relaxed">
        Payments processed securely by Stripe. Subscriptions renew monthly until canceled.
        {SHOW_TEST_CARDS && (
          <>
            {" "}
            · Test mode · Use card{" "}
            <span className="text-slate-400">4242 4242 4242 4242</span> · any future date · any
            CVC
          </>
        )}
      </div>
    </div>
  );
}
