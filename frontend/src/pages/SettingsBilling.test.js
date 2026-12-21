/**
 * Settings → Billing.
 *
 * The panel exists so a paying customer can see, without opening Stripe, what plan they are
 * on, what the date on their account actually means, and whether their last payment failed.
 * These tests pin the four date meanings and the portal hand-off.
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import api from "@/lib/api";
import Settings from "@/pages/Settings";

jest.mock("@/lib/api", () => {
  const api = { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() };
  return {
    __esModule: true,
    default: api,
    formatApiError: (detail) =>
      typeof detail === "string" ? detail : detail?.message || "Something went wrong.",
    limitInfo: () => null,
    isLimitError: () => false,
  };
});

jest.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1", name: "Ada Lovelace", email: "ada@example.com", role: "user" },
    updateProfile: jest.fn(),
    changePassword: jest.fn(),
  }),
}));

const PRO_META = { id: "pro", name: "Pro", price: 29, recurring: true };

function meResponse(billing = {}, extra = {}) {
  return {
    tier: "pro",
    status: "active",
    current_period_end: "2027-03-03T12:00:00+00:00",
    tier_meta: PRO_META,
    billing: {
      mode: "subscription",
      status: "active",
      current_period_end: "2027-03-03T12:00:00+00:00",
      cancel_at_period_end: false,
      grace_until: null,
      payment_failed: false,
      has_customer: true,
      portal_available: true,
      checkout_available: { pro: true, team: true },
      configuration_error: null,
      ...billing,
    },
    ...extra,
  };
}

let mounted = [];

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  api.get.mockReset();
  api.post.mockReset();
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

function render(route = "/settings") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[route]}>
        <Settings />
      </MemoryRouter>
    );
  });
  mounted.push({ root, container });
  return container;
}

const byId = (container, id) => container.querySelector(`[data-testid="${id}"]`);

// Exposes the address bar and real history movement, so the tab can be asserted through
// the URL rather than through the component's internals.
function Harness() {
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <Settings />
      <div data-testid="location">{location.pathname + location.search}</div>
      <button data-testid="history-back" onClick={() => navigate(-1)}>
        back
      </button>
      <button data-testid="history-forward" onClick={() => navigate(1)}>
        forward
      </button>
    </>
  );
}

function renderWithUrl(route = "/settings") {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[route]}>
        <Harness />
      </MemoryRouter>
    );
  });
  mounted.push({ root, container });
  return container;
}

const url = (container) => byId(container, "location").textContent;
const panelShown = (container) =>
  ["profile", "notifications", "billing", "security"].filter(
    (key) => byId(container, `settings-${key}`) !== null
  );

async function click(el) {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    for (let i = 0; i < 14; i += 1) await Promise.resolve();
  });
}

async function openBilling(container) {
  await click(byId(container, "settings-tab-billing"));
  await flush();
}

describe("Settings — Billing panel", () => {
  it("loads on demand rather than on every Settings visit", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = render();
    await flush();
    expect(api.get).not.toHaveBeenCalled();
    await openBilling(container);
    expect(api.get).toHaveBeenCalledWith("/billing/me");
    expect(byId(container, "settings-billing")).toBeTruthy();
  });

  it("shows the plan, its price, and that it renews", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-plan").textContent).toContain("Pro");
    expect(byId(container, "billing-plan").textContent).toContain("$29 / month");
    expect(byId(container, "billing-status").textContent).toBe("Active");
    expect(byId(container, "billing-period-label").textContent).toBe("Renews");
    expect(byId(container, "billing-period-date").textContent).toBe("Mar 3, 2027");
  });

  it("uses 'Access ends' for a scheduled cancellation", async () => {
    api.get.mockResolvedValue({
      data: meResponse({ cancel_at_period_end: true }),
    });
    const container = render();
    await openBilling(container);
    expect(byId(container, "billing-period-label").textContent).toBe("Access ends");
    expect(byId(container, "billing-detail").textContent).toMatch(/will not be charged again/);
  });

  it("never says 'Renews' on a one-time pass", async () => {
    api.get.mockResolvedValue({
      data: meResponse(
        {
          mode: "legacy_one_time",
          has_customer: false,
          portal_available: false,
          current_period_end: "2027-03-03T12:00:00+00:00",
        },
        { tier_meta: PRO_META }
      ),
    });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-period-label").textContent).toBe("Access ends");
    expect(byId(container, "billing-detail").textContent).toMatch(/one-time purchase/);
    expect(byId(container, "billing-no-customer").textContent).toMatch(/one-time pass/);
    expect(byId(container, "billing-manage")).toBeNull();
  });

  it("surfaces a failed payment with its grace deadline", async () => {
    api.get.mockResolvedValue({
      data: meResponse({
        status: "past_due",
        payment_failed: true,
        grace_until: "2027-03-10T12:00:00+00:00",
      }),
    });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-status").textContent).toBe("Payment failed");
    expect(byId(container, "billing-period-label").textContent).toBe("Grace period ends");
    expect(byId(container, "billing-payment-failed").textContent).toContain("Mar 10, 2027");
  });

  it("explains a free account without inventing a billing profile", async () => {
    api.get.mockResolvedValue({
      data: meResponse(
        {
          mode: "none",
          status: "active",
          current_period_end: null,
          has_customer: false,
          portal_available: false,
        },
        { tier: "starter", tier_meta: { id: "starter", name: "Starter", price: 0 } }
      ),
    });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-status").textContent).toBe("Free");
    expect(byId(container, "billing-no-customer").textContent).toMatch(/No Stripe billing profile/);
    expect(byId(container, "billing-period-date")).toBeNull();
  });

  it("reports a deployment configuration error", async () => {
    api.get.mockResolvedValue({
      data: meResponse({
        configuration_error: "billing_live_disabled",
        portal_available: false,
      }),
    });
    const container = render();
    await openBilling(container);
    expect(byId(container, "billing-config-error").textContent).toMatch(/Live billing/);
  });

  it("shows a retryable error when billing cannot be read", async () => {
    api.get.mockRejectedValue({ response: { data: { detail: "billing down" } } });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-error").textContent).toMatch(/billing down/);
    expect(byId(container, "billing-retry")).toBeTruthy();
  });
});

describe("Settings — Manage Billing", () => {
  it("posts to the portal endpoint and blocks a non-Stripe redirect", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    api.post.mockResolvedValue({ data: { url: "http://insecure.example/portal" } });
    const container = render();
    await openBilling(container);

    await click(byId(container, "billing-manage"));
    expect(api.post).toHaveBeenCalledWith("/billing/portal", {});
    expect(byId(container, "billing-error").textContent).toMatch(/unexpected billing address/);
  });

  it("reports a portal failure without leaking upstream text", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    api.post.mockRejectedValue({
      response: {
        status: 502,
        data: { detail: { code: "portal_failed", message: "Could not open the billing portal." } },
      },
    });
    const container = render();
    await openBilling(container);

    await click(byId(container, "billing-manage"));
    expect(byId(container, "billing-error").textContent).toMatch(
      /Could not open the billing portal/
    );
  });

  it("opens the Billing tab when Stripe returns to /settings?billing=portal", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = render("/settings?billing=portal");
    await flush();

    expect(byId(container, "settings-billing")).toBeTruthy();
    expect(byId(container, "billing-notice").textContent).toMatch(/Returned from Manage Billing/);
    expect(api.get).toHaveBeenCalledWith("/billing/me");
  });
});

/**
 * The tab is part of the URL, because a refresh remounts Settings. These tests pin that
 * contract: clicking writes the URL, a cold load reads it, a bad value cannot blank the
 * page, and Back/Forward move between tabs.
 */
describe("Settings — tab lives in the URL", () => {
  it("defaults to Profile and leaves the address bar clean when no tab is given", async () => {
    const container = renderWithUrl("/settings");
    await flush();

    expect(panelShown(container)).toEqual(["profile"]);
    expect(url(container)).toBe("/settings");
  });

  it("writes the selected tab into the URL", async () => {
    const container = renderWithUrl("/settings");
    await flush();

    await click(byId(container, "settings-tab-notifications"));
    expect(url(container)).toBe("/settings?tab=notifications");
    expect(panelShown(container)).toEqual(["notifications"]);

    await click(byId(container, "settings-tab-security"));
    expect(url(container)).toBe("/settings?tab=security");
    expect(panelShown(container)).toEqual(["security"]);
  });

  it("does not add a history entry when the active tab is clicked again", async () => {
    const container = renderWithUrl("/settings");
    await flush();

    await click(byId(container, "settings-tab-notifications"));
    await click(byId(container, "settings-tab-notifications"));
    await click(byId(container, "history-back"));
    await flush();

    // One push, so Back lands on the original entry rather than a duplicate tab entry.
    expect(url(container)).toBe("/settings");
    expect(panelShown(container)).toEqual(["profile"]);
  });

  it("opens Billing directly from /settings?tab=billing and fetches its data", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = renderWithUrl("/settings?tab=billing");
    await flush();

    expect(panelShown(container)).toEqual(["billing"]);
    expect(api.get).toHaveBeenCalledWith("/billing/me");
    expect(byId(container, "billing-plan").textContent).toContain("Pro");
  });

  it("falls back to Profile for an unknown tab value", async () => {
    const container = renderWithUrl("/settings?tab=api-keys");
    await flush();

    expect(panelShown(container)).toEqual(["profile"]);
    expect(byId(container, "settings-billing")).toBeNull();
  });

  it("falls back to Profile for an empty tab value", async () => {
    const container = renderWithUrl("/settings?tab=");
    await flush();

    expect(panelShown(container)).toEqual(["profile"]);
  });

  it("resolves a repeated tab parameter to the first value", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = renderWithUrl("/settings?tab=billing&tab=notifications");
    await flush();

    expect(panelShown(container)).toEqual(["billing"]);
  });

  it("keeps the tab selected across a refresh (remount on the same URL)", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const first = renderWithUrl("/settings");
    await flush();
    await click(byId(first, "settings-tab-billing"));
    await flush();
    const reloadedUrl = url(first);

    // A refresh tears the component down and rebuilds it from the address bar alone.
    const previous = mounted.shift();
    act(() => previous.root.unmount());
    previous.container.remove();
    const second = renderWithUrl(reloadedUrl);
    await flush();

    expect(panelShown(second)).toEqual(["billing"]);
    expect(byId(second, "settings-billing")).toBeTruthy();
  });

  it("restores the tab with Back and Forward", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = renderWithUrl("/settings");
    await flush();

    await click(byId(container, "settings-tab-notifications"));
    await click(byId(container, "settings-tab-billing"));
    await flush();
    expect(url(container)).toBe("/settings?tab=billing");
    expect(panelShown(container)).toEqual(["billing"]);

    await click(byId(container, "history-back"));
    await flush();
    expect(url(container)).toBe("/settings?tab=notifications");
    expect(panelShown(container)).toEqual(["notifications"]);

    await click(byId(container, "history-back"));
    await flush();
    expect(url(container)).toBe("/settings");
    expect(panelShown(container)).toEqual(["profile"]);

    await click(byId(container, "history-forward"));
    await flush();
    expect(url(container)).toBe("/settings?tab=notifications");
    expect(panelShown(container)).toEqual(["notifications"]);
  });

  it("puts nothing but the tab id in the URL", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = renderWithUrl("/settings");
    await flush();
    await click(byId(container, "settings-tab-billing"));
    await flush();

    const search = new URLSearchParams(url(container).split("?")[1]);
    expect([...search.keys()]).toEqual(["tab"]);
    expect(search.get("tab")).toBe("billing");
  });

  it("keeps the portal return working alongside an explicit tab", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = renderWithUrl("/settings?tab=profile&billing=portal");
    await flush();

    expect(panelShown(container)).toEqual(["billing"]);
    expect(byId(container, "billing-notice").textContent).toMatch(/Returned from Manage Billing/);
    expect(url(container)).toBe("/settings?tab=billing");
    expect(api.get).toHaveBeenCalledWith("/billing/me");
  });
});

/**
 * Five states a paying customer can be in, and the date each one means. The tier shown is
 * always the server's effective entitlement, so "Canceled" never appears as if access had
 * already ended while the account is still Pro.
 */
describe("Settings — subscription states", () => {
  const STARTER_META = { id: "starter", name: "Starter", price: 0 };

  it("shows a renewing subscription as Active", async () => {
    api.get.mockResolvedValue({ data: meResponse() });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-status").textContent).toBe("Active");
    expect(byId(container, "billing-period-label").textContent).toBe("Renews");
  });

  it("shows a scheduled cancellation without downgrading the plan", async () => {
    api.get.mockResolvedValue({
      data: meResponse({ cancel_at_period_end: true }),
    });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-plan").textContent).toContain("Pro");
    expect(byId(container, "billing-status").textContent).toBe("Canceling");
    expect(byId(container, "billing-period-label").textContent).toBe("Access ends");
    expect(byId(container, "billing-summary").textContent).toMatch(/Pro cancels on Mar 3, 2027/);
  });

  it("shows a canceled subscription with paid time left as still Pro", async () => {
    api.get.mockResolvedValue({
      data: meResponse({ status: "canceled", cancel_at_period_end: true }),
    });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-plan").textContent).toContain("Pro");
    expect(byId(container, "billing-status").textContent).toBe("Canceled");
    expect(byId(container, "billing-period-label").textContent).toBe("Access ends");
    expect(byId(container, "billing-detail").textContent).toMatch(/You keep paid access until/);
  });

  it("shows an ended paid period as Expired on Starter, with an Ended date", async () => {
    api.get.mockResolvedValue({
      data: meResponse(
        {
          status: "canceled",
          cancel_at_period_end: true,
          current_period_end: "2026-12-01T12:00:00+00:00",
        },
        { tier: "starter", tier_meta: STARTER_META }
      ),
    });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-plan").textContent).toContain("Starter");
    expect(byId(container, "billing-status").textContent).toBe("Expired");
    expect(byId(container, "billing-period-label").textContent).toBe("Ended");
    expect(byId(container, "billing-summary").textContent).toMatch(/Paid access ended Dec 1, 2026/);
    expect(byId(container, "billing-summary").textContent).not.toMatch(/renews/i);
  });

  it("shows a past-due subscription inside its grace window as Payment failed", async () => {
    api.get.mockResolvedValue({
      data: meResponse({
        status: "past_due",
        payment_failed: true,
        grace_until: "2027-03-10T12:00:00+00:00",
      }),
    });
    const container = render();
    await openBilling(container);

    expect(byId(container, "billing-status").textContent).toBe("Payment failed");
    expect(byId(container, "billing-period-label").textContent).toBe("Grace period ends");
  });
});
