/**
 * Billing copy and redirect safety.
 *
 * The point of these tests is the meaning of a date. A one-time pass that says "renews" and
 * a subscription that says "expires" are both plausible-looking lies about money, so the
 * four cases (renews, cancels, grace deadline, one-time expiry) are pinned separately.
 */
import {
  billingConfigMessage,
  billingStateKey,
  billingStateLabel,
  billingStatusLabel,
  canManageBilling,
  describeBilling,
  formatBillingDate,
  isCheckoutAvailable,
  isPlanChangeConflict,
  isSafeBillingUrl,
  parseBillingDate,
  TIER_CHANGED_EVENT,
  notifyTierChanged,
} from "@/lib/billing";

const ISO_END = "2027-03-03T12:00:00+00:00";

describe("formatBillingDate", () => {
  it("formats an ISO timestamp in UTC", () => {
    expect(formatBillingDate(ISO_END)).toBe("Mar 3, 2027");
  });

  it("formats epoch seconds, which is what Stripe sends", () => {
    const epoch = Math.floor(Date.parse(ISO_END) / 1000);
    expect(formatBillingDate(epoch)).toBe("Mar 3, 2027");
    expect(formatBillingDate(String(epoch))).toBe("Mar 3, 2027");
  });

  it("returns null rather than inventing a date", () => {
    expect(formatBillingDate(null)).toBeNull();
    expect(formatBillingDate("")).toBeNull();
    expect(formatBillingDate(0)).toBeNull();
    expect(formatBillingDate("not-a-date")).toBeNull();
    expect(parseBillingDate(undefined)).toBeNull();
  });
});

describe("describeBilling", () => {
  it("describes a free account without pretending there is a plan", () => {
    const r = describeBilling({ mode: "none" }, "Starter");
    expect(r.tone).toBe("neutral");
    expect(r.headline).toBe("Free plan");
    expect(r.date).toBeNull();
  });

  it("says a live subscription renews", () => {
    const r = describeBilling(
      { mode: "subscription", status: "active", current_period_end: ISO_END },
      "Pro"
    );
    expect(r.tone).toBe("active");
    expect(r.headline).toBe("Pro · renews Mar 3, 2027");
    expect(r.detail).toMatch(/Billed monthly/);
  });

  it("says a scheduled cancellation keeps access until a date", () => {
    const r = describeBilling(
      {
        mode: "subscription",
        status: "active",
        cancel_at_period_end: true,
        current_period_end: ISO_END,
      },
      "Pro"
    );
    expect(r.tone).toBe("warning");
    expect(r.headline).toBe("Pro cancels on Mar 3, 2027");
    expect(r.detail).toMatch(/will not be charged again/);
  });

  it("puts the grace deadline on a failed payment, not the renewal date", () => {
    const r = describeBilling(
      {
        mode: "subscription",
        status: "past_due",
        payment_failed: true,
        current_period_end: "2027-02-01T00:00:00+00:00",
        grace_until: ISO_END,
      },
      "Pro"
    );
    expect(r.tone).toBe("danger");
    expect(r.headline).toBe("Pro — last payment failed");
    expect(r.detail).toContain("Mar 3, 2027");
    expect(r.date).toBe("Mar 3, 2027");
  });

  it("does not claim a renewal date when the server has none", () => {
    const r = describeBilling(
      { mode: "subscription", status: "active", current_period_end: null },
      "Team"
    );
    expect(r.tone).toBe("danger");
    expect(r.headline).toBe("Team — renewal date unavailable");
    expect(r.detail).toMatch(/verified period end/);
  });

  it("never says a one-time pass renews", () => {
    const r = describeBilling(
      { mode: "legacy_one_time", status: "active", current_period_end: ISO_END },
      "Pro"
    );
    expect(r.tone).toBe("active");
    expect(r.headline).toBe("Pro · access ends Mar 3, 2027");
    expect(r.headline).not.toMatch(/renews/);
    expect(r.detail).toMatch(/does not renew/);
  });

  it("keeps paid access visible for a canceled subscription the server still grants", () => {
    const r = describeBilling(
      { mode: "subscription", status: "canceled", current_period_end: ISO_END },
      "Pro"
    );
    expect(r.tone).toBe("warning");
    expect(r.headline).toBe("Pro access ends Mar 3, 2027");
    expect(r.detail).toMatch(/You keep paid access until/);
  });

  it("never says an expired paid period renews", () => {
    const r = describeBilling(
      { mode: "subscription", status: "canceled", current_period_end: ISO_END },
      "Starter"
    );
    expect(r.tone).toBe("warning");
    expect(r.headline).toBe("Paid access ended Mar 3, 2027");
    expect(r.headline).not.toMatch(/renews/);
    expect(r.detail).toMatch(/free plan/);
  });
});

describe("billingStateKey", () => {
  const subscription = (extra = {}) => ({
    mode: "subscription",
    status: "active",
    current_period_end: ISO_END,
    ...extra,
  });

  it("distinguishes the five paying states the UI must never conflate", () => {
    expect(billingStateKey(subscription(), "pro")).toBe("active");
    expect(billingStateKey(subscription({ cancel_at_period_end: true }), "pro")).toBe(
      "scheduled_cancel"
    );
    expect(
      billingStateKey(subscription({ status: "canceled", cancel_at_period_end: true }), "pro")
    ).toBe("canceled");
    expect(billingStateKey(subscription({ status: "canceled" }), "starter")).toBe("expired");
    expect(billingStateKey(subscription({ status: "past_due", payment_failed: true }), "pro")).toBe(
      "past_due"
    );
  });

  it("treats a subscription with no effective entitlement as expired, not active", () => {
    expect(billingStateKey(subscription(), "starter")).toBe("expired");
    expect(billingStateKey(subscription({ status: "expired" }), "starter")).toBe("expired");
  });

  it("keeps free, legacy and unknown modes out of the subscription states", () => {
    expect(billingStateKey({ mode: "none" }, "starter")).toBe("free");
    expect(billingStateKey({}, "starter")).toBe("free");
    expect(billingStateKey({ mode: "legacy_one_time", status: "active" }, "pro")).toBe("legacy");
    expect(billingStateKey({ mode: "something_new" }, "pro")).toBe("unknown");
  });

  it("does not read a raw Stripe status the gate would reject", () => {
    expect(billingStateKey(subscription({ status: "unpaid" }), "starter")).toBe("expired");
    expect(billingStateKey(subscription({ status: "incomplete" }), "starter")).toBe("expired");
  });
});

describe("billingStateLabel", () => {
  it("names each state without leaking a raw Stripe status", () => {
    expect(billingStateLabel("free")).toBe("Free");
    expect(billingStateLabel("active")).toBe("Active");
    expect(billingStateLabel("scheduled_cancel")).toBe("Canceling");
    expect(billingStateLabel("canceled")).toBe("Canceled");
    expect(billingStateLabel("expired")).toBe("Expired");
    expect(billingStateLabel("past_due")).toBe("Payment failed");
    expect(billingStateLabel("legacy")).toBe("One-time pass");
  });

  it("falls back rather than showing an empty chip", () => {
    expect(billingStateLabel(undefined)).toBe("Unknown");
    expect(billingStateLabel("not_a_state")).toBe("Unknown");
  });
});

describe("billingStatusLabel", () => {
  it("maps Stripe statuses to readable labels", () => {
    expect(billingStatusLabel("past_due")).toBe("Payment failed");
    expect(billingStatusLabel("incomplete_expired")).toBe("Expired");
    expect(billingStatusLabel("")).toBe("Unknown");
  });

  it("falls back to the raw status instead of guessing", () => {
    expect(billingStatusLabel("some_new_status")).toBe("some new status");
  });
});

describe("isSafeBillingUrl", () => {
  it("accepts Stripe-hosted HTTPS urls", () => {
    expect(isSafeBillingUrl("https://checkout.stripe.com/c/pay/cs_test_1")).toBe(true);
    expect(isSafeBillingUrl("https://billing.stripe.com/p/session/1")).toBe(true);
    expect(isSafeBillingUrl("https://stripe.com/")).toBe(true);
  });

  it("rejects anything that is not Stripe over HTTPS", () => {
    expect(isSafeBillingUrl("http://checkout.stripe.com/c/pay/cs_test_1")).toBe(false);
    expect(isSafeBillingUrl("https://checkout.stripe.com.evil.example/")).toBe(false);
    expect(isSafeBillingUrl("https://evil.example/checkout.stripe.com")).toBe(false);
    expect(isSafeBillingUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeBillingUrl("//checkout.stripe.com/c/pay")).toBe(false);
    expect(isSafeBillingUrl("")).toBe(false);
    expect(isSafeBillingUrl(null)).toBe(false);
  });
});

describe("configuration messaging", () => {
  it("explains each stable backend code", () => {
    expect(billingConfigMessage("billing_price_not_configured")).toMatch(/price/);
    expect(billingConfigMessage("billing_live_disabled")).toMatch(/Live billing/);
    expect(billingConfigMessage("stripe_not_configured")).toMatch(/not configured/);
    expect(billingConfigMessage(null)).toBeNull();
  });

  it("falls back for an unknown code rather than showing nothing", () => {
    expect(billingConfigMessage("something_new")).toMatch(/not available/);
  });
});

describe("availability helpers", () => {
  const me = {
    tier: "starter",
    billing: {
      portal_available: false,
      checkout_available: { pro: true, team: false },
      configuration_error: null,
    },
  };

  it("reads per-tier checkout availability from the server", () => {
    expect(isCheckoutAvailable(me, "pro")).toBe(true);
    expect(isCheckoutAvailable(me, "team")).toBe(false);
  });

  it("assumes availability when the server did not report it", () => {
    expect(isCheckoutAvailable({}, "pro")).toBe(true);
    expect(isCheckoutAvailable(null, "pro")).toBe(true);
  });

  it("only offers Manage Billing when a portal is available", () => {
    expect(canManageBilling(me)).toBe(false);
    expect(
      canManageBilling({ billing: { portal_available: true } })
    ).toBe(true);
  });

  it("recognises the portal-required conflicts", () => {
    const conflict = (code) => ({
      response: { data: { detail: { code, message: "use the portal" } } },
    });
    expect(isPlanChangeConflict(conflict("subscription_exists"))).toBe(true);
    expect(isPlanChangeConflict(conflict("plan_change_requires_portal"))).toBe(true);
    expect(isPlanChangeConflict(conflict("downgrade_requires_portal"))).toBe(true);
    expect(isPlanChangeConflict(conflict("checkout_rate_limited"))).toBe(false);
    expect(isPlanChangeConflict(new Error("network"))).toBe(false);
  });
});

describe("notifyTierChanged", () => {
  it("dispatches the layout's refresh event", () => {
    const seen = [];
    const listener = (e) => seen.push(e.detail);
    window.addEventListener(TIER_CHANGED_EVENT, listener);
    notifyTierChanged("pro");
    window.removeEventListener(TIER_CHANGED_EVENT, listener);
    expect(seen).toEqual([{ tier: "pro" }]);
  });
});
