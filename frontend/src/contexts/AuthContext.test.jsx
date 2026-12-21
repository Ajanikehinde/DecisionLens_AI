/**
 * AuthProvider must react to an unrecoverable session by returning to the signed-out
 * state, and must not discard the user's queued chat work while doing so.
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { SESSION_EXPIRED_EVENT } from "@/lib/api";
import { clearAllPending } from "@/lib/chatRecovery";

jest.mock("@/lib/api", () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() },
  formatApiError: (detail) =>
    typeof detail === "string" ? detail : detail?.message || "Something went wrong.",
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

// The coordinator is mocked so a test can deliver a cross-tab signal directly, without
// depending on BroadcastChannel or a storage event actually firing in jsdom.
jest.mock("@/lib/refreshCoordinator", () => ({
  markSignedIn: jest.fn(),
  markSignedOut: jest.fn(),
  subscribeAuthEvents: jest.fn(() => jest.fn()),
}));

const api = require("@/lib/api").default;
const coordinator = require("@/lib/refreshCoordinator");

beforeAll(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
});

function Probe() {
  const { user, ready } = useAuth();
  if (!ready) return React.createElement("span", { "data-testid": "state" }, "loading");
  if (user === false) {
    return React.createElement("span", { "data-testid": "state" }, "signed-out");
  }
  return React.createElement("span", { "data-testid": "state" }, user?.email || "unknown");
}

async function flush(times = 8) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  });
}

async function renderProvider() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      React.createElement(AuthProvider, null, React.createElement(Probe, null))
    );
  });
  await flush();
  return {
    text: () => container.textContent,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

describe("AuthProvider session expiry", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    api.get.mockResolvedValue({ data: { id: "u1", email: "user@example.com" } });
  });

  it("signs the user in from the stored cookie session", async () => {
    const view = await renderProvider();
    try {
      expect(view.text()).toBe("user@example.com");
    } finally {
      view.unmount();
    }
  });

  it("returns to the signed-out state when the session cannot be recovered", async () => {
    const view = await renderProvider();
    try {
      expect(view.text()).toBe("user@example.com");
      await act(async () => {
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
      });
      expect(view.text()).toBe("signed-out");
    } finally {
      view.unmount();
    }
  });

  it("does not throw away queued chat work when the session expires", async () => {
    // A refresh failure is not a deliberate sign-out. The pending submission belongs to
    // the account, and signing back in must still be able to reconcile it.
    const view = await renderProvider();
    try {
      await act(async () => {
        window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
      });
      expect(clearAllPending).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it("reacts to a sign-out announced by another tab", async () => {
    // The cookie jar is shared across tabs, so a sign-out in one tab ends the session for
    // all of them. This tab must drop its cached user and its queued chat work rather than
    // keep showing a signed-in UI whose requests would all 401.
    const view = await renderProvider();
    try {
      expect(view.text()).toBe("user@example.com");
      const handler = coordinator.subscribeAuthEvents.mock.calls[0][0];
      await act(async () => {
        handler({ type: "signed-out", at: Date.now() });
      });
      expect(view.text()).toBe("signed-out");
      expect(clearAllPending).toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it("does not re-read the session on a sign-out, but does on a sign-in", async () => {
    const view = await renderProvider();
    try {
      const handler = coordinator.subscribeAuthEvents.mock.calls[0][0];
      await act(async () => {
        handler({ type: "signed-out", at: Date.now() });
      });
      const callsAfterSignOut = api.get.mock.calls.length;
      expect(view.text()).toBe("signed-out");

      await act(async () => {
        handler({ type: "signed-in", at: Date.now() });
      });
      await flush();
      // A sign-in elsewhere means the shared cookie is now valid again, so the only way to
      // learn the new identity is /auth/me -- never a token handed between tabs.
      expect(api.get.mock.calls.length).toBeGreaterThan(callsAfterSignOut);
      expect(view.text()).toBe("user@example.com");
    } finally {
      view.unmount();
    }
  });

  it("ignores unrelated window events", async () => {
    const view = await renderProvider();
    try {
      await act(async () => {
        window.dispatchEvent(new Event("decisionlens:something-else"));
      });
      expect(view.text()).toBe("user@example.com");
    } finally {
      view.unmount();
    }
  });

  it("starts signed out when there is no session", async () => {
    api.get.mockRejectedValue({ response: { status: 401 } });
    const view = await renderProvider();
    try {
      expect(view.text()).toBe("signed-out");
    } finally {
      view.unmount();
    }
  });
});
