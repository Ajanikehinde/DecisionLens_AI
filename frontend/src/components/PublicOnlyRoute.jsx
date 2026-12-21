import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { safeRedirectPath } from "@/lib/redirect";

// The mirror image of ProtectedRoute.
//
// Why this exists: the session lives in an HttpOnly cookie shared by every tab, so a tab can
// be authenticated without ever having submitted the login form. That happens on a page
// refresh, and it happens when another tab signs in. A bare <Login /> route ignores both:
// it keeps rendering a sign-in form for a user who is already signed in, which is the
// cross-tab bug this component fixes. Authentication still has to settle first, so the
// loading shell is shown instead of the form -- rendering the form and then redirecting
// would flicker.
export default function PublicOnlyRoute({ children }) {
  const { user, ready } = useAuth();
  const location = useLocation();
  if (!ready) {
    return (
      <div
        data-testid="auth-loading"
        className="min-h-screen flex items-center justify-center text-slate-400"
      >
        <div className="font-mono text-xs tracking-widest uppercase">Loading DecisionLens…</div>
      </div>
    );
  }
  // `user` is `false` when signed out and an object when signed in; only a real session
  // redirects, so an invalid or expired cookie still reaches the login form.
  //
  // A visitor who was interrupted mid-navigation goes back to the page they asked for rather
  // than the dashboard -- including when the session arrived from another tab, which is how
  // a deep link survives the sign-in round trip.
  if (user) return <Navigate to={safeRedirectPath(location.state?.from)} replace />;
  return children;
}
