import React, { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import api, { formatApiError, limitInfo } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import {
  clearPending,
  newRequestId,
  prunePendingForOtherUsers,
  readPending,
  savePending,
} from "@/lib/chatRecovery";
import {
  clearView,
  historyToMessages,
  pickTarget,
  pruneViewsForOtherUsers,
  readView,
  saveView,
} from "@/lib/chatSessions";
import {
  Send,
  Sparkles,
  Bot,
  User,
  AlertTriangle,
  RotateCcw,
  Plus,
  MessageSquare,
} from "lucide-react";
import Markdown from "@/components/Markdown";

const SUGGESTIONS = [
  "Help me structure a build-vs-buy decision for our analytics stack.",
  "What questions should I ask before approving a 6-figure marketing budget?",
  "How do I de-risk a Series B fundraise decision in a tough market?",
  "Outline a pre-mortem for migrating to multi-region.",
];

// How long to keep watching a turn that the server says is already in flight. Gemini's
// own timeout is 60s, so a live worker should finish well inside this window; once it
// elapses the turn is reported as still running and the user can check again.
const POLL_INTERVAL_MS = 1500;
const POLL_DEADLINE_MS = 90000;

// Server-side failure codes, in words a user can act on. The codes themselves stay out of
// the UI: they are a contract, not copy.
const ERROR_COPY = {
  llm_unavailable: "The AI service could not be reached. Please try again.",
  llm_empty_response: "The AI service returned an empty response. Please try again.",
  persistence_failed: "The reply could not be saved. Please try again.",
  attempt_abandoned: "This answer was interrupted before it finished.",
  retry_exhausted:
    "This message has used all of its retries. Send it again as a new message to keep going.",
  request_unrecoverable: "This answer is no longer available. Send the message again.",
};

const GENERIC_ERROR = "Failed to reach the AI service. Please try again.";
const CONFLICT_COPY =
  "This message changed while it was being sent, so it could not be matched to the original request. Send it again.";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A short, locale-aware label for a saved conversation. Relative to today so the common
// case ("14:32") stays readable without a date-formatting dependency.
function formatWhen(ts) {
  if (!ts) return "";
  const when = new Date(ts);
  if (Number.isNaN(when.getTime())) return "";
  if (when.toDateString() === new Date().toDateString()) {
    return when.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return when.toLocaleDateString();
}

/*
 * The request lifecycle below is deliberately outside the component.
 *
 * Each request carries a client-generated `request_id`. Resending that same id is how the
 * client asks "what happened to my message?" instead of submitting it twice: the server
 * replays a finished answer, refuses a conflicting payload, or reports that the turn is
 * still running. Nothing here decides idempotency locally -- the server owns that -- these
 * helpers only interpret its answers.
 *
 * Every helper resolves to one outcome shape so the UI has a single place to branch:
 *   { kind: "ok", sessionId, reply }
 *   { kind: "failed", code, canRetry, attempt, maxAttempts }
 *   { kind: "limit", limit }
 *   { kind: "conflict" }
 *   { kind: "timeout" }            still running when we stopped watching
 *   { kind: "missing" }            the server has no record of this request id
 *   { kind: "error", message, canRetry }
 */

function outcomeFromStatus(status) {
  if (!status) return null;

  if (status.status === "answered") {
    // An answered row with no reply is a broken pair, not a success. Rendering nothing and
    // waiting would hang the turn, so report it as a terminal failure instead.
    if (status.reply) {
      return { kind: "ok", sessionId: status.session_id, reply: status.reply };
    }
    return { kind: "failed", code: "request_unrecoverable", canRetry: false };
  }

  if (status.status === "failed") {
    return {
      kind: "failed",
      code: status.error_code || "llm_unavailable",
      canRetry: Boolean(status.can_retry),
      attempt: status.attempt,
      maxAttempts: status.max_attempts,
    };
  }

  return null; // pending or processing: not resolved yet
}

function errorOutcome(e) {
  if (!e.response) {
    return {
      kind: "error",
      message: "Could not reach the server. Check your connection and try again.",
      canRetry: true,
    };
  }
  if (e.response.status === 401) {
    return {
      kind: "error",
      message: "Your session expired. Sign in again to continue.",
      canRetry: false,
    };
  }
  return {
    kind: "error",
    message: formatApiError(e.response.data?.detail) || GENERIC_ERROR,
    canRetry: true,
  };
}

// One POST. A 409 for an in-flight turn means another worker owns this request id, so the
// only correct follow-up is to watch it -- resubmitting would risk a second dispatch.
async function submitTurn({ message, requestId, sessionId }) {
  try {
    const r = await api.post("/chat", {
      message,
      session_id: sessionId || null,
      request_id: requestId,
    });
    return { kind: "ok", sessionId: r.data.session_id, reply: r.data.reply };
  } catch (e) {
    const status = e.response?.status;
    const detail = e.response?.data?.detail;
    const code = detail && typeof detail === "object" ? detail.code : null;

    if (status === 409 && code === "request_in_flight") {
      return watchRequest(requestId);
    }
    if (status === 409 && code === "idempotency_conflict") {
      return { kind: "conflict" };
    }
    if (status === 409 && code === "retry_exhausted") {
      return {
        kind: "failed",
        code: "retry_exhausted",
        canRetry: false,
        attempt: detail.attempt,
        maxAttempts: detail.max_attempts,
      };
    }
    if (status === 409 && code === "request_unrecoverable") {
      return { kind: "failed", code: "request_unrecoverable", canRetry: false };
    }

    const limit = limitInfo(e);
    if (limit) return { kind: "limit", limit };

    return errorOutcome(e);
  }
}

// A read-only poll of the request status endpoint, used both after a 409 and after a reload.
async function watchRequest(requestId) {
  const deadline = Date.now() + POLL_DEADLINE_MS;
  for (;;) {
    await sleep(POLL_INTERVAL_MS);
    try {
      const status = (await api.get(`/chat/requests/${requestId}`)).data;
      const outcome = outcomeFromStatus(status);
      if (outcome) return outcome;
    } catch (e) {
      if (e.response?.status === 401) return errorOutcome(e);
      // A 404 or a blip while the row demonstrably existed moments ago: keep watching until
      // the deadline rather than declaring the turn lost.
    }
    if (Date.now() >= deadline) return { kind: "timeout" };
  }
}

// A single read, for reconciling a message that was saved before the tab reloaded. Never
// dispatches: a message that failed must not silently retry itself on every page load.
async function lookupOnce(requestId) {
  try {
    const status = (await api.get(`/chat/requests/${requestId}`)).data;
    return outcomeFromStatus(status) || { kind: "pending" };
  } catch (e) {
    if (e.response?.status === 404) return { kind: "missing" };
    return errorOutcome(e);
  }
}

export default function AIChat() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sessionId, setSessionId] = useState(null);
  // A provider call is in flight. It outlives a conversation switch, so the composer stays
  // locked until it settles even if the user is now reading another conversation.
  const [loading, setLoading] = useState(false);
  // A history read is in flight (initial restore or an explicit switch).
  const [historyLoading, setHistoryLoading] = useState(false);
  const [booted, setBooted] = useState(false);
  const [sessions, setSessions] = useState([]);
  const [sessionsError, setSessionsError] = useState(null);
  const [historyError, setHistoryError] = useState(null);
  const [attachmentDownloadError, setAttachmentDownloadError] = useState("");

  const scrollRef = useRef(null);
  const navigate = useNavigate();
  const { user } = useAuth();

  // Pending request bookkeeping is scoped to the signed-in account. Without an id there is
  // no safe scope, so nothing is stored or replayed.
  const userId = user && user.id ? user.id : null;

  const downloadEvidenceAttachment = useCallback(
    async (decisionId, attachmentId) => {
      setAttachmentDownloadError("");

      const safeId = /^[A-Za-z0-9_-]{1,128}$/;
      if (!userId || !safeId.test(decisionId) || !safeId.test(attachmentId)) {
        setAttachmentDownloadError("This document link is unavailable.");
        return;
      }

      try {
        const response = await api.get(
          `/decisions/${decisionId}/attachments/${attachmentId}/download`,
          { responseType: "blob" }
        );

        // Prefer the authenticated server's filename, never AI-generated text.
        const disposition = response.headers?.["content-disposition"] || "";
        let filename = "document";

        const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i);
        const ordinary = disposition.match(/filename="?([^";]+)"?/i);

        try {
          if (encoded) {
            filename = decodeURIComponent(encoded[1]);
          } else if (ordinary) {
            filename = ordinary[1];
          }
        } catch {
          filename = "document";
        }

        filename = filename
          .split(/[\/\\]/)
          .pop()
          .replace(/[\x00-\x1f\x7f]/g, "")
          .trim() || "document";

        const url = window.URL.createObjectURL(response.data);

        try {
          const link = document.createElement("a");
          link.href = url;
          link.download = filename;
          document.body.appendChild(link);
          try {
            link.click();
          } finally {
            link.remove();
          }
        } finally {
          window.setTimeout(() => window.URL.revokeObjectURL(url), 1000);
        }
      } catch {
        setAttachmentDownloadError(
          "Could not download this document. Check your access and try again."
        );
      }
    },
    [userId]
  );

  // Monotonic view token. Every asynchronous result captures the value it started under and
  // refuses to write conversation state if the user has since switched conversation,
  // started a new chat, or signed out. Without this, a slow history read or an in-flight
  // reply could land in whichever conversation happens to be open now.
  const viewTokenRef = useRef(0);
  const sessionIdRef = useRef(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [messages, loading, historyLoading]);

  const refreshSessions = useCallback(async () => {
    try {
      const r = await api.get("/chat-sessions/list");
      const list = Array.isArray(r.data) ? r.data.filter((s) => s && s.session_id) : [];
      setSessions(list);
      setSessionsError(null);
      return list;
    } catch (e) {
      if (e.response?.status !== 401) {
        setSessionsError("Could not load your saved conversations.");
      }
      return null;
    }
  }, []);

  const selectSession = useCallback(
    (id) => {
      sessionIdRef.current = id;
      setSessionId(id);
      if (userId && id) saveView(userId, { mode: "session", sessionId: id });
    },
    [userId],
  );

  const applyOutcome = useCallback(
    (outcome, ctx, token) => {
      // Late results from a conversation the user has left are kept out of the UI. The turn
      // itself is still stored server-side, so reopening that conversation shows it.
      const current = viewTokenRef.current === token;

      // A retry replaces the previous failure for the same request id, so repeated attempts
      // never pile up error bubbles.
      const withoutThisError = (list) =>
        list.filter((m) => !(m.role === "error" && m.requestId === ctx.requestId));

      if (outcome.kind === "ok") {
        clearPending(userId);
        if (current) {
          const next = outcome.sessionId || sessionIdRef.current;
          if (next) selectSession(next);
          setMessages((m) => [
            ...withoutThisError(m),
            { role: "assistant", content: outcome.reply, key: `a-${ctx.requestId}` },
          ]);
        }
        // A new session may have appeared, or an existing one moved to the top. Refreshing
        // the rail never changes which conversation is open.
        refreshSessions();
        return;
      }

      if (outcome.kind === "limit") {
        // The message was never accepted, so there is nothing to recover.
        clearPending(userId);
        if (current) {
          setMessages((m) => [
            ...withoutThisError(m),
            {
              role: "limit",
              content: outcome.limit.message,
              limit: outcome.limit,
              key: `l-${ctx.requestId}`,
            },
          ]);
        }
        return;
      }

      if (outcome.kind === "conflict") {
        clearPending(userId);
        if (current) {
          setMessages((m) => [
            ...withoutThisError(m),
            {
              role: "error",
              content: CONFLICT_COPY,
              key: `e-${ctx.requestId}`,
              requestId: ctx.requestId,
              canRetry: false,
            },
          ]);
        }
        return;
      }

      // "timeout" and "missing" are both recoverable by sending the same id again; a
      // server-reported failure decides for itself via can_retry (the attempt budget).
      const canRetry =
        outcome.kind === "timeout" || outcome.kind === "missing"
          ? true
          : Boolean(outcome.canRetry);

      if (!canRetry) clearPending(userId);

      const content =
        outcome.message ||
        ERROR_COPY[outcome.code] ||
        (outcome.kind === "timeout"
          ? "This answer is taking longer than expected. Check again to pick it up."
          : GENERIC_ERROR);

      if (current) {
        setMessages((m) => [
          ...withoutThisError(m),
          {
            role: "error",
            content,
            key: `e-${ctx.requestId}`,
            requestId: ctx.requestId,
            sourceMessage: ctx.message,
            sessionId: ctx.sessionId,
            canRetry,
            attempt: outcome.attempt,
            maxAttempts: outcome.maxAttempts,
          },
        ]);
      }
    },
    [userId, selectSession, refreshSessions],
  );

  /*
   * One orchestrator per account, not one effect per concern.
   *
   * Restoring history and reconciling an interrupted request both want to decide what the
   * page shows, so they must not race. The order is deliberate:
   *   1. load the session list (the rail),
   *   2. if a submission outlived the tab, reconcile it and reload what the server stored,
   *   3. otherwise reopen the remembered conversation, or the most recent one.
   */
  useEffect(() => {
    if (!userId) {
      viewTokenRef.current += 1;
      sessionIdRef.current = null;
      setMessages([]);
      setInput("");
      setSessionId(null);
      setSessions([]);
      setSessionsError(null);
      setHistoryError(null);
      setHistoryLoading(false);
      setLoading(false);
      setBooted(false);
      return undefined;
    }

    // A key belonging to another account must never survive on a shared tab.
    prunePendingForOtherUsers(userId);
    pruneViewsForOtherUsers(userId);

    let cancelled = false;
    const token = ++viewTokenRef.current;
    const isCurrent = () => !cancelled && viewTokenRef.current === token;

    setBooted(false);
    setHistoryLoading(true);
    setHistoryError(null);
    setSessionsError(null);
    // No in-flight work can belong to the account that just signed in, so a flag left set
    // by the previous account's cancelled effect must not lock the composer.
    setLoading(false);

    (async () => {
      // 1. The conversation rail. Best effort: chat still works if the list cannot load.
      let list = [];
      try {
        const r = await api.get("/chat-sessions/list");
        list = Array.isArray(r.data) ? r.data.filter((s) => s && s.session_id) : [];
        if (!isCurrent()) return;
        setSessions(list);
      } catch (e) {
        if (!isCurrent()) return;
        setSessions([]);
        if (e.response?.status !== 401) {
          setSessionsError("Could not load your saved conversations.");
        }
      }

      // 2. An unfinished turn outranks an ordinary restore: it is work the user already
      // paid for. The status is read first so a settled outcome costs no provider call;
      // only an unsettled one is handed back to the server, which decides whether to
      // resume it or answer 409 for a worker that is genuinely still running.
      const pending = readPending(userId);
      if (pending) {
        const ctx = {
          requestId: pending.requestId,
          message: pending.message,
          sessionId: pending.sessionId || null,
        };

        setMessages([{ role: "user", content: ctx.message, key: ctx.requestId }]);
        if (ctx.sessionId) selectSession(ctx.sessionId);
        setLoading(true);

        let settled;
        try {
          settled = await lookupOnce(ctx.requestId);
          if (settled.kind === "pending" || settled.kind === "missing") {
            settled = await submitTurn(ctx);
          }
        } catch (e) {
          settled = errorOutcome(e);
        }

        // Always applied under the captured token: if the user moved on while this was
        // resolving, the outcome is not pasted into the conversation they are reading.
        applyOutcome(settled, ctx, token);

        // Replace the optimistic view with what the server actually stored. This matters
        // for a mid-conversation reload, where the recovery path only knows the single
        // interrupted message and would otherwise hide the earlier turns.
        const settledSession =
          settled.kind === "ok" ? settled.sessionId : ctx.sessionId;
        if (settledSession && isCurrent()) {
          try {
            const rows = await api.get(`/chat/${settledSession}`);
            if (isCurrent() && Array.isArray(rows.data)) {
              selectSession(settledSession);
              setMessages(historyToMessages(rows.data));
            }
          } catch {
            // Keep the reconciled view; it is already correct for this turn.
          }
        }

        // Only the run that still owns the view may unlock the composer; a superseded run
        // must not report work it no longer controls as finished.
        if (isCurrent()) {
          setLoading(false);
          setHistoryLoading(false);
          setBooted(true);
        }
        return;
      }

      // 3. Ordinary restore: remembered selection, else the newest conversation, else blank.
      const target = pickTarget(list, readView(userId));

      if (target.mode === "new") {
        sessionIdRef.current = null;
        setSessionId(null);
        setMessages([]);
        if (isCurrent()) {
          setHistoryLoading(false);
          setBooted(true);
        }
        return;
      }

      try {
        const r = await api.get(`/chat/${target.sessionId}`);
        if (!isCurrent()) return;
        const rows = Array.isArray(r.data) ? r.data : [];
        selectSession(target.sessionId);
        setMessages(historyToMessages(rows));
      } catch (e) {
        if (!isCurrent()) return;
        // A conversation that no longer exists (or a transient failure) must not leave the
        // page pointing at something it cannot show.
        sessionIdRef.current = null;
        setSessionId(null);
        setMessages([]);
        clearView(userId);
        if (e.response?.status !== 401) {
          setHistoryError("That conversation could not be loaded.");
        }
      }

      if (isCurrent()) {
        setHistoryLoading(false);
        setBooted(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [userId, applyOutcome, selectSession]);

  // Switch to a saved conversation. Allowed while a reply is still in flight: the reply
  // belongs to its own session and is shown when that conversation is reopened, never here.
  async function openSession(targetSessionId) {
    if (!userId || !targetSessionId || historyLoading) return;
    if (targetSessionId === sessionIdRef.current) return;
    const token = ++viewTokenRef.current;
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const r = await api.get(`/chat/${targetSessionId}`);
      if (viewTokenRef.current !== token) return;
      const rows = Array.isArray(r.data) ? r.data : [];
      selectSession(targetSessionId);
      setMessages(historyToMessages(rows));
      // An unresolved turn from an earlier view is no longer what the user is looking at.
      // While one is actively in flight the pending entry is kept, so a reload can recover it.
      if (!loading) clearPending(userId);
    } catch (e) {
      if (viewTokenRef.current === token && e.response?.status !== 401) {
        setHistoryError("That conversation could not be loaded.");
      }
    } finally {
      if (viewTokenRef.current === token) {
        setHistoryLoading(false);
        setBooted(true);
      }
    }
  }

  // Explicit blank slate. Previous conversations stay in the rail and in MongoDB; the view
  // is recorded as "new" so a refresh does not silently reopen older history.
  function startNewChat() {
    if (!userId || loading) return;
    viewTokenRef.current += 1;
    sessionIdRef.current = null;
    setSessionId(null);
    setMessages([]);
    setInput("");
    setHistoryError(null);
    setBooted(true);
    saveView(userId, { mode: "new" });
    clearPending(userId);
  }

  async function attempt(ctx) {
    if (!userId) return;
    setLoading(true);
    // Saved before the request is sent: if the tab dies mid-flight the id survives, and the
    // next visit can ask the server what happened instead of resending blind.
    savePending(userId, {
      requestId: ctx.requestId,
      message: ctx.message,
      sessionId: ctx.sessionId ?? null,
    });
    try {
      const outcome = await submitTurn(ctx);
      applyOutcome(outcome, ctx, ctx.token ?? viewTokenRef.current);
    } finally {
      // The composer must never stay locked because of an unexpected throw.
      setLoading(false);
    }
  }

  function send(message) {
    const text = typeof message === "string" ? message : "";
    if (!text.trim() || loading || historyLoading || !userId) return;
    const requestId = newRequestId();
    setMessages((m) => [...m, { role: "user", content: text, key: requestId }]);
    setInput("");
    attempt({
      requestId,
      message: text,
      sessionId: sessionIdRef.current,
      token: viewTokenRef.current,
    });
  }

  // Retry reuses the original request id, so the server continues the same user message
  // instead of creating a duplicate one.
  function retry(m) {
    if (loading || !m.requestId || m.history) return;
    attempt({
      requestId: m.requestId,
      message: m.sourceMessage || m.content,
      sessionId: m.sessionId ?? sessionIdRef.current,
      token: viewTokenRef.current,
    });
  }

  function onSubmit(e) {
    e.preventDefault();
    send(input);
  }

  const busy = loading || historyLoading;

  return (
    <div className="h-[calc(100vh-8rem)] flex flex-col" data-testid="ai-chat-page">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-4">
        <div>
          <div className="label-eyebrow">Copilot</div>
          <h1 className="font-sora text-3xl font-semibold mt-1 flex items-center gap-2">
            <Sparkles size={22} className="text-violet-300" />
            AI Chat
          </h1>
          <p className="text-slate-400 text-sm mt-1">
            Powered by Gemini 2.5 · History restored across reloads
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="text-xs font-mono text-slate-500" data-testid="chat-session-label">
            {sessionId ? `session: ${sessionId.slice(0, 8)}` : "new session"}
          </div>
          <button
            type="button"
            onClick={startNewChat}
            disabled={busy}
            className="btn btn-secondary !py-1.5 !px-3 text-xs disabled:opacity-60"
            data-testid="chat-new"
          >
            <Plus size={13} /> New Chat
          </button>
        </div>
      </div>

      <div className="flex-1 flex flex-col lg:flex-row gap-4 min-h-0">
        <aside
          className="card lg:w-64 shrink-0 flex flex-col overflow-hidden max-h-44 lg:max-h-none"
          data-testid="chat-history"
        >
          <div className="px-4 py-2.5 border-b border-white/5 flex items-center justify-between">
            <span className="label-eyebrow">Conversations</span>
            {sessions.length > 0 && (
              <span className="text-[10px] font-mono text-slate-500">{sessions.length}</span>
            )}
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-1">
            {sessionsError && (
              <div className="p-2" data-testid="chat-history-error">
                <p className="text-xs text-amber-200">{sessionsError}</p>
                <button
                  type="button"
                  onClick={refreshSessions}
                  className="btn btn-secondary mt-2 !py-1 !px-2 text-xs"
                  data-testid="chat-history-retry"
                >
                  Retry
                </button>
              </div>
            )}
            {!sessionsError && sessions.length === 0 && (
              <p className="px-2 py-3 text-xs text-slate-500" data-testid="chat-history-empty">
                {historyLoading ? "Loading…" : "No saved conversations yet."}
              </p>
            )}
            {sessions.map((s) => {
              const selected = s.session_id === sessionId;
              return (
                <button
                  type="button"
                  key={s.session_id}
                  onClick={() => openSession(s.session_id)}
                  disabled={historyLoading}
                  aria-current={selected ? "true" : undefined}
                  data-testid="chat-session-item"
                  data-selected={selected ? "true" : "false"}
                  className={`w-full text-left px-2.5 py-2 rounded-lg border transition-colors disabled:opacity-60 ${
                    selected
                      ? "bg-violet-600/15 border-violet-500/30 text-white"
                      : "border-transparent text-slate-300 hover:bg-white/5"
                  }`}
                >
                  <span className="flex items-start gap-2">
                    <MessageSquare
                      size={12}
                      className={`mt-0.5 shrink-0 ${
                        selected ? "text-violet-300" : "text-slate-500"
                      }`}
                    />
                    <span className="min-w-0">
                      <span className="block text-xs truncate">
                        {s.preview || "Conversation"}
                      </span>
                      <span className="block text-[10px] text-slate-500">
                        {formatWhen(s.last_ts)}
                      </span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        </aside>

        <div className="card flex-1 flex flex-col overflow-hidden min-h-0">
          <div
            ref={scrollRef}
            className="flex-1 overflow-y-auto p-6 space-y-4"
            data-testid="chat-messages"
          >
            {historyError && (
              <div
                className="card border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-200"
                data-testid="chat-history-warning"
              >
                {historyError}
              </div>
            )}
            {!booted && historyLoading && (
              <div
                className="h-full flex items-center justify-center text-sm text-slate-400"
                data-testid="chat-booting"
              >
                Restoring your conversations…
              </div>
            )}
            {booted && messages.length === 0 && (
              <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto">
                <div className="w-14 h-14 rounded-2xl bg-violet-600/10 border border-violet-500/30 flex items-center justify-center mb-4 glow-violet">
                  <Sparkles size={22} className="text-violet-300" />
                </div>
                <h3 className="font-sora text-lg font-semibold">
                  Ask DecisionLens AI anything.
                </h3>
                <p className="text-slate-400 text-sm mt-1 mb-6">
                  Frame decisions, run pre-mortems, get critique. Try a starter ↓
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 w-full">
                  {SUGGESTIONS.map((s, i) => (
                    <button
                      key={i}
                      onClick={() => send(s)}
                      className="card p-3 text-left text-sm text-slate-300 hover:border-violet-500/30 transition-colors"
                      data-testid={`chat-suggestion-${i}`}
                    >
                      {s}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {attachmentDownloadError && (
              <div
                role="alert"
                className="mb-3 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200"
              >
                {attachmentDownloadError}
              </div>
            )}
            {messages.map((m, i) => (
              <div
                key={m.key || i}
                className={`flex gap-3 ${m.role === "user" ? "justify-end" : "justify-start"}`}
                data-testid={`chat-msg-${i}`}
              >
                {(m.role === "assistant" || m.role === "error" || m.role === "limit") && (
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      m.role === "error"
                        ? "bg-red-500/15 border border-red-500/30"
                        : m.role === "limit"
                          ? "bg-amber-500/15 border border-amber-500/30"
                          : "bg-violet-600/15 border border-violet-500/30"
                    }`}
                  >
                    {m.role === "error" ? (
                      <AlertTriangle size={14} className="text-red-300" />
                    ) : m.role === "limit" ? (
                      <AlertTriangle size={14} className="text-amber-300" />
                    ) : (
                      <Bot size={14} className="text-violet-300" />
                    )}
                  </div>
                )}
                <div
                  className={`max-w-[85%] sm:max-w-[75%] rounded-xl px-4 py-3 text-sm leading-relaxed ${
                    m.role === "user"
                      ? "bg-violet-600 text-white"
                      : m.role === "error"
                        ? "bg-red-500/10 border border-red-500/30 text-red-200"
                        : m.role === "limit"
                          ? "bg-amber-500/10 border border-amber-500/30 text-amber-100"
                          : "bg-slate-800/70 border border-white/5 text-slate-200"
                  }`}
                >
                  {m.role === "assistant" ? (
                    <Markdown onAttachmentDownload={downloadEvidenceAttachment}>
                      {m.content}
                    </Markdown>
                  ) : (
                    <span className="whitespace-pre-wrap break-words">
                      {m.content}
                      {m.role === "limit" && m.limit?.upgrade_tier && (
                        <button
                          onClick={() => navigate("/pricing")}
                          className="mt-2 block text-xs font-semibold underline underline-offset-2 hover:text-amber-200"
                        >
                          See upgrade options
                        </button>
                      )}
                      {m.role === "error" && m.canRetry && !m.history && (
                        <button
                          onClick={() => retry(m)}
                          disabled={loading}
                          className="mt-2 flex items-center gap-1.5 text-xs font-semibold underline underline-offset-2 hover:text-red-100 disabled:opacity-50"
                          data-testid="chat-retry"
                        >
                          <RotateCcw size={12} /> Retry this message
                        </button>
                      )}
                    </span>
                  )}
                </div>
                {m.role === "user" && (
                  <div className="w-8 h-8 rounded-lg bg-blue-600/15 border border-blue-500/30 flex items-center justify-center shrink-0">
                    <User size={14} className="text-blue-300" />
                  </div>
                )}
              </div>
            ))}
            {loading && (
              <div className="flex gap-3" data-testid="chat-loading">
                <div className="w-8 h-8 rounded-lg bg-violet-600/15 border border-violet-500/30 flex items-center justify-center shrink-0">
                  <Bot size={14} className="text-violet-300" />
                </div>
                <div className="bg-slate-800/70 border border-white/5 rounded-xl px-4 py-3 text-sm text-slate-400">
                  <span className="inline-flex gap-1">
                    <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse" />
                    <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse [animation-delay:200ms]" />
                    <span className="w-1.5 h-1.5 rounded-full bg-violet-400 animate-pulse [animation-delay:400ms]" />
                  </span>
                </div>
              </div>
            )}
          </div>

          <form
            onSubmit={onSubmit}
            className="border-t border-white/5 p-4 flex gap-2 bg-slate-900/40"
            data-testid="chat-form"
          >
            <input
              data-testid="chat-input"
              className="input flex-1"
              placeholder="Ask DecisionLens AI…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              disabled={busy || !booted}
            />
            <button
              type="submit"
              disabled={busy || !booted || !input.trim()}
              className="btn btn-primary disabled:opacity-60"
              data-testid="chat-send"
            >
              <Send size={14} /> Send
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
