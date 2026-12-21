import {
  HISTORY_ERROR_COPY,
  clearAllViews,
  historyToMessages,
  pickTarget,
  pruneViewsForOtherUsers,
  readView,
  saveView,
} from "./chatSessions";

const U1 = "user-1";
const U2 = "user-2";

beforeEach(() => {
  window.sessionStorage.clear();
});

describe("remembered conversation view", () => {
  test("round-trips a selected session", () => {
    saveView(U1, { mode: "session", sessionId: "s-1" });
    expect(readView(U1)).toEqual({ mode: "session", sessionId: "s-1" });
  });

  test("round-trips an explicit new chat", () => {
    saveView(U1, { mode: "new", sessionId: "ignored" });
    expect(readView(U1)).toEqual({ mode: "new", sessionId: null });
  });

  test("a session view without an id collapses to new chat rather than a broken id", () => {
    saveView(U1, { mode: "session", sessionId: "" });
    expect(readView(U1)).toEqual({ mode: "new", sessionId: null });
  });

  test("returns null for an unknown account", () => {
    saveView(U1, { mode: "session", sessionId: "s-1" });
    expect(readView(U2)).toBeNull();
  });

  test("discards an entry written under a different account id", () => {
    window.sessionStorage.setItem(
      "dl.chat.view." + U2,
      JSON.stringify({ userId: U1, mode: "session", sessionId: "s-1" }),
    );
    expect(readView(U2)).toBeNull();
    expect(window.sessionStorage.getItem("dl.chat.view." + U2)).toBeNull();
  });

  test("discards an entry with an unknown mode", () => {
    window.sessionStorage.setItem(
      "dl.chat.view." + U1,
      JSON.stringify({ userId: U1, mode: "everything" }),
    );
    expect(readView(U1)).toBeNull();
  });

  test("pruning keeps only the signed-in account's view", () => {
    saveView(U1, { mode: "session", sessionId: "s-1" });
    saveView(U2, { mode: "session", sessionId: "s-2" });
    pruneViewsForOtherUsers(U2);
    expect(readView(U1)).toBeNull();
    expect(readView(U2)).toEqual({ mode: "session", sessionId: "s-2" });
  });

  test("logout clears every account's view", () => {
    saveView(U1, { mode: "session", sessionId: "s-1" });
    saveView(U2, { mode: "new" });
    clearAllViews();
    expect(readView(U1)).toBeNull();
    expect(readView(U2)).toBeNull();
  });
});

describe("pickTarget", () => {
  const sessions = [{ session_id: "newest" }, { session_id: "older" }];

  test("defaults to the most recent conversation", () => {
    expect(pickTarget(sessions, null)).toEqual({ mode: "session", sessionId: "newest" });
  });

  test("honours an explicitly selected conversation even if it left the top-20 list", () => {
    expect(pickTarget(sessions, { mode: "session", sessionId: "very-old" })).toEqual({
      mode: "session",
      sessionId: "very-old",
    });
  });

  test("an explicit new chat outranks saved sessions, so a refresh stays blank", () => {
    expect(pickTarget(sessions, { mode: "new", sessionId: null })).toEqual({
      mode: "new",
      sessionId: null,
    });
  });

  test("starts blank when the account has no conversations", () => {
    expect(pickTarget([], null)).toEqual({ mode: "new", sessionId: null });
    expect(pickTarget(null, null)).toEqual({ mode: "new", sessionId: null });
  });

  test("ignores malformed list entries", () => {
    expect(pickTarget([null, { preview: "no id" }, { session_id: "ok" }], null)).toEqual({
      mode: "session",
      sessionId: "ok",
    });
  });
});

describe("historyToMessages", () => {
  const base = { user_id: U1, session_id: "s-1" };

  function user(extra) {
    return {
      ...base,
      id: "u-1",
      role: "user",
      content: "Should we buy the vendor?",
      status: "answered",
      reply_message_id: "a-1",
      ...extra,
    };
  }

  function assistant(extra) {
    return {
      ...base,
      id: "a-1",
      role: "assistant",
      content: "Here is the analysis.",
      ...extra,
    };
  }

  test("returns an empty list for missing or non-array input", () => {
    expect(historyToMessages(null)).toEqual([]);
    expect(historyToMessages(undefined)).toEqual([]);
    expect(historyToMessages([])).toEqual([]);
    expect(historyToMessages({ rows: [] })).toEqual([]);
  });

  test("joins a reply by reply_message_id and keeps chronological order", () => {
    const out = historyToMessages([
      user({ id: "u-1", reply_message_id: "a-1" }),
      assistant({ id: "a-1" }),
      user({ id: "u-2", content: "Second question", reply_message_id: "a-2" }),
      assistant({ id: "a-2", content: "Second answer" }),
    ]);

    expect(out.map((m) => [m.role, m.content])).toEqual([
      ["user", "Should we buy the vendor?"],
      ["assistant", "Here is the analysis."],
      ["user", "Second question"],
      ["assistant", "Second answer"],
    ]);
  });

  test("pairs by id, not adjacency, and skips an orphaned assistant row", () => {
    const out = historyToMessages([
      user({ id: "u-1", reply_message_id: "a-1" }),
      assistant({ id: "orphan", content: "Stale text from a crash" }),
      assistant({ id: "a-1", content: "The real answer" }),
    ]);

    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ role: "assistant", content: "The real answer" });
    expect(out.some((m) => m.content === "Stale text from a crash")).toBe(false);
  });

  test("an answered row whose reply is missing becomes a non-retryable notice", () => {
    const out = historyToMessages([user({ id: "u-1", reply_message_id: "gone" })]);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({
      role: "error",
      history: true,
      canRetry: false,
      content: HISTORY_ERROR_COPY.request_unrecoverable,
    });
  });

  test("a failed row keeps its message and explains the failure without offering a retry", () => {
    const out = historyToMessages([
      user({ id: "u-9", status: "failed", error_code: "llm_unavailable", reply_message_id: null }),
    ]);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({
      role: "error",
      history: true,
      canRetry: false,
      content: HISTORY_ERROR_COPY.llm_unavailable,
    });
  });

  test("an unknown failure code still renders a readable notice", () => {
    const out = historyToMessages([
      user({ id: "u-9", status: "failed", error_code: "mystery", reply_message_id: null }),
    ]);
    expect(out[1].role).toBe("error");
    expect(out[1].content).toBe("No reply was recorded for this message.");
  });

  test("pending and processing rows render the user message only", () => {
    for (const status of ["pending", "processing"]) {
      const out = historyToMessages([
        user({ id: "u-2", status, reply_message_id: null }),
      ]);
      expect(out).toHaveLength(1);
      expect(out[0].role).toBe("user");
    }
  });

  test("a legacy row with no status claims nothing about an answer", () => {
    const legacy = user({ id: "u-3", reply_message_id: null });
    delete legacy.status;
    const out = historyToMessages([legacy]);
    expect(out).toHaveLength(1);
    expect(out[0].role).toBe("user");
  });

  test("keeps request ids so a later retry can reuse the original key", () => {
    const out = historyToMessages([
      user({ id: "u-1", request_id: "req-abc", reply_message_id: "a-1" }),
      assistant({ id: "a-1" }),
    ]);
    expect(out[0].requestId).toBe("req-abc");
  });

  test("uses stable keys so re-renders reuse the same nodes", () => {
    const rows = [
      user({ id: "u-1", reply_message_id: "a-1" }),
      assistant({ id: "a-1" }),
    ];
    const first = historyToMessages(rows);
    const second = historyToMessages(rows);
    expect(first.map((m) => m.key)).toEqual(second.map((m) => m.key));
  });
});
