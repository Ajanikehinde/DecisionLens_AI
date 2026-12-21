/**
 * Routing behaviour around the authenticated/unauthenticated boundary.
 *
 * The bug these tests pin down: the session is an HttpOnly cookie shared by every tab, so a
 * tab can become authenticated without submitting the login form -- after a refresh, or
 * because another tab signed in. `/login` used to render the sign-in form regardless, so the
 * app looked logged out while `/api/auth/me` answered 200.
 *
 * They render the real `App` (so the route table itself is under test) with the pages
 * replaced by stubs. That keeps the assertions about routing, not about dashboard content.
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import App from "@/App";

jest.mock("@/lib/api", () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
  formatApiError: (detail) =>
    typeof detail === "string" ? detail : detail?.message || "Something went wrong.",
  limitInfo: () => null,
  isLimitError: () => false,
  SESSION_EXPIRED_EVENT: "decisionlens:session-expired",
}));

jest.mock("@/lib/chatRecovery", () => ({
  clearAllPending: jest.fn(),
  prunePendingForOtherUsers: jest.fn(),
}));

jest.mock("@/lib/chatSessions", () => ({
  clearAllViews: jest.fn(),
  pruneViewsForOtherUsers: jest.fn(),
}));

// Cross-tab delivery is tested for real in lib/refreshCoordinator.test.js. Here the handler is
// captured so a signal can be delivered deterministically, without a BroadcastChannel.
jest.mock("@/lib/refreshCoordinator", () => ({
  markSignedIn: jest.fn(),
  markSignedOut: jest.fn(),
  subscribeAuthEvents: jest.fn(() => jest.fn()),
}));

jest.mock("@/components/Layout", () => ({
  __esModule: true,
  default: () => require("react").createElement(require("react-router-dom").Outlet),
}));

jest.mock("@/pages/Dashboard", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "dashboard-page" }),
}));
jest.mock("@/pages/Decisions", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "decisions-page" }),
}));
jest.mock("@/pages/NewDecision", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "new-decision-page" }),
}));
jest.mock("@/pages/AIChat", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "chat-page" }),
}));
jest.mock("@/pages/Analytics", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "analytics-page" }),
}));
jest.mock("@/pages/Sources", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "sources-page" }),
}));
jest.mock("@/pages/Settings", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "settings-page" }),
}));
jest.mock("@/pages/About", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "about-page" }),
}));
jest.mock("@/pages/DecisionDetail", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "decision-detail-page" }),
}));
jest.mock("@/pages/Pricing", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "pricing-page" }),
}));

const api = require("@/lib/api").default;
const coordinator = require("@/lib/refreshCoordinator");
const { clearAllPending } = require("@/lib/chatRecovery");

const USER = { id: "u1", email: "user@example.com", name: "Test User", role: "user" };

let mounted = [];

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  jest.clearAllMocks();
  api.get.mockReset();
});

afterEach(() => {
  mounted.forEach((entry) => entry.unmount());
  mounted = [];
  window.history.replaceState({}, "", "/");
});

async function flush(times = 12) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  });
}

async function renderApp(path) {
  window.history.replaceState({}, "", path);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(React.createElement(App));
  });
  let alive = true;
  const entry = {
    container,
    unmount: () => {
      if (!alive) return;
      alive = false;
      act(() => root.unmount());
      container.remove();
    },
  };
  mounted.push(entry);
  await flush();
  return entry;
}

// Deliver a cross-tab auth signal to the most recently mounted provider.
async function emitAuthEvent(event) {
  const calls = coordinator.subscribeAuthEvents.mock.calls;
  const handler = calls.length ? calls[calls.length - 1][0] : null;
  expect(typeof handler).toBe("function");
  await act(async () => {
    handler(event);
  });
  await flush();
}

const byTestId = (container, id) => container.querySelector(`[data-testid="${id}"]`);
const path = () => window.location.pathname;
const sessionReads = () =>
  api.get.mock.calls.filter(([url]) => url === "/auth/me").length;

describe("public routes", () => {
  test("an unauthenticated visitor sees the login page", async () => {
    api.get.mockRejectedValue({ response: { status: 401 } });

    const { container } = await renderApp("/login");

    expect(byTestId(container, "login-page")).not.toBeNull();
    expect(byTestId(container, "dashboard-page")).toBeNull();
    expect(path()).toBe("/login");
  });

  test("an authenticated visitor to /login is sent to the dashboard", async () => {
    api.get.mockResolvedValue({ data: USER });

    const { container } = await renderApp("/login");

    expect(byTestId(container, "dashboard-page")).not.toBeNull();
    expect(byTestId(container, "login-page")).toBeNull();
    expect(path()).toBe("/");
  });

  test("an authenticated visitor to /register is also sent to the dashboard", async () => {
    // Same hole as /login: the shared cookie authenticates the tab, so a sign-up form is
    // just as wrong for a signed-in user.
    api.get.mockResolvedValue({ data: USER });

    const { container } = await renderApp("/register");

    expect(byTestId(container, "dashboard-page")).not.toBeNull();
    expect(byTestId(container, "register-page")).toBeNull();
    expect(path()).toBe("/");
  });
});

describe("cross-tab auth signals", () => {
  test("a sign-out in another tab moves this tab from the dashboard to the login page", async () => {
    api.get.mockResolvedValue({ data: USER });
    const { container } = await renderApp("/");
    expect(byTestId(container, "dashboard-page")).not.toBeNull();

    await emitAuthEvent({ type: "signed-out", at: Date.now() });

    expect(byTestId(container, "login-page")).not.toBeNull();
    expect(byTestId(container, "dashboard-page")).toBeNull();
    expect(path()).toBe("/login");
    // The signed-out tab must not keep the previous account's queued message.
    expect(clearAllPending).toHaveBeenCalled();
  });

  test("a sign-in in another tab moves this tab from the login page to the dashboard", async () => {
    // Mounted signed out, so the mount-time read is a 401. The cross-tab signal is the only
    // thing that can make /auth/me succeed afterwards.
    api.get
      .mockRejectedValueOnce({ response: { status: 401 } })
      .mockResolvedValue({ data: USER });

    const { container } = await renderApp("/login");
    expect(byTestId(container, "login-page")).not.toBeNull();

    await emitAuthEvent({ type: "signed-in", at: Date.now() });

    expect(byTestId(container, "dashboard-page")).not.toBeNull();
    expect(byTestId(container, "login-page")).toBeNull();
    expect(path()).toBe("/");
    // Exactly two session reads: the mount, and the one triggered by the signal. Polling, or
    // a navigation loop, would show up here as a larger number.
    expect(sessionReads()).toBe(2);
  });

  test("an unrelated cross-tab signal changes nothing", async () => {
    api.get.mockRejectedValue({ response: { status: 401 } });
    const { container } = await renderApp("/login");

    await emitAuthEvent({ type: "refreshed", at: Date.now() });

    expect(byTestId(container, "login-page")).not.toBeNull();
    expect(path()).toBe("/login");
    expect(sessionReads()).toBe(1);
  });
});

describe("session restore on refresh", () => {
  test("reloading /login with valid cookies lands on the dashboard", async () => {
    // A reload is a fresh provider: the only reason this tab knows it is authenticated is
    // that the cookie jar still has a valid session.
    api.get.mockResolvedValue({ data: USER });

    const first = await renderApp("/login");
    expect(byTestId(first.container, "dashboard-page")).not.toBeNull();
    first.unmount();

    const second = await renderApp("/login");
    expect(byTestId(second.container, "dashboard-page")).not.toBeNull();
    expect(path()).toBe("/");
    // One read per mount. A second read would mean the redirect caused a remount loop.
    expect(sessionReads()).toBe(2);
  });

  test("the loading state never flashes the login form before redirecting", async () => {
    // Hold the session read open: while the answer is unknown the app must show the loading
    // shell, not the form. Showing the form and then redirecting is the flicker this test
    // exists to prevent.
    let settle;
    api.get.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        })
    );

    const { container } = await renderApp("/login");
    expect(byTestId(container, "auth-loading")).not.toBeNull();
    expect(byTestId(container, "login-page")).toBeNull();

    await act(async () => {
      settle({ data: USER });
    });
    await flush();

    expect(byTestId(container, "auth-loading")).toBeNull();
    expect(byTestId(container, "dashboard-page")).not.toBeNull();
    expect(path()).toBe("/");
  });
});

describe("invalid credentials", () => {
  test("an expired session does not redirect", async () => {
    api.get.mockRejectedValue({ response: { status: 401 } });

    const { container } = await renderApp("/login");

    expect(byTestId(container, "login-page")).not.toBeNull();
    expect(byTestId(container, "auth-loading")).toBeNull();
    expect(path()).toBe("/login");
    expect(sessionReads()).toBe(1);
  });

  test("a network failure while checking the session does not redirect", async () => {
    // An outage is not proof of a valid session, so the login form must stay usable.
    api.get.mockRejectedValue(new Error("Network Error"));

    const { container } = await renderApp("/login");

    expect(byTestId(container, "login-page")).not.toBeNull();
    expect(path()).toBe("/login");
  });
});

describe("protected routes", () => {
  test("an authenticated deep link renders the requested page", async () => {
    api.get.mockResolvedValue({ data: USER });

    const { container } = await renderApp("/decisions");

    expect(byTestId(container, "decisions-page")).not.toBeNull();
    expect(byTestId(container, "login-page")).toBeNull();
    expect(path()).toBe("/decisions");
  });

  test("an unauthenticated deep link is replaced with the login page", async () => {
    api.get.mockRejectedValue({ response: { status: 401 } });

    const { container } = await renderApp("/decisions");

    expect(byTestId(container, "login-page")).not.toBeNull();
    expect(byTestId(container, "decisions-page")).toBeNull();
    expect(path()).toBe("/login");
  });
});
