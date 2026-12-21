// Conversation selection and history shaping for the AI Chat page.
//
// Kept free of React so the rules that decide *what a reload must show* can be tested
// without a browser: which conversation to reopen, how stored rows become bubbles, and
// which rows are deliberately left out. The component owns fetching and rendering only.
//
// Selection is account-scoped, like the pending-request store in chatRecovery.js. A view
// saved by one account is never restored under another, and nothing outlives a logout.

const VIEW_PREFIX = "dl.chat.view.";

function store() {
  try {
    return window.sessionStorage;
  } catch {
    // Blocked storage (private mode, hardened settings) must not break chatting. The page
    // then falls back to "reopen the most recent conversation" on every load.
    return null;
  }
}

function keysWithPrefix(s) {
  const keys = [];
  for (let i = 0; i < s.length; i += 1) {
    const key = s.key(i);
    if (key && key.startsWith(VIEW_PREFIX)) keys.push(key);
  }
  return keys;
}

// view is { mode: "session", sessionId } or { mode: "new" }.
export function saveView(userId, view) {
  if (!userId || !view) return;
  const s = store();
  if (!s) return;
  const sessionId = typeof view.sessionId === "string" && view.sessionId ? view.sessionId : null;
  const payload = {
    userId,
    mode: sessionId && view.mode !== "new" ? "session" : "new",
    sessionId,
  };
  try {
    s.setItem(VIEW_PREFIX + userId, JSON.stringify(payload));
  } catch {
    // Quota or serialisation failure: remembering the view is an optimisation, never a blocker.
  }
}

export function readView(userId) {
  if (!userId) return null;
  const s = store();
  if (!s) return null;
  const raw = s.getItem(VIEW_PREFIX + userId);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    // A copied or tampered entry must never select a conversation under the wrong account.
    if (!parsed || parsed.userId !== userId) {
      clearView(userId);
      return null;
    }
    if (parsed.mode !== "session" && parsed.mode !== "new") {
      clearView(userId);
      return null;
    }
    if (parsed.mode === "session" && (typeof parsed.sessionId !== "string" || !parsed.sessionId)) {
      clearView(userId);
      return null;
    }
    return { mode: parsed.mode, sessionId: parsed.mode === "session" ? parsed.sessionId : null };
  } catch {
    clearView(userId);
    return null;
  }
}

export function clearView(userId) {
  const s = store();
  if (!s) return;
  try {
    s.removeItem(VIEW_PREFIX + userId);
  } catch {
    // ignore
  }
}

export function clearAllViews() {
  const s = store();
  if (!s) return;
  try {
    keysWithPrefix(s).forEach((key) => s.removeItem(key));
  } catch {
    // ignore
  }
}

export function pruneViewsForOtherUsers(userId) {
  const s = store();
  if (!s) return;
  const mine = VIEW_PREFIX + userId;
  try {
    keysWithPrefix(s)
      .filter((key) => key !== mine)
      .forEach((key) => s.removeItem(key));
  } catch {
    // ignore
  }
}

/*
 * Which conversation a fresh page load should open.
 *
 * Precedence, highest first:
 *   1. an explicit "new chat" -- a refresh must not reopen older history behind it
 *   2. an explicitly selected conversation -- restored even when it has dropped out of the
 *      server's most-recent list, because it can still be fetched by id
 *   3. the most recent saved conversation
 *   4. a blank composer
 *
 * A saved id that no longer exists is the caller's problem: the fetch fails and the caller
 * resets to a blank view. Deciding that here would need a network round trip.
 */
export function pickTarget(sessions, view) {
  if (view && view.mode === "new") return { mode: "new", sessionId: null };
  if (view && view.mode === "session" && view.sessionId) {
    return { mode: "session", sessionId: view.sessionId };
  }
  const list = Array.isArray(sessions) ? sessions : [];
  const first = list.find((s) => s && typeof s.session_id === "string" && s.session_id);
  if (first) return { mode: "session", sessionId: first.session_id };
  return { mode: "new", sessionId: null };
}

// Reasons a stored user row has no answer to show. Mirrors the server's fixed error codes
// and is deliberately separate from the live-request copy in the component: a history row
// is not retryable, so these never offer one.
export const HISTORY_ERROR_COPY = {
  llm_unavailable: "The AI service could not be reached when this message was sent.",
  llm_empty_response: "The AI service returned an empty response for this message.",
  persistence_failed: "A reply was generated but could not be saved.",
  request_unrecoverable: "This answer is no longer available.",
  attempt_abandoned: "This message was interrupted before it was answered.",
  retry_exhausted: "This message used all of its retries without an answer.",
};

const FALLBACK_FAILURE = "No reply was recorded for this message.";
const UNRECOVERABLE = "This answer is no longer available.";

/*
 * Turn stored chat rows into renderable bubbles, preserving chronological order.
 *
 * Pairs are joined by `reply_message_id`, never by adjacency, matching the server's replay
 * rule. An assistant row that no user row points at is an orphan from a crash between the
 * two writes: it is skipped rather than shown as the answer to whatever came before it.
 *
 * A failed turn keeps its user bubble and gains a non-actionable notice, so a reload shows
 * what happened without dispatching anything. Legacy rows with no status are shown as the
 * user's message only; they cannot prove an exchange happened.
 */
export function historyToMessages(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];

  const byId = new Map();
  for (const row of rows) {
    if (row && typeof row.id === "string" && row.id) byId.set(row.id, row);
  }

  const out = [];
  for (const row of rows) {
    if (!row || row.role !== "user") continue;

    out.push({
      role: "user",
      content: typeof row.content === "string" ? row.content : "",
      key: `u-${row.id || out.length}`,
      // Retained so a future explicit retry can reuse the original idempotency key.
      requestId: typeof row.request_id === "string" ? row.request_id : null,
      sessionId: typeof row.session_id === "string" ? row.session_id : null,
    });

    const reply = row.reply_message_id ? byId.get(row.reply_message_id) : null;
    const linked =
      reply && reply.role === "assistant" && typeof reply.content === "string" && reply.content;

    if (row.status === "answered" && linked) {
      out.push({
        role: "assistant",
        content: reply.content,
        key: `a-${reply.id}`,
      });
      continue;
    }

    if (row.status === "answered") {
      // Answered but the linked reply is missing: a broken pair, not a success.
      out.push(failure(row, "request_unrecoverable", UNRECOVERABLE));
      continue;
    }

    if (row.status === "failed") {
      const code = typeof row.error_code === "string" ? row.error_code : "";
      out.push(failure(row, code, HISTORY_ERROR_COPY[code] || FALLBACK_FAILURE));
    }
    // pending / processing / unknown: the user message alone. An unknown legacy row has no
    // provable outcome, so nothing is claimed about an answer.
  }

  return out;
}

function failure(row, code, content) {
  return {
    role: "error",
    content,
    key: `e-${row.id || "history"}`,
    requestId: typeof row.request_id === "string" ? row.request_id : null,
    sessionId: typeof row.session_id === "string" ? row.session_id : null,
    history: true,
    canRetry: false,
  };
}
