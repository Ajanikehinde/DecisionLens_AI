/**
 * The top-bar tier badge.
 *
 * It names the *effective entitlement* the server returned, never the raw Stripe status: a
 * canceled subscription with paid time left is still Pro, because saying "Canceled" there
 * would imply access had already stopped. A scheduled or completed cancellation is called out
 * beside the tier, and the badge is re-read from /billing/me rather than from the user record.
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import api from "@/lib/api";
import Layout from "@/components/Layout";

jest.mock("@/lib/api", () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
}));

jest.mock("@/contexts/AuthContext", () => ({
  useAuth: () => ({
    user: { id: "u1", name: "Ada Lovelace", role: "user" },
    logout: jest.fn(),
  }),
}));

jest.mock("@/components/Logo", () => ({
  __esModule: true,
  default: () => <span data-testid="logo" />,
}));

const PRO_META = { id: "pro", name: "Pro", price: 29, recurring: true };
const STARTER_META = { id: "starter", name: "Starter", price: 0 };
const PERIOD_END = "2027-01-16T09:30:00+00:00";

let mounted = [];

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  api.get.mockReset();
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

function render() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<Layout />}>
            <Route index element={<div data-testid="page" />} />
          </Route>
        </Routes>
      </MemoryRouter>
    );
  });
  mounted.push({ root, container });
  return container;
}

function meResponse(billing, extra = {}) {
  return {
    tier: "pro",
    tier_meta: PRO_META,
    billing: {
      mode: "subscription",
      status: "active",
      current_period_end: PERIOD_END,
      cancel_at_period_end: false,
      payment_failed: false,
      grace_until: null,
      ...billing,
    },
    ...extra,
  };
}

const byId = (container, id) => container.querySelector(`[data-testid="${id}"]`);

async function renderWith(data) {
  api.get.mockResolvedValue({ data });
  const container = render();
  await flush();
  return container;
}

describe("Layout — tier badge", () => {
  it("reads the tier from the billing endpoint, not the user record", async () => {
    const container = await renderWith(meResponse());
    expect(api.get).toHaveBeenCalledWith("/billing/me");
    expect(byId(container, "topbar-tier-badge").textContent).toContain("Pro");
    expect(byId(container, "topbar-tier-ending")).toBeNull();
  });

  it("keeps Pro on a canceled subscription while paid time remains", async () => {
    const container = await renderWith(
      meResponse({ status: "canceled", cancel_at_period_end: true })
    );

    const badge = byId(container, "topbar-tier-badge");
    expect(badge.textContent).toContain("Pro");
    expect(byId(container, "topbar-tier-ending")).toBeTruthy();
    expect(badge.getAttribute("title")).toMatch(/Canceled — paid access continues until Jan 16, 2027/);
  });

  it("marks a scheduled cancellation without removing the tier", async () => {
    const container = await renderWith(meResponse({ cancel_at_period_end: true }));

    const badge = byId(container, "topbar-tier-badge");
    expect(badge.textContent).toContain("Pro");
    expect(byId(container, "topbar-tier-ending")).toBeTruthy();
    expect(badge.getAttribute("title")).toMatch(/cancels on Jan 16, 2027/);
  });

  it("shows Free once the paid period has actually ended", async () => {
    const container = await renderWith(
      meResponse(
        { status: "canceled", cancel_at_period_end: true, current_period_end: PERIOD_END },
        { tier: "starter", tier_meta: STARTER_META }
      )
    );

    const badge = byId(container, "topbar-tier-badge");
    expect(badge.textContent).toMatch(/Free/);
    expect(badge.textContent).not.toContain("Pro");
    expect(byId(container, "topbar-tier-ending")).toBeNull();
  });

  it("surfaces a failed payment without claiming the plan is ready to renew", async () => {
    const container = await renderWith(
      meResponse({ status: "past_due", payment_failed: true })
    );

    const badge = byId(container, "topbar-tier-badge");
    expect(badge.textContent).toContain("Pro");
    expect(byId(container, "topbar-tier-payment-failed")).toBeTruthy();
    expect(byId(container, "topbar-tier-ending")).toBeNull();
    expect(badge.getAttribute("title")).toMatch(/last payment failed/);
  });
});
