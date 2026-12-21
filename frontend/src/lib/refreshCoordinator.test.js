/**
 * Tests for cross-tab refresh coordination.
 *
 * The contract under test: ordinary refresh races are collapsed, no token ever enters
 * storage, sign-out is announced to other tabs, and the fallback path still works when Web
 * Locks is unavailable.
 */
import {
  coordinateRefresh,
  isRecentlyRefreshed,
  markRefreshed,
  markSignedIn,
  markSignedOut,
  readSignedOutAt,
  resetRefreshCoordinator,
  subscribeAuthEvents,
} from "@/lib/refreshCoordinator";

const SIGNED_OUT_KEY = "dl.auth.signedOutAt";

function fakeLocks() {
  let tail = Promise.resolve();
  return {
    request: (name, options, callback) => {
      const run = tail.then(() => callback());
      // Keep the chain alive even if a callback rejects.
      tail = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    },
  };
}

describe("refreshCoordinator", () => {
  beforeEach(() => {
    resetRefreshCoordinator();
  });

  afterEach(() => {
    resetRefreshCoordinator();
    jest.restoreAllMocks();
  });

  it("runs the refresh when nothing recent happened", async () => {
    const doRefresh = jest.fn().mockResolvedValue(undefined);
    const result = await coordinateRefresh(doRefresh);
    expect(result).toEqual({ skipped: false });
    expect(doRefresh).toHaveBeenCalledTimes(1);
  });

  it("skips a second rotation inside the shared window", async () => {
    markRefreshed();
    const doRefresh = jest.fn().mockResolvedValue(undefined);
    const result = await coordinateRefresh(doRefresh);
    expect(result).toEqual({ skipped: true });
    expect(doRefresh).not.toHaveBeenCalled();
  });

  it("treats an old refresh as no longer recent", () => {
    markRefreshed(Date.now() - 60 * 1000);
    expect(isRecentlyRefreshed()).toBe(false);
  });

  it("allows a refresh again after the window when it is explicitly allowed", async () => {
    markRefreshed(Date.now() - 60 * 1000);
    const doRefresh = jest.fn().mockResolvedValue(undefined);
    await coordinateRefresh(doRefresh);
    expect(doRefresh).toHaveBeenCalledTimes(1);
  });

  it("serialises two tabs through a Web Lock and rotates only once", async () => {
    const original = navigator.locks;
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: fakeLocks(),
    });
    try {
      let rotations = 0;
      const doRefresh = jest.fn(async () => {
        rotations += 1;
        markRefreshed();
      });

      const results = await Promise.all([
        coordinateRefresh(doRefresh),
        coordinateRefresh(doRefresh),
      ]);

      expect(rotations).toBe(1);
      expect(results.filter((r) => r.skipped === false)).toHaveLength(1);
      expect(results.filter((r) => r.skipped === true)).toHaveLength(1);
    } finally {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: original,
      });
    }
  });

  it("announces sign-out with a non-secret marker only", () => {
    markSignedOut(12345);
    expect(readSignedOutAt()).toBe(12345);
    // Nothing that looks like a credential is written.
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      const value = window.localStorage.getItem(key);
      expect(String(key).toLowerCase()).not.toContain("token");
      expect(String(value)).not.toMatch(/[A-Za-z0-9_-]{40,}/);
    }
  });

  it("clears the sign-out marker on a fresh sign-in", () => {
    markSignedOut();
    expect(readSignedOutAt()).toBeGreaterThan(0);
    markSignedIn();
    expect(readSignedOutAt()).toBe(0);
  });

  it("announces a sign-in with a non-secret timestamp and drops the old refresh window", () => {
    // A sign-in starts a new session. A refresh timestamp from the previous one must not
    // suppress this session's first genuine refresh through the skip window.
    markRefreshed();
    expect(isRecentlyRefreshed()).toBe(true);

    markSignedIn(4242);

    expect(isRecentlyRefreshed()).toBe(false);
    expect(window.localStorage.getItem("dl.auth.signedInAt")).toBe("4242");
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      const value = window.localStorage.getItem(key);
      expect(String(key).toLowerCase()).not.toContain("token");
      expect(String(value)).not.toMatch(/[A-Za-z0-9_-]{40,}/);
    }
  });

  it("delivers a sign-in written by another tab through the storage fallback", () => {
    // BroadcastChannel does not exist in every browser, and the storage fallback ignores a
    // removal (null newValue). Writing a marker is what makes cross-tab sign-in work there.
    const handler = jest.fn();
    const unsubscribe = subscribeAuthEvents(handler);
    try {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "dl.auth.signedInAt",
          newValue: String(Date.now()),
        })
      );
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0][0].type).toBe("signed-in");
    } finally {
      unsubscribe();
    }
  });

  it("delivers a sign-out written by another tab through the storage event", () => {
    const handler = jest.fn();
    const unsubscribe = subscribeAuthEvents(handler);
    try {
      window.dispatchEvent(
        new StorageEvent("storage", { key: SIGNED_OUT_KEY, newValue: String(Date.now()) })
      );
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0][0].type).toBe("signed-out");
    } finally {
      unsubscribe();
    }
  });

  it("stops delivering after unsubscribe", () => {
    const handler = jest.fn();
    const unsubscribe = subscribeAuthEvents(handler);
    unsubscribe();
    window.dispatchEvent(
      new StorageEvent("storage", { key: SIGNED_OUT_KEY, newValue: String(Date.now()) })
    );
    expect(handler).not.toHaveBeenCalled();
  });
});
