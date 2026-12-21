import React from "react";
import { Link, useLocation } from "react-router-dom";
import { ArrowLeft, Compass } from "lucide-react";

/**
 * Rendered when no route matches.
 *
 * This replaced `<Navigate to="/" replace />`. That redirect silently rewrote the URL to the
 * dashboard, so a deep link that failed to match looked exactly like "the app threw me back to
 * the home page" -- with the original path gone from the address bar and from history, leaving
 * nothing to diagnose. A wrong URL now stays in the address bar and says what it could not
 * find, which is both honest and debuggable.
 *
 * It is a child of the layout route, so it keeps the normal chrome and still requires
 * authentication.
 */
export default function NotFound() {
  const location = useLocation();
  return (
    <div className="space-y-6" data-testid="not-found-page">
      <div>
        <div className="label-eyebrow">404</div>
        <h1 className="font-sora text-3xl font-semibold mt-1">Page not found</h1>
        <p className="text-slate-400 text-sm mt-2">
          DecisionLens has no screen at{" "}
          <code className="font-mono text-violet-200" data-testid="not-found-path">
            {location.pathname}
          </code>
          .
        </p>
      </div>
      <div className="card p-6 flex items-start gap-3">
        <Compass className="w-5 h-5 text-violet-300 shrink-0 mt-0.5" />
        <div className="space-y-3">
          <p className="text-sm text-slate-300">
            The address may be mistyped, or the item may have been deleted. Your other pages are
            unaffected.
          </p>
          <div className="flex flex-wrap gap-2">
            <Link to="/decisions" className="btn btn-secondary text-xs" data-testid="not-found-decisions">
              <ArrowLeft className="w-4 h-4" /> Back to decisions
            </Link>
            <Link to="/" className="btn btn-primary text-xs" data-testid="not-found-home">
              Go to dashboard
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
