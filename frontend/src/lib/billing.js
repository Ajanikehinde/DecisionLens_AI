/**
 * Billing presentation helpers.
 *
 * Kept out of the pages because two of them (Pricing and Settings) render the same state,
 * and because "what does this date mean" is the one place where a mistake is expensive:
 * a one-time pass that says "renews" and a subscription that says "expires" are both wrong
 * in a way that misleads someone about their own money.
 *
 * Nothing here decides entitlement. The backend does that from verified Stripe state; these
 * functions only describe what it already answered.
 */

// Fired after the server confirms a tier change, so the layout badge can refresh without a
// reload. The detail carries the new tier when it is already known.
export const TIER_CHANGED_EVENT = "decisionlens:tier-changed";

export function notifyTierChanged(tier) {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    window.dispatchEvent(new CustomEvent(TIER_CHANGED_EVENT, { detail: { tier } }));
  } catch (e) {
    // An environment without CustomEvent must not turn a tier refresh into a crash.
  }
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/**
 * Parse a stored period end into a Date, or null.
 *
 * Accepts what this data actually takes: an ISO-8601 string (what the backend writes) and
 * epoch seconds as a number or numeric string (what Stripe sends). Anything else is null, so
 * the UI never invents a date from an unreadable value.
 */
export function parseBillingDate(value) {
  if (value === null || value === undefined || value === "" || value === 0 || value === "0") {
    return null;
  }
  if (typeof value === "number" || /^\d+(\.\d+)?$/.test(String(value).trim())) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return null;
    // Stripe uses seconds; anything large enough to be milliseconds is treated as such.
    const ms = seconds > 1e12 ? seconds : seconds * 1000;
    const date = new Date(ms);
    return Number.isNaN(date.getTime()) ? null : date;
  }
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** "Mar 3, 2027" in UTC, or null. UTC so two machines never disagree about the day. */
export function formatBillingDate(value) {
  const date = parseBillingDate(value);
  if (!date) return null;
  return `${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()}, ${date.getUTCFullYear()}`;
}

const STATUS_LABELS = {
  active: "Active",
  trialing: "Trial",
  past_due: "Payment failed",
  canceled: "Canceled",
  unpaid: "Unpaid",
  incomplete: "Incomplete",
  incomplete_expired: "Expired",
  paused: "Paused",
  expired: "Expired",
};

/** A human label for a Stripe status, or the status itself when it is unfamiliar. */
export function billingStatusLabel(status) {
  const key = String(status || "").trim().toLowerCase();
  if (!key) return "Unknown";
  return STATUS_LABELS[key] || key.replace(/_/g, " ");
}

/**
 * Which of the states a paying customer can actually be in.
 *
 * The five that must never be confused:
 *   active           - renews at the period end
 *   scheduled_cancel - Stripe still says "active"; access ends at the period end
 *   canceled         - the subscription ended, but paid access remains until the period end
 *   expired          - the paid period is over; the account is back on Starter
 *   past_due         - a payment failed; access continues through the grace window
 *
 * `tier` is the *effective entitlement* the server just returned, never the user record, so a
 * terminal cancellation with paid time left is "canceled" and a lapsed one is "expired". The
 * status alone cannot tell those apart: both are "canceled" in Stripe.
 */
export function billingStateKey(billing, tier) {
  const b = billing || {};
  const mode = String(b.mode || "").trim().toLowerCase();
  const status = String(b.status || "").trim().toLowerCase();
  const tierId = String(tier || "").trim().toLowerCase();

  if (!mode || mode === "none") return "free";
  if (mode === "legacy_one_time") return "legacy";
  if (mode !== "subscription") return "unknown";
  if (status === "past_due" || b.payment_failed) return "past_due";
  if (status === "expired") return "expired";
  if (status === "canceled") return tierId && tierId !== "starter" ? "canceled" : "expired";
  if (status === "trialing") return "trialing";
  if (tierId === "starter") return "expired";
  if (b.cancel_at_period_end) return "scheduled_cancel";
  return "active";
}

const STATE_LABELS = {
  free: "Free",
  active: "Active",
  trialing: "Trial",
  scheduled_cancel: "Canceling",
  canceled: "Canceled",
  expired: "Expired",
  past_due: "Payment failed",
  legacy: "One-time pass",
  unknown: "Unknown",
};

/** A short chip label for the state, never a raw server status. */
export function billingStateLabel(key) {
  return STATE_LABELS[String(key || "").trim().toLowerCase()] || "Unknown";
}

/**
 * Describe the account's billing state in one line plus a supporting sentence.
 *
 * `billing` is the object returned by GET /api/billing/me. The meanings a date can have are
 * deliberately distinct: a subscription renews, a scheduled cancellation ends, a failed
 * payment has a deadline, a one-time purchase simply expires, and an already-ended paid
 * period is in the past. Getting these confused is how a customer ends up believing they
 * were charged again, or that they have time they do not have.
 *
 * tone: "neutral" | "active" | "warning" | "danger"
 */
export function describeBilling(billing, tierName = "Starter") {
  const b = billing || {};
  const name = tierName || "Starter";
  const end = formatBillingDate(b.current_period_end);
  const grace = formatBillingDate(b.grace_until);
  const state = billingStateKey(b, name);

  if (state === "free") {
    return {
      tone: "neutral",
      headline: "Free plan",
      detail: "No payment method on file. Upgrade any time.",
      date: null,
    };
  }

  if (state === "unknown") {
    return {
      tone: "neutral",
      headline: billingStatusLabel(b.status),
      detail: "Billing details are not available for this account.",
      date: null,
    };
  }

  if (state === "legacy") {
    const ended = String(b.status || "").trim().toLowerCase() === "expired";
    if (ended || !end) {
      return {
        tone: "warning",
        headline: end ? `One-time access ended ${end}` : "One-time access has ended",
        detail: "This was a one-time purchase, so it never renews. Subscribe for monthly access.",
        date: end,
      };
    }
    return {
      tone: "active",
      headline: `${name} · access ends ${end}`,
      detail:
        "This was a one-time purchase. It does not renew and will not charge you again.",
      date: end,
    };
  }

  if (state === "past_due") {
    return {
      tone: "danger",
      headline: `${name} — last payment failed`,
      detail: grace
        ? `You keep ${name} access until ${grace}. Update your payment method to avoid losing it.`
        : `You keep ${name} access for a short grace period. Update your payment method to avoid losing it.`,
      date: grace,
    };
  }

  if (state === "expired") {
    return {
      tone: "warning",
      headline: end ? `Paid access ended ${end}` : "Paid access has ended",
      detail:
        "The paid period is over and the account is on the free plan. Subscribe again any time to restore paid features.",
      date: end,
    };
  }

  if (state === "scheduled_cancel") {
    return {
      tone: "warning",
      headline: end ? `${name} cancels on ${end}` : `${name} cancels at the end of the period`,
      detail:
        "You keep every paid feature until then and will not be charged again. You can resume from Manage Billing.",
      date: end,
    };
  }

  if (state === "canceled") {
    return {
      tone: "warning",
      headline: end ? `${name} access ends ${end}` : `${name} access is ending`,
      detail:
        "The subscription is canceled and will not renew. You keep paid access until the date above, then move to the free plan.",
      date: end,
    };
  }

  if (state === "trialing") {
    return {
      tone: "active",
      headline: end ? `${name} trial · first charge ${end}` : `${name} trial`,
      detail: "Billed monthly after the trial unless you cancel first.",
      date: end,
    };
  }

  if (!end) {
    return {
      tone: "danger",
      headline: `${name} — renewal date unavailable`,
      detail:
        "Stripe has not reported a verified period end, so access cannot be extended automatically. Open Manage Billing to check the subscription.",
      date: null,
    };
  }

  return {
    tone: "active",
    headline: `${name} · renews ${end}`,
    detail: "Billed monthly. Cancel any time from Manage Billing.",
    date: end,
  };
}

/**
 * Only Stripe-hosted, HTTPS URLs are allowed as a redirect target.
 *
 * The URL comes from our own backend, so this is defence in depth rather than the control:
 * it stops a javascript:/data: URL, a protocol-relative target, or a lookalike host from
 * being navigated to if the response is ever tampered with or misconfigured.
 */
export function isSafeBillingUrl(url) {
  if (!url || typeof url !== "string") return false;
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    return false;
  }
  if (parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return host === "stripe.com" || host.endsWith(".stripe.com");
}

/**
 * Why subscription checkout cannot be offered on this deployment, or null.
 *
 * The backend reports configuration presence, never a Price ID or a key. This maps its
 * stable codes onto copy that says what is actually wrong instead of showing a dead button.
 */
const CONFIG_MESSAGES = {
  stripe_not_configured:
    "Payments are not configured on this deployment, so no plan can be purchased yet.",
  stripe_key_mode_unrecognised:
    "The Stripe key on this deployment is not recognised, so billing is disabled.",
  billing_live_disabled:
    "Live billing is switched off on this deployment. No charge can be made.",
  billing_price_not_configured:
    "Subscriptions are not available on this deployment: no recurring Stripe price is configured.",
};

export function billingConfigMessage(code) {
  if (!code) return null;
  return CONFIG_MESSAGES[code] || "Billing is not available on this deployment.";
}

export function isCheckoutAvailable(me, tier) {
  const available = me && me.billing && me.billing.checkout_available;
  if (!available || typeof available !== "object") return true;
  return available[tier] !== false;
}

export function canManageBilling(me) {
  return Boolean(me && me.billing && me.billing.portal_available);
}

/** A 409 from checkout means "use the portal", not "something broke". */
export function isPlanChangeConflict(err) {
  const detail = err && err.response && err.response.data && err.response.data.detail;
  return Boolean(
    detail &&
      typeof detail === "object" &&
      ["subscription_exists", "plan_change_requires_portal", "downgrade_requires_portal"].includes(
        detail.code
      )
  );
}
