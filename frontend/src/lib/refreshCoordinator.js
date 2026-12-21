// Cross-tab coordination for the rotating refresh token.
//
// Stage 5A rotates refresh tokens single-use and revokes the whole family on replay. Two
// tabs that refresh at the same moment therefore look like a replay and both get signed
// out. This module reduces that race without moving credentials into JavaScript:
//
//   * every tab still refreshes through the HttpOnly cookie, so no token ever enters
//     localStorage, sessionStorage, a BroadcastChannel message or a Web Lock;
//   * a Web Lock serialises refreshes across tabs where the browser supports it;
//   * the lock holder records a non-secret "last refresh" timestamp, and a tab that sees a
//     refresh newer than the skip window retries its own request instead of rotating again
//     (the browser already applied the new cookies for the whole origin);
//   * sign-out and sign-in are announced to other tabs with a non-secret marker (a timestamp
//     only) so they can clear their local state, or re-read the shared session.
//
// Residual race: a browser without the Web Locks API has no true cross-tab mutex, so two
// tabs can still refresh within the same instant. The timestamp window shrinks but cannot
// eliminate that window. In that case the server's replay detection still wins -- both tabs
// are signed out rather than leaving a replayed token usable -- so the failure mode is safe,
// just inconvenient. Web Locks is supported by current Chrome, Edge, Firefox and Safari.

const LAST_REFRESH_KEY = "dl.auth.lastRefreshAt";
const SIGNED_OUT_KEY = "dl.auth.signedOutAt";
const SIGNED_IN_KEY = "dl.auth.signedInAt";
const CHANNEL_NAME = "decisionlens:auth";
const LOCK_NAME = "decisionlens:auth:refresh";
const DEFAULT_SKIP_WINDOW_MS = 4000;
const DEFAULT_LOCK_TIMEOUT_MS = 10000;

function storage() {
  try {
    return window.localStorage;
  } catch (e) {
    // Blocked storage (private mode, hardened settings) must not break sign-in.
    return null;
  }
}

function readNumber(key) {
  const s = storage();
  if (!s) return 0;
  try {
    const raw = s.getItem(key);
    const value = Number(raw);
    return Number.isFinite(value) ? value : 0;
  } catch (e) {
    return 0;
  }
}

function writeNumber(key, value) {
  const s = storage();
  if (!s) return;
  try {
    s.setItem(key, String(value));
  } catch (e) {
    // Quota/security errors are not worth failing a session over.
  }
}

let channel = null;
let channelTried = false;

function getChannel() {
  if (channelTried) return channel;
  channelTried = true;
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    channel = new BroadcastChannel(CHANNEL_NAME);
  } catch (e) {
    channel = null;
  }
  return channel;
}

function post(message) {
  try {
    const ch = getChannel();
    if (ch) ch.postMessage(message);
  } catch (e) {
    // A closed channel or a serialization failure must not break the caller.
  }
}

export function markRefreshed(at = Date.now()) {
  writeNumber(LAST_REFRESH_KEY, at);
  post({ type: "refreshed", at });
}

export function markSignedOut(at = Date.now()) {
  writeNumber(SIGNED_OUT_KEY, at);
  post({ type: "signed-out", at });
}

export function markSignedIn(at = Date.now()) {
  const s = storage();
  if (s) {
    try {
      s.removeItem(SIGNED_OUT_KEY);
      // A fresh session invalidates the previous one's refresh timestamp; keeping it would
      // let the skip window suppress this session's first genuine refresh.
      s.removeItem(LAST_REFRESH_KEY);
      // Written rather than only removed: the storage fallback ignores a removal (its
      // `newValue` is null), so without this a browser lacking BroadcastChannel would never
      // hear about a sign-in in another tab.
      s.setItem(SIGNED_IN_KEY, String(at));
    } catch (e) {
      // ignore
    }
  }
  post({ type: "signed-in", at });
}

export function isRecentlyRefreshed(windowMs = DEFAULT_SKIP_WINDOW_MS) {
  const at = readNumber(LAST_REFRESH_KEY);
  if (!at) return false;
  const delta = Date.now() - at;
  // A timestamp in the future (clock skew) is treated as recent rather than ignored.
  return delta >= -1000 && delta < windowMs;
}

export function readSignedOutAt() {
  return readNumber(SIGNED_OUT_KEY);
}

// Subscribe to cross-tab auth signals. Returns an unsubscribe function.
export function subscribeAuthEvents(handler) {
  if (typeof window === "undefined") return () => {};
  const ch = getChannel();
  const onMessage = (event) => {
    try {
      handler(event && event.data ? event.data : {});
    } catch (e) {
      // A listener error must not break the channel for other handlers.
    }
  };
  // `storage` is the fallback for browsers without BroadcastChannel. It does not fire in
  // the tab that wrote the value, which is exactly the deliver-to-others behaviour wanted.
  const onStorage = (event) => {
    if (!event || !event.key || !event.newValue) return;
    if (event.key === SIGNED_OUT_KEY) {
      handler({ type: "signed-out", at: Number(event.newValue) });
    } else if (event.key === SIGNED_IN_KEY) {
      // Another tab signed in; the cookie jar is already shared, so this tab only needs to
      // be told that the session changed.
      handler({ type: "signed-in", at: Number(event.newValue) });
    } else if (event.key === LAST_REFRESH_KEY) {
      handler({ type: "refreshed", at: Number(event.newValue) });
    }
  };
  if (ch) ch.addEventListener("message", onMessage);
  window.addEventListener("storage", onStorage);
  return () => {
    if (ch) ch.removeEventListener("message", onMessage);
    window.removeEventListener("storage", onStorage);
  };
}

// Run one refresh, coordinating with other tabs when the browser supports it.
export async function coordinateRefresh(
  doRefresh,
  { skipWindowMs = DEFAULT_SKIP_WINDOW_MS, lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS } = {}
) {
  if (isRecentlyRefreshed(skipWindowMs)) return { skipped: true };

  const locks = typeof navigator !== "undefined" && navigator.locks;
  if (!locks || typeof locks.request !== "function") {
    // No cross-tab mutex. The caller's in-module single-flight still collapses this tab's
    // concurrent 401s; the residual cross-tab race is documented above.
    await doRefresh();
    return { skipped: false };
  }

  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer = null;
  if (controller) {
    timer = setTimeout(() => controller.abort(), lockTimeoutMs);
  }
  try {
    return await locks.request(
      LOCK_NAME,
      controller ? { mode: "exclusive", signal: controller.signal } : { mode: "exclusive" },
      async () => {
        // Another tab may have refreshed while this one waited for the lock.
        if (isRecentlyRefreshed(skipWindowMs)) return { skipped: true };
        await doRefresh();
        return { skipped: false };
      }
    );
  } catch (e) {
    // A timed-out wait is not a server refusal. If another tab refreshed meanwhile, the
    // retry will use its cookies; otherwise the caller treats this as an outage.
    if (isRecentlyRefreshed(skipWindowMs)) return { skipped: true };
    throw e;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// Test helper: clear the shared markers so one case cannot leak a "recent refresh" into the
// next. It deliberately does not close the BroadcastChannel, which AuthProvider shares.
export function resetRefreshCoordinator() {
  const s = storage();
  if (!s) return;
  try {
    s.removeItem(LAST_REFRESH_KEY);
    s.removeItem(SIGNED_OUT_KEY);
    s.removeItem(SIGNED_IN_KEY);
  } catch (e) {
    // ignore
  }
}
