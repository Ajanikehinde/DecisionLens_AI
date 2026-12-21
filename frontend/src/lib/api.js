import axios from "axios";
import { coordinateRefresh, markRefreshed } from "./refreshCoordinator";

const BACKEND_URL = process.env.REACT_APP_BACKEND_URL;
export const API = `${BACKEND_URL}/api`;

const api = axios.create({
  baseURL: API,
  withCredentials: true,
});

// Fired when a session could not be renewed, so the app can return to the login screen.
// AuthProvider listens; pages do not, because not every page knows how to sign a user out.
export const SESSION_EXPIRED_EVENT = "decisionlens:session-expired";

// These endpoints answer 401 for reasons that a refresh cannot fix: bad credentials, an
// already-failed refresh, or a wrong current password. Retrying them would either loop or
// repeat a state-changing attempt, so the interceptor leaves them alone.
const NO_REFRESH_PATHS = [
  "/auth/login",
  "/auth/register",
  "/auth/refresh",
  "/auth/logout",
  "/auth/change-password",
];

export function shouldAttemptRefresh(url) {
  if (!url) return false;
  const path = String(url).split("?")[0].replace(/\/+$/, "");
  return !NO_REFRESH_PATHS.some((p) => path === p || path.endsWith(p));
}

let refreshInFlight = null;

// Single-flight: a page that loads with an expired access token usually fires several
// requests at once. Without this each one would spend the same refresh token, and because
// refresh tokens rotate, all but the first would be treated as replays and sign the user
// out. Sharing one promise means one rotation and one retry each.
//
// `coordinateRefresh` extends the same idea across tabs: a Web Lock serialises rotation, and
// a tab that sees a very recent refresh from another tab skips its own and replays the
// original request against the cookies that refresh already set.
function refreshSession() {
  if (!refreshInFlight) {
    refreshInFlight = coordinateRefresh(async () => {
      await api.post("/auth/refresh", null, { _skipAuthRefresh: true });
      markRefreshed();
    }).finally(() => {
      refreshInFlight = null;
    });
  }
  return refreshInFlight;
}

function notifySessionExpired() {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return;
  try {
    window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT));
  } catch (e) {
    // An environment without Event must not turn a failed refresh into a crash.
  }
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const config = error && error.config;
    const response = error && error.response;
    if (
      !config ||
      !response ||
      response.status !== 401 ||
      config._retry ||
      config._skipAuthRefresh ||
      !shouldAttemptRefresh(config.url)
    ) {
      return Promise.reject(error);
    }

    // The original request was rejected before its handler ran (authentication is a
    // dependency), so replaying it cannot duplicate a chat message or a paid operation.
    config._retry = true;
    try {
      await refreshSession();
    } catch (refreshError) {
      const status = refreshError && refreshError.response && refreshError.response.status;
      // A network failure is an outage, not a dead session: only a refusal by the server
      // should send the user back to the login screen.
      if (status === 401 || status === 403) notifySessionExpired();
      return Promise.reject(error);
    }
    return api(config);
  }
);

export function formatApiError(detail) {
  if (detail == null) return "Something went wrong. Please try again.";
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail))
    return detail
      .map((e) => (e && typeof e.msg === "string" ? e.msg : JSON.stringify(e)))
      .filter(Boolean)
      .join(" ");
  if (detail && typeof detail.message === "string") return detail.message;
  if (detail && typeof detail.msg === "string") return detail.msg;
  if (detail && typeof detail.detail === "string") return detail.detail;
  return String(detail);
}

// A 402 from tier enforcement carries structured quota data next to the message, so the
// UI can show what was hit, how much was used, and where to upgrade. Returns null for
// every other failure, so callers can fall back to formatApiError.
export function limitInfo(err) {
  const detail = err && err.response && err.response.data && err.response.data.detail;
  if (!detail || typeof detail !== "object" || detail.code !== "limit_exceeded") return null;
  return detail;
}

export function isLimitError(err) {
  return limitInfo(err) != null;
}

export default api;
