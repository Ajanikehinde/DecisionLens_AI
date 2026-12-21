// Where a visitor should land after authenticating.
//
// `ProtectedRoute` sends an unauthenticated visitor to /login and records the page it
// interrupted in router state, so the app can put them back instead of dropping them on the
// dashboard. That value comes from the browser's own history, so it is treated as untrusted
// input here rather than concatenated into a navigation blindly.
//
// The rules are deliberately narrow: only a same-origin absolute path is accepted. That
// rejects protocol-relative targets ("//evil.example", which a browser treats as another
// origin), any absolute URL, and javascript: URLs, so a hand-edited history entry cannot turn
// the login form into an open redirect.

const AUTH_PATHS = ["/login", "/register"];

export function safeRedirectPath(value, fallback = "/") {
  if (typeof value !== "string") return fallback;
  const target = value.trim();
  if (!target.startsWith("/")) return fallback;
  // "//host" is protocol-relative, and "/\host" is normalised to it by some browsers.
  if (target.startsWith("//") || target.startsWith("/\\")) return fallback;
  const path = target.split("?")[0].split("#")[0];
  // Bouncing back to an auth screen would loop: PublicOnlyRoute redirects an authenticated
  // visitor away from /login, so a `from` of /login would redirect to itself forever.
  if (AUTH_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) return fallback;
  return target;
}
