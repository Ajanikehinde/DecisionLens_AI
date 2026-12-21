/**
 * Tests for the session-recovery interceptor in src/lib/api.js.
 *
 * These exercise the real axios instance with a stubbed adapter, so the interceptor chain
 * runs exactly as it does in the browser. The properties under test are the ones that are
 * easy to get wrong and expensive in production: one refresh for many concurrent 401s,
 * exactly one retry per request, and never a loop.
 */
import api, { SESSION_EXPIRED_EVENT, shouldAttemptRefresh } from "@/lib/api";
import { resetRefreshCoordinator } from "@/lib/refreshCoordinator";

const originalAdapter = api.defaults.adapter;

function ok(config, data = { ok: true }) {
  return { data, status: 200, statusText: "OK", headers: {}, config };
}

function unauthorized(config) {
  const error = new Error("Request failed with status code 401");
  error.config = config;
  error.response = { status: 401, data: { detail: "Not authenticated" }, headers: {}, config };
  error.isAxiosError = true;
  return error;
}

afterEach(() => {
  api.defaults.adapter = originalAdapter;
  jest.restoreAllMocks();
  // The refresh coordinator records a shared "last refresh" timestamp to suppress a second
  // rotation from another tab. That must not leak between cases.
  resetRefreshCoordinator();
});

describe("shouldAttemptRefresh", () => {
  it.each(["/auth/login", "/auth/register", "/auth/logout", "/auth/change-password"])(
    "leaves %s alone",
    (url) => {
      expect(shouldAttemptRefresh(url)).toBe(false);
    }
  );

  it("never refreshes the refresh call itself", () => {
    expect(shouldAttemptRefresh("/auth/refresh")).toBe(false);
    expect(shouldAttemptRefresh("/auth/refresh/")).toBe(false);
  });

  it("recovers ordinary requests, including query strings", () => {
    expect(shouldAttemptRefresh("/decisions")).toBe(true);
    expect(shouldAttemptRefresh("/decisions?limit=10")).toBe(true);
    expect(shouldAttemptRefresh("/chat/session-1")).toBe(true);
  });

  it("treats a missing url as not retryable", () => {
    expect(shouldAttemptRefresh(undefined)).toBe(false);
  });
});

describe("401 handling", () => {
  it("refreshes once for concurrent requests and replays each one once", async () => {
    let refreshCalls = 0;
    let probeCalls = 0;
    api.defaults.adapter = (config) => {
      if (config.url === "/auth/refresh") {
        refreshCalls += 1;
        return Promise.resolve(ok(config));
      }
      probeCalls += 1;
      // First attempt for each request expires; the replay succeeds.
      return probeCalls <= 2
        ? Promise.reject(unauthorized(config))
        : Promise.resolve(ok(config, { replay: true }));
    };

    const results = await Promise.all([api.get("/probe"), api.get("/probe")]);

    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(refreshCalls).toBe(1);
    expect(probeCalls).toBe(4); // two originals + two replays
  });

  it("does not loop when the refresh itself is refused", async () => {
    let refreshCalls = 0;
    let probeCalls = 0;
    api.defaults.adapter = (config) => {
      if (config.url === "/auth/refresh") {
        refreshCalls += 1;
        return Promise.reject(unauthorized(config));
      }
      probeCalls += 1;
      return Promise.reject(unauthorized(config));
    };

    await expect(api.get("/probe")).rejects.toBeTruthy();
    expect(refreshCalls).toBe(1);
    expect(probeCalls).toBe(1); // no replay after a failed refresh
  });

  it("gives up after one replay instead of refreshing again", async () => {
    let refreshCalls = 0;
    let probeCalls = 0;
    api.defaults.adapter = (config) => {
      if (config.url === "/auth/refresh") {
        refreshCalls += 1;
        return Promise.resolve(ok(config));
      }
      probeCalls += 1;
      return Promise.reject(unauthorized(config));
    };

    await expect(api.get("/probe")).rejects.toBeTruthy();
    expect(refreshCalls).toBe(1);
    expect(probeCalls).toBe(2); // original + exactly one replay
  });

  it("never refreshes on a wrong login or a wrong current password", async () => {
    let refreshCalls = 0;
    api.defaults.adapter = (config) => {
      if (config.url === "/auth/refresh") {
        refreshCalls += 1;
        return Promise.resolve(ok(config));
      }
      return Promise.reject(unauthorized(config));
    };

    await expect(api.post("/auth/login", { email: "a@b.c", password: "nope" })).rejects.toBeTruthy();
    await expect(
      api.post("/auth/change-password", { current_password: "nope", new_password: "abcdefgh" })
    ).rejects.toBeTruthy();
    expect(refreshCalls).toBe(0);
  });

  it("leaves non-401 failures untouched", async () => {
    let refreshCalls = 0;
    api.defaults.adapter = (config) => {
      if (config.url === "/auth/refresh") {
        refreshCalls += 1;
        return Promise.resolve(ok(config));
      }
      const error = unauthorized(config);
      error.response.status = 500;
      return Promise.reject(error);
    };

    await expect(api.get("/probe")).rejects.toBeTruthy();
    expect(refreshCalls).toBe(0);
  });
});

describe("session-expired signal", () => {
  it("announces an unrecoverable session exactly once per failed request", async () => {
    const handler = jest.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, handler);
    api.defaults.adapter = (config) => {
      if (config.url === "/auth/refresh") return Promise.reject(unauthorized(config));
      return Promise.reject(unauthorized(config));
    };

    try {
      await expect(api.get("/probe")).rejects.toBeTruthy();
      expect(handler).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, handler);
    }
  });

  it("does not sign the user out for a network outage", async () => {
    const handler = jest.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, handler);
    api.defaults.adapter = (config) => {
      if (config.url === "/auth/refresh") {
        const error = new Error("Network Error");
        error.config = config;
        return Promise.reject(error); // no response at all
      }
      return Promise.reject(unauthorized(config));
    };

    try {
      await expect(api.get("/probe")).rejects.toBeTruthy();
      expect(handler).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, handler);
    }
  });

  it("stays quiet on success", async () => {
    const handler = jest.fn();
    window.addEventListener(SESSION_EXPIRED_EVENT, handler);
    api.defaults.adapter = (config) => Promise.resolve(ok(config));

    try {
      await api.get("/decisions");
      expect(handler).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(SESSION_EXPIRED_EVENT, handler);
    }
  });
});
