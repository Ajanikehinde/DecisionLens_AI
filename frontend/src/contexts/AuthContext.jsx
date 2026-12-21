import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import api, { formatApiError, SESSION_EXPIRED_EVENT } from "@/lib/api";
import { clearAllPending, prunePendingForOtherUsers } from "@/lib/chatRecovery";
import { clearAllViews, pruneViewsForOtherUsers } from "@/lib/chatSessions";
import { markSignedIn, markSignedOut, subscribeAuthEvents } from "@/lib/refreshCoordinator";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null); // null=loading initial
  const [ready, setReady] = useState(false);
  // Monotonic epoch for auth decisions. Every authoritative answer -- the initial /auth/me, a
  // cross-tab signal, or this tab's own login/logout -- bumps it and only the newest one may
  // write `user`. Without this, the mount-time request can resolve *after* a cross-tab
  // sign-in and overwrite the newer answer with the older one.
  const epochRef = useRef(0);

  useEffect(() => {
    const epoch = epochRef.current + 1;
    epochRef.current = epoch;
    api
      .get("/auth/me")
      .then((r) => {
        if (epochRef.current === epoch) setUser(r.data);
      })
      .catch(() => {
        if (epochRef.current === epoch) setUser(false);
      })
      // `ready` is a one-way latch: once *any* decision has settled, the app knows whether to
      // show a page or a redirect, so it must not depend on which request won the epoch.
      .finally(() => setReady(true));
  }, []);

  // The interceptor already attempted a single refresh; this event means that also failed.
  // Queued chat submissions are deliberately left in place: they belong to the account,
  // and a re-login of the same user must still be able to reconcile them with the server.
  // Signing out explicitly (the button) is what clears them.
  useEffect(() => {
    function onSessionExpired() {
      // Same rule as a cross-tab sign-out: this is the newest auth decision, so a session
      // read still in flight must not be allowed to restore the user afterwards.
      epochRef.current += 1;
      setReady(true);
      setUser(false);
      // Tell the other tabs, so a revoked session does not leave a stale signed-in UI
      // behind. The marker carries a timestamp only, never a token.
      markSignedOut();
    }
    window.addEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onSessionExpired);
  }, []);

  // Cross-tab auth signals. A sign-out in one tab must be reflected here, and a sign-in in
  // another tab is picked up by re-reading /auth/me against the shared cookie jar. No token
  // is ever transmitted between tabs.
  useEffect(() => {
    return subscribeAuthEvents((event) => {
      if (event.type === "signed-out") {
        // Claim the epoch first so a read that started before the sign-out cannot land
        // afterwards and restore the user this event just removed.
        epochRef.current += 1;
        setReady(true);
        clearAllPending();
        clearAllViews();
        setUser(false);
      } else if (event.type === "signed-in") {
        // The cookie jar is shared, so the only thing this tab lacks is the identity. One
        // /auth/me resolves it; the subscription is not a poll.
        const epoch = epochRef.current + 1;
        epochRef.current = epoch;
        api
          .get("/auth/me")
          .then((r) => {
            if (epochRef.current === epoch) setUser(r.data);
          })
          .catch(() => {
            // A sign-in that cannot be confirmed leaves this tab signed out rather than
            // showing a session it cannot prove.
            if (epochRef.current === epoch) setUser(false);
          })
          .finally(() => setReady(true));
      }
    });
  }, []);

  async function login(email, password) {
    try {
      const r = await api.post("/auth/login", { email, password });
      // A pending chat submission belongs to the account that created it. Signing in on a
      // shared tab must not leave the previous account's message queued for replay, nor
      // reopen the previous account's conversation.
      prunePendingForOtherUsers(r.data?.id);
      pruneViewsForOtherUsers(r.data?.id);
      markSignedIn();
      // This tab's own sign-in is the newest auth decision; a stale /auth/me must not undo it.
      epochRef.current += 1;
      setReady(true);
      setUser(r.data);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: formatApiError(e.response?.data?.detail) || e.message };
    }
  }

  async function register(email, password, name) {
    try {
      const r = await api.post("/auth/register", { email, password, name });
      prunePendingForOtherUsers(r.data?.id);
      pruneViewsForOtherUsers(r.data?.id);
      markSignedIn();
      epochRef.current += 1;
      setReady(true);
      setUser(r.data);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: formatApiError(e.response?.data?.detail) || e.message };
    }
  }

  async function updateProfile(name) {
    try {
      const r = await api.patch("/auth/me", { name });
      setUser(r.data);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: formatApiError(e.response?.data?.detail) || e.message };
    }
  }

  async function changePassword(currentPassword, newPassword) {
    try {
      await api.post("/auth/change-password", {
        current_password: currentPassword,
        new_password: newPassword,
      });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: formatApiError(e.response?.data?.detail) || e.message };
    }
  }

  async function logout() {
    try {
      await api.post("/auth/logout");
    } catch (e) {
      // ignore - logout is best-effort
    }
    // Nothing may outlive the session: a queued chat submission is user content, and it
    // must not be recoverable by whoever signs in next on this tab. The same applies to
    // the remembered conversation.
    clearAllPending();
    clearAllViews();
    // Other tabs share the cookie jar, so the server session is already gone for them too.
    // The marker lets each tab drop its own user content without a token crossing tabs.
    markSignedOut();
    // Newest decision wins: invalidate any session read still in flight.
    epochRef.current += 1;
    setReady(true);
    setUser(false);
  }

  return (
    <AuthContext.Provider
      value={{ user, ready, login, register, logout, updateProfile, changePassword }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
