import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import api, { formatApiError } from "@/lib/api";
import {
  billingConfigMessage,
  billingStateKey,
  billingStateLabel,
  canManageBilling,
  describeBilling,
  formatBillingDate,
  isSafeBillingUrl,
} from "@/lib/billing";
import { User, Bell, Lock, Check, AlertTriangle, CreditCard } from "lucide-react";

// The API Keys panel was removed: it rendered a hardcoded placeholder key next to a
// button that did nothing, which read as a working feature. Notification toggles are
// likewise local-only until a preferences endpoint exists, and are labelled as such.
const TABS = [
  { key: "profile", label: "Profile", icon: User },
  { key: "notifications", label: "Notifications", icon: Bell },
  { key: "billing", label: "Billing", icon: CreditCard },
  { key: "security", label: "Security", icon: Lock },
];

const NOTIFICATIONS = [
  "Decision deadline reminders",
  "Weekly digest",
  "AI recommendation alerts",
  "Stakeholder mentions",
];

const TAB_KEYS = TABS.map((t) => t.key);
const DEFAULT_TAB = "profile";

// The selected tab lives in the URL (`?tab=billing`), not in component state. A refresh
// remounts this page, and local state would silently drop the customer back on Profile
// while the address bar still read /settings. Only a known tab id is honoured; anything
// else (typo, stale link, `?tab[]=`) falls back to Profile instead of rendering nothing.
function readTab(params) {
  const raw = String(params.get("tab") || "").trim().toLowerCase();
  return TAB_KEYS.includes(raw) ? raw : DEFAULT_TAB;
}

export default function Settings() {
  const { user, updateProfile, changePassword } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = readTab(params);
  const navigate = useNavigate();

  const [name, setName] = useState(user?.name || "");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileMsg, setProfileMsg] = useState(null);

  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");
  const [savingPw, setSavingPw] = useState(false);
  const [pwMsg, setPwMsg] = useState(null);

  const [prefs, setPrefs] = useState({});

  // Billing is loaded on demand: the tab is one of four, and most visits never open it.
  const [billingMe, setBillingMe] = useState(null);
  const [billingLoading, setBillingLoading] = useState(false);
  const [billingError, setBillingError] = useState(null);
  const [billingNotice, setBillingNotice] = useState(null);
  const [openingPortal, setOpeningPortal] = useState(false);

  // Keep the field in sync when the auth context finishes loading or refreshes.
  useEffect(() => {
    if (user?.name) setName(user.name);
  }, [user?.name]);

  const loadBilling = useCallback(async () => {
    setBillingLoading(true);
    setBillingError(null);
    try {
      const r = await api.get("/billing/me");
      setBillingMe(r.data);
    } catch (e) {
      setBillingError(formatApiError(e.response?.data?.detail));
    } finally {
      setBillingLoading(false);
    }
  }, []);

  // Stripe sends the customer back to /settings?billing=portal. Open the Billing tab via
  // the URL and re-read state rather than trusting the return trip: the webhook may still
  // be landing, so the date on screen is whatever the server last verified. The query is
  // rewritten in place so Back does not bounce through the portal-return URL.
  useEffect(() => {
    if (params.get("billing") !== "portal") return;
    setBillingNotice(
      "Returned from Manage Billing. Cancellations and card changes can take a few seconds to appear here."
    );
    const next = new URLSearchParams(params);
    next.delete("billing");
    next.set("tab", "billing");
    setParams(next, { replace: true });
  }, [params, setParams]);

  // One fetch per visit to the Billing tab, which covers clicking it, a direct
  // /settings?tab=billing link, a refresh on that URL and a return from the portal.
  // Leaving the tab resets the latch so coming back re-reads the latest state.
  const billingFetchedForVisit = useRef(false);
  useEffect(() => {
    if (tab !== "billing") {
      billingFetchedForVisit.current = false;
      return;
    }
    if (billingFetchedForVisit.current) return;
    billingFetchedForVisit.current = true;
    loadBilling();
  }, [tab, loadBilling]);

  function selectTab(key) {
    if (!TAB_KEYS.includes(key) || key === tab) return;
    const next = new URLSearchParams(params);
    next.set("tab", key);
    // A push, not a replace: Back/Forward move between tabs like any other navigation.
    setParams(next);
  }

  async function openPortal() {
    setBillingError(null);
    setOpeningPortal(true);
    try {
      const r = await api.post("/billing/portal", {});
      const url = r.data?.url;
      if (!isSafeBillingUrl(url)) {
        setBillingError(
          "Stripe returned an unexpected billing address, so the redirect was blocked."
        );
        return;
      }
      window.location.assign(url);
    } catch (e) {
      setBillingError(formatApiError(e.response?.data?.detail) || e.message);
    } finally {
      setOpeningPortal(false);
    }
  }

  async function onSaveProfile(e) {
    e.preventDefault();
    setProfileMsg(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setProfileMsg({ kind: "error", text: "Name cannot be empty." });
      return;
    }
    if (trimmed === user?.name) {
      setProfileMsg({ kind: "ok", text: "No changes to save." });
      return;
    }
    setSavingProfile(true);
    const r = await updateProfile(trimmed);
    setSavingProfile(false);
    setProfileMsg(
      r.ok
        ? { kind: "ok", text: "Profile updated." }
        : { kind: "error", text: r.error }
    );
  }

  async function onChangePassword(e) {
    e.preventDefault();
    setPwMsg(null);
    if (newPw.length < 8) {
      setPwMsg({ kind: "error", text: "New password must be at least 8 characters." });
      return;
    }
    if (newPw !== confirmPw) {
      setPwMsg({ kind: "error", text: "New passwords do not match." });
      return;
    }
    if (newPw === currentPw) {
      setPwMsg({ kind: "error", text: "New password must differ from the current one." });
      return;
    }
    setSavingPw(true);
    const r = await changePassword(currentPw, newPw);
    setSavingPw(false);
    if (r.ok) {
      setCurrentPw("");
      setNewPw("");
      setConfirmPw("");
      setPwMsg({ kind: "ok", text: "Password changed. Other devices have been signed out." });
    } else {
      setPwMsg({ kind: "error", text: r.error });
    }
  }

  function StatusMessage({ msg }) {
    if (!msg) return null;
    const Icon = msg.kind === "ok" ? Check : AlertTriangle;
    return (
      <p
        role="status"
        aria-live="polite"
        data-testid={`settings-${msg.kind}-message`}
        className={`text-sm flex items-center gap-2 ${
          msg.kind === "ok" ? "text-emerald-400" : "text-rose-400"
        }`}
      >
        <Icon size={14} />
        {msg.text}
      </p>
    );
  }

  const billing = billingMe?.billing;
  const summary = describeBilling(billing, billingMe?.tier_meta?.name);
  const periodDate = formatBillingDate(billing?.current_period_end);
  const graceDate = formatBillingDate(billing?.grace_until);
  const portalAvailable = canManageBilling(billingMe);
  const configMessage = billingConfigMessage(billing?.configuration_error);
  const stateKey = billingStateKey(
    billing,
    billingMe?.tier_meta?.id || billingMe?.tier_meta?.name
  );
  const stateLabel = billingStateLabel(stateKey);
  // Each date means exactly one thing. "Renews" on a one-time pass or "access ends" on an
  // auto-renewing plan would both be misleading about money; "Renews" on an expired
  // subscription would be actively false.
  const periodLabel =
    stateKey === "past_due"
      ? "Grace period ends"
      : stateKey === "trialing"
      ? "First charge"
      : stateKey === "expired"
      ? "Ended"
      : stateKey === "active"
      ? "Renews"
      : "Access ends";

  return (
    <div className="space-y-6" data-testid="settings-page">
      <div>
        <div className="label-eyebrow">Account</div>
        <h1 className="font-sora text-3xl font-semibold mt-1">Settings</h1>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[200px,1fr] gap-6">
        <div className="space-y-1" role="tablist" aria-label="Settings sections">
          {TABS.map((t) => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                onClick={() => selectTab(t.key)}
                data-testid={`settings-tab-${t.key}`}
                role="tab"
                aria-selected={active}
                aria-controls={`settings-panel-${t.key}`}
                id={`settings-tabbtn-${t.key}`}
                className={`w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${
                  active
                    ? "bg-violet-600/15 text-violet-200 border border-violet-500/30"
                    : "text-slate-400 hover:text-slate-200 hover:bg-white/5 border border-transparent"
                }`}
              >
                <Icon size={14} />
                {t.label}
              </button>
            );
          })}
        </div>

        <div className="card p-6">
          {tab === "profile" && (
            <form
              onSubmit={onSaveProfile}
              className="space-y-4"
              data-testid="settings-profile"
              role="tabpanel"
              id="settings-panel-profile"
              aria-labelledby="settings-tabbtn-profile"
            >
              <h2 className="font-sora text-lg font-semibold">Profile</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="settings-name"
                    className="text-xs text-slate-400 mb-1 block"
                  >
                    Name
                  </label>
                  <input
                    id="settings-name"
                    name="name"
                    className="input"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={80}
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="settings-email"
                    className="text-xs text-slate-400 mb-1 block"
                  >
                    Email
                  </label>
                  <input
                    id="settings-email"
                    name="email"
                    className="input"
                    value={user?.email || ""}
                    disabled
                  />
                  <p className="text-[11px] text-slate-500 mt-1">
                    Email cannot be changed.
                  </p>
                </div>
              </div>
              <StatusMessage msg={profileMsg} />
              <button
                type="submit"
                className="btn btn-primary mt-2 disabled:opacity-60"
                disabled={savingProfile}
                data-testid="settings-save-profile"
              >
                {savingProfile ? "Saving…" : "Save changes"}
              </button>
            </form>
          )}

          {tab === "notifications" && (
            <div
              className="space-y-3"
              data-testid="settings-notifications"
              role="tabpanel"
              id="settings-panel-notifications"
              aria-labelledby="settings-tabbtn-notifications"
            >
              <h2 className="font-sora text-lg font-semibold">Notifications</h2>
              <p className="text-sm text-slate-400">
                Preferences are stored in this browser only. Server-side delivery is
                not enabled yet.
              </p>
              {NOTIFICATIONS.map((n) => (
                <label
                  key={n}
                  className="flex items-center justify-between p-3 border border-white/5 rounded-lg cursor-pointer"
                >
                  <span className="text-sm text-slate-300">{n}</span>
                  <input
                    type="checkbox"
                    checked={Boolean(prefs[n])}
                    onChange={(e) => setPrefs((p) => ({ ...p, [n]: e.target.checked }))}
                    aria-label={n}
                    className="accent-violet-500 h-4 w-4"
                  />
                </label>
              ))}
            </div>
          )}

          {tab === "billing" && (
            <div
              className="space-y-4"
              data-testid="settings-billing"
              role="tabpanel"
              id="settings-panel-billing"
              aria-labelledby="settings-tabbtn-billing"
            >
              <h2 className="font-sora text-lg font-semibold">Billing</h2>

              {billingNotice && (
                <p data-testid="billing-notice" className="text-sm text-emerald-400">
                  {billingNotice}
                </p>
              )}

              {billingLoading && !billingMe && (
                <p className="text-sm text-slate-400">Loading billing details…</p>
              )}

              {billingError && (
                <div
                  role="alert"
                  data-testid="billing-error"
                  className="text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2 flex items-start gap-2"
                >
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <div className="flex-1">
                    <p>{billingError}</p>
                    <button
                      onClick={loadBilling}
                      className="btn btn-secondary mt-2"
                      data-testid="billing-retry"
                    >
                      Try again
                    </button>
                  </div>
                </div>
              )}

              {billingMe && (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-3 border border-white/5 rounded-lg p-4">
                    <div>
                      <div className="text-sm text-white" data-testid="billing-plan">
                        {billingMe.tier_meta?.name}
                        {billingMe.tier_meta?.recurring && billingMe.tier_meta?.price > 0 && (
                          <span className="text-slate-400">
                            {" "}
                            · ${billingMe.tier_meta.price.toFixed(0)} / month
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 mt-1" data-testid="billing-summary">
                        {summary.headline}
                      </div>
                    </div>
                    <span
                      data-testid="billing-status"
                      className={`text-[10px] font-mono uppercase tracking-widest border rounded-full px-2.5 py-1 ${
                        summary.tone === "danger"
                          ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                          : summary.tone === "warning"
                          ? "border-amber-500/40 bg-amber-500/10 text-amber-200"
                          : summary.tone === "active"
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                          : "border-white/10 bg-white/5 text-slate-300"
                      }`}
                    >
                      {stateLabel}
                    </span>
                  </div>

                  <p className="text-xs text-slate-400 leading-relaxed" data-testid="billing-detail">
                    {summary.detail}
                  </p>

                  {periodDate && (
                    <div className="flex items-center justify-between text-sm">
                      <span className="text-slate-400" data-testid="billing-period-label">
                        {periodLabel}
                      </span>
                      <span className="font-mono text-slate-200" data-testid="billing-period-date">
                        {periodDate}
                      </span>
                    </div>
                  )}

                  {billing?.payment_failed && (
                    <div
                      role="alert"
                      data-testid="billing-payment-failed"
                      className="text-sm text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2"
                    >
                      The last payment did not go through.
                      {graceDate
                        ? ` Access continues until ${graceDate}; update your card before then.`
                        : " Update your payment method to avoid losing access."}
                    </div>
                  )}

                  {configMessage && (
                    <p
                      data-testid="billing-config-error"
                      className="text-sm text-rose-300 bg-rose-500/10 border border-rose-500/20 rounded-lg px-3 py-2"
                    >
                      {configMessage}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    {portalAvailable ? (
                      <button
                        onClick={openPortal}
                        disabled={openingPortal}
                        className="btn btn-primary disabled:opacity-60"
                        data-testid="billing-manage"
                      >
                        <CreditCard size={14} />
                        {openingPortal ? "Opening…" : "Manage Billing"}
                      </button>
                    ) : (
                      <p className="text-xs text-slate-500" data-testid="billing-no-customer">
                        {billing?.mode === "legacy_one_time"
                          ? "This one-time pass has no Stripe billing profile, so there is nothing to manage."
                          : "No Stripe billing profile yet. Choose a plan to create one."}
                      </p>
                    )}
                    <button
                      onClick={() => navigate("/pricing")}
                      className="btn btn-secondary"
                      data-testid="billing-view-plans"
                    >
                      View plans
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {tab === "security" && (
            <form
              onSubmit={onChangePassword}
              className="space-y-4"
              data-testid="settings-security"
              role="tabpanel"
              id="settings-panel-security"
              aria-labelledby="settings-tabbtn-security"
            >
              <h2 className="font-sora text-lg font-semibold">Security</h2>
              <div>
                <label
                  htmlFor="settings-current-pw"
                  className="text-xs text-slate-400 mb-1 block"
                >
                  Current password
                </label>
                <input
                  id="settings-current-pw"
                  type="password"
                  autoComplete="current-password"
                  className="input"
                  value={currentPw}
                  onChange={(e) => setCurrentPw(e.target.value)}
                  required
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="settings-new-pw"
                    className="text-xs text-slate-400 mb-1 block"
                  >
                    New password
                  </label>
                  <input
                    id="settings-new-pw"
                    type="password"
                    autoComplete="new-password"
                    className="input"
                    value={newPw}
                    onChange={(e) => setNewPw(e.target.value)}
                    minLength={8}
                    required
                  />
                </div>
                <div>
                  <label
                    htmlFor="settings-confirm-pw"
                    className="text-xs text-slate-400 mb-1 block"
                  >
                    Confirm new password
                  </label>
                  <input
                    id="settings-confirm-pw"
                    type="password"
                    autoComplete="new-password"
                    className="input"
                    value={confirmPw}
                    onChange={(e) => setConfirmPw(e.target.value)}
                    minLength={8}
                    required
                  />
                </div>
              </div>
              <p className="text-[11px] text-slate-500">
                Minimum 8 characters. This browser stays signed in; every other device is
                signed out.
              </p>
              <StatusMessage msg={pwMsg} />
              <button
                type="submit"
                className="btn btn-primary disabled:opacity-60"
                disabled={savingPw}
                data-testid="settings-change-password"
              >
                {savingPw ? "Updating…" : "Change password"}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}