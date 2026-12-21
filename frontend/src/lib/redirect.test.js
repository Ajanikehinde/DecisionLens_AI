/**
 * `safeRedirectPath` decides where a visitor goes after authenticating.
 *
 * The target arrives from router state, which is written by ProtectedRoute but lives in browser
 * history, so it must be validated rather than trusted: a login form that follows an arbitrary
 * `from` value is an open redirect. These cases are the ones that would be exploitable or
 * loop-inducing.
 */
import { safeRedirectPath } from "@/lib/redirect";

describe("safeRedirectPath", () => {
  test("accepts a same-origin path", () => {
    expect(safeRedirectPath("/decisions/e29481fc-e14f-4fbf-b427-f31e21f38797")).toBe(
      "/decisions/e29481fc-e14f-4fbf-b427-f31e21f38797"
    );
    expect(safeRedirectPath("/decisions")).toBe("/decisions");
    expect(safeRedirectPath("/")).toBe("/");
  });

  test("keeps a query string and a fragment", () => {
    expect(safeRedirectPath("/decisions?tab=evidence")).toBe("/decisions?tab=evidence");
    expect(safeRedirectPath("/decisions#timeline")).toBe("/decisions#timeline");
  });

  test("falls back when the value is missing or not a path", () => {
    expect(safeRedirectPath(undefined)).toBe("/");
    expect(safeRedirectPath(null)).toBe("/");
    expect(safeRedirectPath("")).toBe("/");
    expect(safeRedirectPath(42)).toBe("/");
    expect(safeRedirectPath("decisions")).toBe("/");
  });

  test("refuses another origin", () => {
    // "//evil.example" is protocol-relative: the browser would leave the app entirely.
    expect(safeRedirectPath("//evil.example/steal")).toBe("/");
    expect(safeRedirectPath("/\\evil.example/steal")).toBe("/");
    expect(safeRedirectPath("https://evil.example/steal")).toBe("/");
    expect(safeRedirectPath("javascript:alert(1)")).toBe("/");
  });

  test("refuses the auth screens, which would redirect in a circle", () => {
    // PublicOnlyRoute sends an authenticated visitor away from /login, so a `from` of /login
    // would navigate to itself on every render.
    expect(safeRedirectPath("/login")).toBe("/");
    expect(safeRedirectPath("/register")).toBe("/");
    expect(safeRedirectPath("/login?next=/decisions")).toBe("/");
  });

  test("honours a custom fallback", () => {
    expect(safeRedirectPath(undefined, "/decisions")).toBe("/decisions");
  });
});
