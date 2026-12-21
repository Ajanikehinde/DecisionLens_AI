/**
 * Protected deep links must survive a hard refresh.
 *
 * The regression these tests pin down: a reload of `/decisions/:id` (and every other protected
 * page) ended up on `/`. Nothing in the auth layer can produce that path -- `ProtectedRoute`
 * redirects to `/login`, never `/` -- so the only way a protected URL can become the dashboard
 * is a URL rewrite. The app had exactly one: the wildcard route's `<Navigate to="/" replace />`.
 * Whenever a deep link failed to match on the first paint, the address bar was rewritten to `/`
 * and the original path was erased from history, which is why the symptom looked like a plain
 * "back to the Dashboard" with nothing left to inspect.
 *
 * Two things are asserted here, both at the level of the real `App` route table:
 *   * every protected deep link matches, so no rewrite is reached; and
 *   * when something genuinely does not match, the URL is preserved and a not-found page is
 *     shown instead of a silent redirect.
 *
 * `DecisionDetail` and the two auth pages are the real components: the point is that the page
 * itself does not navigate away either. The rest are stubs, so a failure here is a routing
 * failure and not a rendering detail of a dashboard chart.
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
  newRequestId: () => "test-request-id",
}));

jest.mock("@/lib/chatSessions", () => ({
  clearAllViews: jest.fn(),
  pruneViewsForOtherUsers: jest.fn(),
}));

jest.mock("@/lib/refreshCoordinator", () => ({
  markSignedIn: jest.fn(),
  markSignedOut: jest.fn(),
  subscribeAuthEvents: jest.fn(() => jest.fn()),
}));

// react-markdown ships ESM that the react-scripts Jest resolver cannot parse; the renderer is
// not what these tests are about.
jest.mock("@/components/Markdown", () => ({
  __esModule: true,
  default: ({ children }) => require("react").createElement("div", null, children),
}));

// The layout is chrome. Stubbing it to an Outlet keeps the nested route structure intact
// without mounting the nav, the logo and the plan badge in every assertion.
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
jest.mock("@/pages/Pricing", () => ({
  __esModule: true,
  default: () => require("react").createElement("div", { "data-testid": "pricing-page" }),
}));

const api = require("@/lib/api").default;
const coordinator = require("@/lib/refreshCoordinator");

// The decision from the bug report.
const ID = "e29481fc-e14f-4fbf-b427-f31e21f38797";
const USER = { id: "u1", email: "user@example.com", name: "Test User", role: "user" };
const DECISION = {
  id: ID,
  title: "Series B pricing change",
  description: "Raise the mid-tier by 20%.",
  category: "business_strategy",
  risk: "medium",
  status: "active",
  confidence: 60,
  stakeholders: [],
  deadline: null,
  created_at: "2026-01-01T00:00:00Z",
  ai_analysis: null,
};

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

async function flush(times = 40) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  });
}

/** Install an API behaviour: `session` seeds /auth/me, the rest answers the detail page. */
function mockApi({ session = USER } = {}) {
  api.get.mockImplementation((url) => {
    if (url === "/auth/me") {
      // `null` means "no session": the endpoint answers 401, as axios reports it.
      if (session === null) return Promise.reject({ response: { status: 401 } });
      if (session instanceof Error) return Promise.reject(session);
      return Promise.resolve({ data: session });
    }
    if (url === `/decisions/${ID}`) return Promise.resolve({ data: DECISION });
    // An id that does not exist: the page must show its own error, not navigate. Sub-resources
    // (`/decisions/:id/comments`, …) must fall through, or the real page would fail to load.
    const oneSegment = url.match(/^\/decisions\/([^/?#]+)$/);
    if (oneSegment && oneSegment[1] !== ID) {
      return Promise.reject({
        response: { status: 404, data: { detail: "Decision not found" } },
      });
    }
    return Promise.resolve({ data: [] });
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
const sessionReads = () => api.get.mock.calls.filter(([url]) => url === "/auth/me").length;

describe("a hard refresh never rewrites a protected URL", () => {
  test("the decision detail page keeps /decisions/:id and restores the decision", async () => {
    mockApi();

    const { container } = await renderApp(`/decisions/${ID}`);

    // The URL is the contract: it must not become "/" (the reported bug) or "/login".
    expect(path()).toBe(`/decisions/${ID}`);
    expect(byTestId(container, "decision-detail-page")).not.toBeNull();
    expect(byTestId(container, "decision-title").textContent).toContain("Series B pricing change");
    expect(byTestId(container, "dashboard-page")).toBeNull();
    expect(byTestId(container, "login-page")).toBeNull();
    // Exactly one session read: the refresh path cannot have navigated and remounted.
    expect(sessionReads()).toBe(1);
  });

  test.each([
    ["/decisions", "decisions-page"],
    ["/analytics", "analytics-page"],
    ["/chat", "chat-page"],
    ["/settings", "settings-page"],
    ["/sources", "sources-page"],
    ["/pricing", "pricing-page"],
  ])("reloading %s keeps that route", async (route, testId) => {
    mockApi();

    const { container } = await renderApp(route);

    expect(path()).toBe(route);
    expect(byTestId(container, testId)).not.toBeNull();
    expect(byTestId(container, "dashboard-page")).toBeNull();
    expect(sessionReads()).toBe(1);
  });

  test("the dashboard itself is still reachable at /", async () => {
    mockApi();

    const { container } = await renderApp("/");

    expect(path()).toBe("/");
    expect(byTestId(container, "dashboard-page")).not.toBeNull();
  });
});

describe("cross-tab signals on a protected deep link", () => {
  test("a sign-in in another tab does not navigate this tab off its deep link", async () => {
    mockApi();

    const { container } = await renderApp(`/decisions/${ID}`);
    expect(path()).toBe(`/decisions/${ID}`);

    await emitAuthEvent({ type: "signed-in", at: Date.now() });

    // This is the regression that matters most: the tab is already where the user put it,
    // and a signal from elsewhere must not move it (in particular not to "/").
    expect(path()).toBe(`/decisions/${ID}`);
    expect(byTestId(container, "decision-detail-page")).not.toBeNull();
    expect(byTestId(container, "dashboard-page")).toBeNull();
    // Two reads only: the mount, and the one the signal asks for. Not a poll or a loop.
    expect(sessionReads()).toBe(2);
  });

  test("a sign-out in another tab sends the deep link to /login", async () => {
    mockApi();

    const { container } = await renderApp(`/decisions/${ID}`);
    expect(byTestId(container, "decision-detail-page")).not.toBeNull();

    await emitAuthEvent({ type: "signed-out", at: Date.now() });

    expect(path()).toBe("/login");
    expect(byTestId(container, "login-page")).not.toBeNull();
    expect(byTestId(container, "decision-detail-page")).toBeNull();
  });
});

describe("the auth boundary around a deep link", () => {
  test("an unauthenticated deep link is replaced by /login", async () => {
    mockApi({ session: null });

    const { container } = await renderApp(`/decisions/${ID}`);

    expect(path()).toBe("/login");
    expect(byTestId(container, "login-page")).not.toBeNull();
    expect(byTestId(container, "decision-detail-page")).toBeNull();
  });

  test("signing in from a deep link returns to that deep link, not the dashboard", async () => {
    // The mount read is a 401; only the cross-tab signal can authenticate this tab. If the
    // intended destination were dropped, the user would land on the dashboard instead.
    let called = 0;
    api.get.mockImplementation((url) => {
      if (url === "/auth/me") {
        called += 1;
        if (called === 1) return Promise.reject({ response: { status: 401 } });
        return Promise.resolve({ data: USER });
      }
      if (url === `/decisions/${ID}`) return Promise.resolve({ data: DECISION });
      return Promise.resolve({ data: [] });
    });

    const { container } = await renderApp(`/decisions/${ID}`);
    expect(path()).toBe("/login");
    expect(byTestId(container, "login-page")).not.toBeNull();

    await emitAuthEvent({ type: "signed-in", at: Date.now() });

    expect(path()).toBe(`/decisions/${ID}`);
    expect(byTestId(container, "decision-detail-page")).not.toBeNull();
    expect(byTestId(container, "dashboard-page")).toBeNull();
  });

  test("signing in through the form returns to the interrupted deep link", async () => {
    // The whole round trip, with the real Login form: /decisions/:id -> /login (carrying the
    // interrupted path) -> submit -> the same decision. Before the fix this always ended at
    // "/", which is why a refresh could look like "the app took me to the Dashboard".
    let authed = false;
    api.get.mockImplementation((url) => {
      if (url === "/auth/me") {
        return authed
          ? Promise.resolve({ data: USER })
          : Promise.reject({ response: { status: 401 } });
      }
      if (url === `/decisions/${ID}`) return Promise.resolve({ data: DECISION });
      return Promise.resolve({ data: [] });
    });
    api.post.mockImplementation((url) => {
      if (url === "/auth/login") {
        authed = true;
        return Promise.resolve({ data: USER });
      }
      return Promise.resolve({ data: {} });
    });

    const { container } = await renderApp(`/decisions/${ID}`);
    expect(path()).toBe("/login");

    // Type into the controlled inputs the way a browser does: set the native value, then fire
    // the event React listens for. The frontend suite has no @testing-library by design.
    function type(input, value) {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      ).set;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await act(async () => {
      type(byTestId(container, "login-email"), "user@example.com");
      type(byTestId(container, "login-password"), "correct-horse");
    });
    await act(async () => {
      byTestId(container, "login-form").dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    await flush();

    expect(api.post.mock.calls[0][0]).toBe("/auth/login");
    expect(path()).toBe(`/decisions/${ID}`);
    expect(byTestId(container, "decision-detail-page")).not.toBeNull();
    expect(byTestId(container, "dashboard-page")).toBeNull();
  });

  test("signing in without an interrupted page still lands on the dashboard", async () => {
    // The fallback half of the contract: someone who simply opened /login is not redirected
    // anywhere odd.
    let authed = false;
    api.get.mockImplementation((url) => {
      if (url === "/auth/me") {
        return authed
          ? Promise.resolve({ data: USER })
          : Promise.reject({ response: { status: 401 } });
      }
      return Promise.resolve({ data: [] });
    });
    api.post.mockImplementation((url) => {
      if (url === "/auth/login") {
        authed = true;
        return Promise.resolve({ data: USER });
      }
      return Promise.resolve({ data: {} });
    });

    const { container } = await renderApp("/login");
    expect(byTestId(container, "login-page")).not.toBeNull();

    function type(input, value) {
      const setter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value"
      ).set;
      setter.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await act(async () => {
      type(byTestId(container, "login-email"), "user@example.com");
      type(byTestId(container, "login-password"), "correct-horse");
    });
    await act(async () => {
      byTestId(container, "login-form").dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true })
      );
    });
    await flush();

    expect(path()).toBe("/");
    expect(byTestId(container, "dashboard-page")).not.toBeNull();
  });

  test("a deep link shows the loading shell until the session settles", async () => {
    // An unresolved session check is not a signed-out session. The URL must survive the whole
    // window, because a premature redirect is how a refresh loses its path.
    let resolveSession;
    api.get.mockImplementation((url) => {
      if (url === "/auth/me") {
        return new Promise((resolve) => {
          resolveSession = resolve;
        });
      }
      if (url === `/decisions/${ID}`) return Promise.resolve({ data: DECISION });
      return Promise.resolve({ data: [] });
    });

    const { container } = await renderApp(`/decisions/${ID}`);

    expect(byTestId(container, "auth-loading")).not.toBeNull();
    expect(path()).toBe(`/decisions/${ID}`);

    await act(async () => {
      resolveSession({ data: USER });
    });
    await flush();

    expect(byTestId(container, "auth-loading")).toBeNull();
    expect(byTestId(container, "decision-detail-page")).not.toBeNull();
    expect(path()).toBe(`/decisions/${ID}`);
  });

  test("a stale mount-time 401 cannot undo a sign-in that already landed", async () => {
    // The mount read is slow; the cross-tab read is fast. The slow answer is older news and
    // must be discarded, or the deep link would bounce to /login after being restored.
    let rejectMount;
    let called = 0;
    api.get.mockImplementation((url) => {
      if (url === "/auth/me") {
        called += 1;
        if (called === 1) {
          return new Promise((_resolve, reject) => {
            rejectMount = reject;
          });
        }
        return Promise.resolve({ data: USER });
      }
      if (url === `/decisions/${ID}`) return Promise.resolve({ data: DECISION });
      return Promise.resolve({ data: [] });
    });

    const { container } = await renderApp(`/decisions/${ID}`);
    expect(path()).toBe(`/decisions/${ID}`);

    await emitAuthEvent({ type: "signed-in", at: Date.now() });
    expect(byTestId(container, "decision-detail-page")).not.toBeNull();

    await act(async () => {
      rejectMount({ response: { status: 401 } });
    });
    await flush();

    expect(path()).toBe(`/decisions/${ID}`);
    expect(byTestId(container, "decision-detail-page")).not.toBeNull();
    expect(byTestId(container, "login-page")).toBeNull();
  });
});

describe("unmatched URLs are reported, not rewritten", () => {
  test("an unknown path keeps its URL and renders the 404 page", async () => {
    mockApi();

    const { container } = await renderApp("/no/such/page");

    // The old wildcard rewrote this to "/" -- the same behaviour the bug report describes.
    expect(path()).toBe("/no/such/page");
    expect(byTestId(container, "not-found-page")).not.toBeNull();
    expect(byTestId(container, "not-found-path").textContent).toBe("/no/such/page");
    expect(byTestId(container, "dashboard-page")).toBeNull();
  });

  test("an invalid decision id shows the page's own error and keeps the URL", async () => {
    mockApi();

    const { container } = await renderApp("/decisions/not-a-real-id");

    expect(path()).toBe("/decisions/not-a-real-id");
    expect(byTestId(container, "decision-detail-error")).not.toBeNull();
    expect(byTestId(container, "decision-detail-retry")).not.toBeNull();
    expect(byTestId(container, "dashboard-page")).toBeNull();
  });

  test("an unknown path behind the auth boundary still asks for a login first", async () => {
    mockApi({ session: null });

    const { container } = await renderApp("/no/such/page");

    expect(path()).toBe("/login");
    expect(byTestId(container, "login-page")).not.toBeNull();
  });
});
