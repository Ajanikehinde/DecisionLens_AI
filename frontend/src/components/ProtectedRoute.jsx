import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";

export default function ProtectedRoute({ children }) {
  const { user, ready } = useAuth();
  const location = useLocation();
  // Nothing may be decided until the session check settles: `user` is `null` while it is in
  // flight, which is not the same as "signed out". Redirecting early would bounce every hard
  // refresh through /login and lose the URL the visitor asked for.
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
  if (!user) {
    // Carry the interrupted URL so signing in can return here. Only the path is kept: the
    // search string is preserved too, but router state and tokens never are.
    const from = `${location.pathname}${location.search || ""}`;
    return <Navigate to="/login" replace state={{ from }} />;
  }
  return children;
}
