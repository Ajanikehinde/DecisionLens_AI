/**
 * Pricing page billing behaviour.
 *
 * What is under test is what the page promises: monthly terms, the meaning of the dates, no
 * sandbox instructions in a normal build, honest handling of "billing is not configured", and
 * the fact that a plan change is routed to Stripe instead of a second Checkout attempt.
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import api from "@/lib/api";
import Pricing from "@/pages/Pricing";

jest.mock("@/lib/api", () => {
  const api = { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() };
  return {
    __esModule: true,
    default: api,
    formatApiError: (detail) =>
      typeof detail === "string" ? detail : detail?.message || "Something went wrong.",
    limitInfo: () => null,
    isLimitError: () => false,
    SESSION_EXPIRED_EVENT: "decisionlens:session-expired",
  };
});

const TIERS = [
  {
    id: "starter",
    name: "Starter",
    price: 0,
    billed: "Free forever",
    recurring: false,
    tagline: "Solo",
    limits: {},
    features: ["10 decisions / month"],
  },
  {
    id: "pro",
    name: "Pro",
    price: 29,
    billed: "Billed monthly · cancel any time",
    recurring: true,
    tagline: "Founders",
    limits: {},
    features: ["200 decisions / month"],
  },
  {
    id: "team",
    name: "Team",
    price: 99,
    billed: "Billed monthly · cancel any time",
    recurring: true,
    tagline: "Teams",
    limits: {},
    features: ["Unlimited decisions"],
  },
];

function meResponse(billing = {}, extra = {}) {
  return {
    tier: "starter",
    status: "active",
    current_period_end: null,
    billing_mode: "none",
    tier_meta: TIERS[0],
    billing: {
      mode: "none",
      status: "active",
      current_period_end: null,
      cancel_at_period_end: false,
      grace_until: null,
      payment_failed: false,
      has_customer: false,
      portal_available: false,
      checkout_available: { pro: true, team: true },
      configuration_error: null,
      ...billing,
    },
    ...extra,
  };
}

function proBilling(overrides = {}) {
  return {
    mode: "subscription",
    status: "active",
    current_period_end: "2027-03-03T12:00:00+00:00",
    cancel_at_period_end: false,
    has_customer: true,
    portal_available: true,
    payment_failed: false,
    ...overrides,
  };
}

let mounted = [];
let getImpl = null;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  api.get.mockReset();
  api.post.mockReset();
  getImpl = (url) => {
    if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
    if (url === "/billing/me") return Promise.resolve({ data: meResponse() });
    return Promise.resolve({ data: {} });
  };
  api.get.mockImplementation((url) => getImpl(url));
});

afterEach(() => {
  mounted.forEach((entry) => {
    act(() => entry.root.unmount());
    entry.container.remove();
  });
  mounted = [];
});

async function flush(times = 14) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  });
}

function render(route = "/pricing") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[route]}>
        <Pricing />
      </MemoryRouter>
    );
  });
  mounted.push({ root, container });
  return container;
}

const byId = (container, id) => container.querySelector(`[data-testid="${id}"]`);

async function click(el) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    for (let i = 0; i < 14; i += 1) await Promise.resolve();
  });
}

describe("Pricing — terms and copy", () => {
  it("describes monthly subscriptions and hides sandbox card text", async () => {
    const container = render();
    await flush();
    expect(container.textContent).toMatch(/Monthly subscriptions, billed through Stripe/);
    expect(container.textContent).toMatch(/cancel any time/i);
    expect(container.textContent).not.toMatch(/4242/);
  });

  it("does not advertise seats or Team-exclusive analytics", async () => {
    const container = render();
    await flush();
    expect(container.textContent).not.toMatch(/seats/i);
    expect(container.textContent).not.toMatch(/Advanced Analytics/);
  });
});

describe("Pricing — current plan", () => {
  it("says a live subscription renews, not expires", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse(proBilling(), { tier: "pro", tier_meta: TIERS[1] }),
        });
      return Promise.resolve({ data: {} });
    };
    const container = render();
    await flush();
    const banner = byId(container, "current-tier-banner");
    expect(banner.textContent).toContain("Pro · renews Mar 3, 2027");
    expect(banner.textContent).not.toMatch(/expires/i);
  });

  it("says a one-time pass ends, and never that it renews", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse(
            {
              mode: "legacy_one_time",
              has_customer: false,
              portal_available: false,
              current_period_end: "2027-03-03T12:00:00+00:00",
            },
            { tier: "pro", tier_meta: TIERS[1] }
          ),
        });
      return Promise.resolve({ data: {} });
    };
    const container = render();
    await flush();
    const banner = byId(container, "current-tier-banner");
    expect(banner.textContent).toContain("access ends Mar 3, 2027");
    expect(banner.textContent).not.toMatch(/renews/);
  });

  it("marks a scheduled cancellation as warning copy, not a renewal", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse(proBilling({ cancel_at_period_end: true }), {
            tier: "pro",
            tier_meta: TIERS[1],
          }),
        });
      return Promise.resolve({ data: {} });
    };
    const container = render();
    await flush();
    const banner = byId(container, "current-tier-banner");
    expect(banner.getAttribute("data-state")).toBe("warning");
    expect(banner.textContent).toContain("Pro cancels on Mar 3, 2027");
    expect(banner.textContent).not.toMatch(/renews/);
  });

  it("offers a fresh subscription once the paid period has expired", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse(
            proBilling({
              status: "canceled",
              cancel_at_period_end: true,
              current_period_end: "2026-12-01T12:00:00+00:00",
            }),
            { tier: "starter", tier_meta: TIERS[0] }
          ),
        });
      return Promise.resolve({ data: {} });
    };
    api.post.mockResolvedValue({ data: { url: "http://insecure.example/checkout" } });

    const container = render();
    await flush();

    // No paid banner while the account is effectively Starter; Starter is the current plan.
    expect(byId(container, "current-tier-banner")).toBeNull();
    expect(byId(container, "tier-current-starter")).toBeTruthy();
    const pro = byId(container, "tier-btn-pro");
    expect(pro.textContent).toMatch(/Subscribe to Pro/);
    expect(pro.textContent).not.toMatch(/Change plan/);

    await click(pro);
    expect(api.post).toHaveBeenCalledWith("/billing/checkout", { tier: "pro" });
  });
});

describe("Pricing — failures and plan changes", () => {
  it("shows a payment-failed banner that leads to the portal", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse(
            proBilling({
              status: "past_due",
              payment_failed: true,
              grace_until: "2027-03-10T12:00:00+00:00",
            }),
            { tier: "pro", tier_meta: TIERS[1] }
          ),
        });
      return Promise.resolve({ data: {} });
    };
    // An insecure URL so the redirect is blocked by the URL guard: jsdom cannot navigate,
    // and the point of the test is that the button reaches the portal endpoint at all.
    api.post.mockResolvedValue({ data: { url: "http://insecure.example/portal" } });

    const container = render();
    await flush();
    expect(byId(container, "payment-failed-banner").textContent).toMatch(
      /last payment failed/i
    );

    await click(byId(container, "payment-failed-manage"));
    expect(api.post).toHaveBeenCalledWith("/billing/portal", {});
    expect(container.textContent).toMatch(/unexpected billing address/);
  });

  it("shows the paid-through grace deadline, not the unpaid period end plus grace", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse(
            proBilling({
              status: "past_due",
              payment_failed: true,
              // Stripe's next period end is the unpaid one (Mar 17); the API must report the
              // grace deadline derived from the last paid period (Feb 17 + 7 days = Feb 24).
              current_period_end: "2027-03-17T09:25:43+00:00",
              paid_through: "2027-02-17T09:25:43+00:00",
              grace_until: "2027-02-24T09:25:43+00:00",
            }),
            { tier: "pro", tier_meta: TIERS[1] }
          ),
        });
      return Promise.resolve({ data: {} });
    };
    const container = render();
    await flush();

    const banner = byId(container, "current-tier-banner");
    expect(byId(container, "current-tier-summary").textContent).toBe(
      "Pro — last payment failed"
    );
    expect(banner.textContent).not.toContain("Mar 24, 2027");
    // The detail sentence and the failed-payment banner both describe the grace deadline
    // from the last paid period (Feb 17 + 7 days = Feb 24), never the unpaid Mar 17 period.
    const failed = byId(container, "payment-failed-banner").textContent;
    expect(failed).toContain("You keep Pro access until Feb 24, 2027");
    expect(failed).not.toContain("Mar 24, 2027");
  });

  it("explains a deployment configuration error and disables purchase", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse({
            configuration_error: "billing_price_not_configured",
            checkout_available: { pro: false, team: false },
          }),
        });
      return Promise.resolve({ data: {} });
    };
    const container = render();
    await flush();

    expect(byId(container, "billing-config-banner").textContent).toMatch(/price/);
    const pro = byId(container, "tier-btn-pro");
    expect(pro.disabled).toBe(true);
    expect(pro.textContent).toMatch(/Unavailable/);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("routes a duplicate subscription to the portal instead of a second checkout", async () => {
    api.post.mockRejectedValue({
      response: {
        status: 409,
        data: {
          detail: {
            code: "plan_change_requires_portal",
            message: "Change plans from Manage Billing so Stripe can prorate the difference.",
          },
        },
      },
    });
    const container = render();
    await flush();

    await click(byId(container, "tier-btn-pro"));
    expect(api.post).toHaveBeenCalledWith("/billing/checkout", { tier: "pro" });
    expect(byId(container, "plan-change-banner").textContent).toMatch(
      /Change plans from Manage Billing/
    );
  });

  it("sends only the tier to checkout, never an origin or an amount", async () => {
    api.post.mockResolvedValue({ data: { url: "http://insecure.example/checkout" } });
    const container = render();
    await flush();

    await click(byId(container, "tier-btn-team"));
    expect(api.post).toHaveBeenCalledWith("/billing/checkout", { tier: "team" });
    expect(container.textContent).toMatch(/unexpected checkout address/);
  });

  it("offers plan changes instead of a new subscription to a subscriber", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse(proBilling(), { tier: "pro", tier_meta: TIERS[1] }),
        });
      return Promise.resolve({ data: {} });
    };
    const container = render();
    await flush();

    const team = byId(container, "tier-btn-team");
    expect(team.textContent).toMatch(/Change plan/);
    expect(team.textContent).not.toMatch(/Subscribe/);
    expect(byId(container, "tier-current-pro")).toBeTruthy();
  });

  it("shows a plain load error instead of a blank page", async () => {
    getImpl = () => Promise.reject({ response: { data: { detail: "upstream down" } } });
    const container = render();
    await flush();
    expect(byId(container, "pricing-error").textContent).toMatch(/upstream down/);
  });
});

describe("Pricing — payment return", () => {
  it("only announces a tier once the server says the entitlement landed", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me")
        return Promise.resolve({
          data: meResponse(proBilling(), { tier: "pro", tier_meta: TIERS[1] }),
        });
      if (url === "/billing/status/cs_paid") {
        return Promise.resolve({
          data: {
            payment_status: "paid",
            status: "complete",
            tier: "pro",
            entitlement_tier: "pro",
            activation_pending: false,
          },
        });
      }
      return Promise.resolve({ data: {} });
    };

    const container = render("/pricing?session_id=cs_paid");
    await flush();

    const banner = byId(container, "checkout-success-banner");
    expect(banner.textContent).toContain("Payment confirmed — Pro is active.");
  });

  it("does not claim activation while the webhook is still pending", async () => {
    getImpl = (url) => {
      if (url === "/billing/tiers") return Promise.resolve({ data: TIERS });
      if (url === "/billing/me") return Promise.resolve({ data: meResponse() });
      if (url === "/billing/status/cs_pending") {
        return Promise.resolve({
          data: {
            payment_status: "paid",
            status: "complete",
            tier: "pro",
            entitlement_tier: "starter",
            activation_pending: true,
          },
        });
      }
      return Promise.resolve({ data: {} });
    };

    const container = render("/pricing?session_id=cs_pending");
    await flush();

    expect(byId(container, "checkout-success-banner")).toBeNull();
    expect(byId(container, "checkout-polling-banner").textContent).toMatch(
      /Activating your subscription/
    );
  });
});
