import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import api from "@/lib/api";
import { readView, saveView } from "@/lib/chatSessions";
import { readPending, savePending } from "@/lib/chatRecovery";
import AIChat from "@/pages/AIChat";

jest.mock("@/lib/api", () => {
  const api = { get: jest.fn(), post: jest.fn() };
  return {
    __esModule: true,
    default: api,
    formatApiError: (detail) =>
      typeof detail === "string" ? detail : detail?.message || "Something went wrong.",
    limitInfo: () => null,
  };
});

jest.mock("@/contexts/AuthContext", () => ({
  __esModule: true,
  useAuth: () => ({ user: globalThis.__authUser }),
}));

jest.mock("@/components/Markdown", () => {
  const React = require("react");
  return {
    __esModule: true,
    default: ({ children, onAttachmentDownload }) => {
      const text = String(children || "");
      const match = text.match(
        /\[E[1-9][0-9]*\]\(\/api\/decisions\/([A-Za-z0-9_-]+)\/attachments\/([A-Za-z0-9_-]+)\/download\)/
      );

      if (match && onAttachmentDownload) {
        return React.createElement(
          "button",
          {
            type: "button",
            "data-testid": "mock-evidence-download",
            onClick: () => onAttachmentDownload(match[1], match[2]),
          },
          "Download evidence"
        );
      }

      return React.createElement("span", null, children);
    },
  };
});

const U1 = "user-1";
const U2 = "user-2";
const S1 = "aaaaaaaa-1111-4111-8111-111111111111";
const S2 = "bbbbbbbb-2222-4222-8222-222222222222";
const S3 = "cccccccc-3333-4333-8333-333333333333";
const RID = "dddddddd-4444-4444-8444-444444444444";
const ISO = "2026-12-07T10:00:00.000Z";

let mounted = [];

beforeAll(() => {
  // jsdom does not implement Element.scrollTo, and the transcript scrolls on update.
  Element.prototype.scrollTo = () => {};
});

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.__authUser = { id: U1, email: "u1@example.com" };
  window.sessionStorage.clear();
  api.get.mockReset();
  api.post.mockReset();
});

afterEach(() => {
  mounted.forEach((entry) => entry.unmount());
  mounted = [];
});

async function flush(times = 12) {
  await act(async () => {
    for (let i = 0; i < times; i += 1) await Promise.resolve();
  });
}

async function renderChat() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(AIChat, null)),
    );
  });
  let alive = true;
  const entry = {
    container,
    unmount: () => {
      if (!alive) return;
      alive = false;
      act(() => root.unmount());
      container.remove();
    },
  };
  mounted.push(entry);
  await flush();
  return entry;
}

function rowsOf(sessionId, pairs) {
  const out = [];
  pairs.forEach(([userText, aiText, options = {}], i) => {
    const uid = `${sessionId.slice(0, 4)}-u${i}`;
    const aid = `${sessionId.slice(0, 4)}-a${i}`;
    out.push({
      id: uid,
      session_id: sessionId,
      user_id: U1,
      role: "user",
      content: userText,
      status: options.status || "answered",
      reply_message_id: options.status === "failed" ? undefined : aid,
      error_code: options.error_code,
      request_id: options.requestId,
      created_at: ISO,
    });
    if ((options.status || "answered") === "answered") {
      out.push({
        id: aid,
        session_id: sessionId,
        user_id: U1,
        role: "assistant",
        content: aiText,
        created_at: ISO,
      });
    }
  });
  return out;
}

function wireApi({ sessions = [], histories = {}, statuses = {}, post = null } = {}) {
  api.get.mockImplementation((url) => {
    if (url === "/chat-sessions/list") return Promise.resolve({ data: sessions });
    if (url.startsWith("/chat/requests/")) {
      const id = url.slice("/chat/requests/".length);
      if (!statuses[id]) return Promise.reject({ response: { status: 404 } });
      return Promise.resolve({ data: statuses[id] });
    }
    if (url.startsWith("/chat/")) {
      const id = url.slice("/chat/".length);
      if (histories[id] === undefined) return Promise.reject({ response: { status: 404 } });
      return Promise.resolve({ data: histories[id] });
    }
    return Promise.resolve({ data: [] });
  });
  api.post.mockImplementation(
    post || (() => Promise.resolve({ data: { session_id: S3, reply: "Default reply" } })),
  );
}

function text(container) {
  return container.textContent || "";
}

function sessionItems(container) {
  return Array.from(container.querySelectorAll('[data-testid="chat-session-item"]'));
}

function messageCount(container) {
  return container.querySelectorAll('[data-testid^="chat-msg-"]').length;
}

function click(element) {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function type(container, value) {
  const input = container.querySelector('[data-testid="chat-input"]');
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    "value",
  ).set;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function submit(container) {
  const form = container.querySelector('[data-testid="chat-form"]');
  act(() => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("conversation restoration", () => {
  test("a completed conversation is visible again after a reload", async () => {
    wireApi({
      sessions: [{ session_id: S1, preview: "Vendor choice", last_ts: ISO }],
      histories: { [S1]: rowsOf(S1, [["Should we buy the vendor?", "Here is the analysis."]]) },
    });

    const { container } = await renderChat();

    expect(text(container)).toContain("Should we buy the vendor?");
    expect(text(container)).toContain("Here is the analysis.");
    expect(messageCount(container)).toBe(2);
    expect(
      container.querySelector('[data-testid="chat-session-label"]').textContent,
    ).toContain("aaaaaaaa");
    // Restoring history must not look like a submission.
    expect(api.post).not.toHaveBeenCalled();
  });

  test("an explicitly selected older conversation is restored instead of the newest", async () => {
    saveView(U1, { mode: "session", sessionId: S2 });
    wireApi({
      sessions: [
        { session_id: S1, preview: "Newest", last_ts: ISO },
        { session_id: S2, preview: "Older", last_ts: ISO },
      ],
      histories: {
        [S1]: rowsOf(S1, [["Newest question", "Newest answer"]]),
        [S2]: rowsOf(S2, [["Older question", "Older answer"]]),
      },
    });

    const { container } = await renderChat();

    expect(text(container)).toContain("Older answer");
    expect(text(container)).not.toContain("Newest answer");
    expect(api.get).not.toHaveBeenCalledWith(`/chat/${S1}`);
    expect(sessionItems(container)[1].getAttribute("data-selected")).toBe("true");
    expect(sessionItems(container)[0].getAttribute("data-selected")).toBe("false");
    expect(api.post).not.toHaveBeenCalled();
  });

  test("selecting another conversation replaces the transcript and the selected marker", async () => {
    wireApi({
      sessions: [
        { session_id: S1, preview: "First", last_ts: ISO },
        { session_id: S2, preview: "Second", last_ts: ISO },
      ],
      histories: {
        [S1]: rowsOf(S1, [["First question", "First answer"]]),
        [S2]: rowsOf(S2, [["Second question", "Second answer"]]),
      },
    });

    const { container } = await renderChat();
    expect(text(container)).toContain("First answer");

    click(sessionItems(container)[1]);
    await flush();

    expect(text(container)).toContain("Second answer");
    expect(text(container)).not.toContain("First answer");
    expect(
      container.querySelector('[data-testid="chat-session-label"]').textContent,
    ).toContain("bbbbbbbb");
    expect(sessionItems(container)[1].getAttribute("data-selected")).toBe("true");
  });
});

describe("New Chat", () => {
  test("starts blank, keeps saved conversations, and sends without a session id", async () => {
    wireApi({
      sessions: [{ session_id: S1, preview: "Existing", last_ts: ISO }],
      histories: { [S1]: rowsOf(S1, [["Old question", "Old answer"]]) },
      post: () => Promise.resolve({ data: { session_id: S3, reply: "Fresh answer" } }),
    });

    const { container } = await renderChat();
    expect(text(container)).toContain("Old answer");

    click(container.querySelector('[data-testid="chat-new"]'));
    await flush();

    expect(messageCount(container)).toBe(0);
    expect(text(container)).toContain("Ask DecisionLens AI anything.");
    expect(
      container.querySelector('[data-testid="chat-session-label"]').textContent,
    ).toBe("new session");
    // Previous conversations are untouched: still listed, nothing deleted.
    expect(sessionItems(container)).toHaveLength(1);

    type(container, "A brand new question");
    submit(container);
    await flush();

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post.mock.calls[0][1]).toMatchObject({ session_id: null });
    expect(text(container)).toContain("Fresh answer");
  });

  test("refreshing an intentionally empty new chat does not reopen old history", async () => {
    saveView(U1, { mode: "new" });
    wireApi({
      sessions: [{ session_id: S1, preview: "Existing", last_ts: ISO }],
      histories: { [S1]: rowsOf(S1, [["Old question", "Old answer"]]) },
    });

    const first = await renderChat();
    expect(text(first.container)).toContain("Ask DecisionLens AI anything.");
    expect(api.get).not.toHaveBeenCalledWith(`/chat/${S1}`);

    first.unmount();
    api.get.mockClear();
    const second = await renderChat();

    expect(text(second.container)).toContain("Ask DecisionLens AI anything.");
    expect(second.container.querySelector('[data-testid="chat-session-label"]').textContent).toBe(
      "new session",
    );
    expect(api.get).not.toHaveBeenCalledWith(`/chat/${S1}`);
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe("interrupted requests", () => {
  test("an answered turn is restored from the request id without a second POST", async () => {
    savePending(U1, { requestId: RID, message: "Interrupted question", sessionId: S1 });
    wireApi({
      sessions: [{ session_id: S1, preview: "Interrupted", last_ts: ISO }],
      statuses: {
        [RID]: {
          request_id: RID,
          session_id: S1,
          status: "answered",
          reply: "Recovered answer",
        },
      },
      histories: {
        [S1]: rowsOf(S1, [
          ["Earlier question", "Earlier answer"],
          ["Interrupted question", "Recovered answer"],
        ]),
      },
    });

    const { container } = await renderChat();

    expect(text(container)).toContain("Earlier answer");
    expect(text(container)).toContain("Recovered answer");
    expect(api.post).not.toHaveBeenCalled();
    expect(readPending(U1)).toBeNull();
    expect(messageCount(container)).toBe(4);
  });

  test("an unsettled turn is resumed with the original request id", async () => {
    savePending(U1, { requestId: RID, message: "Interrupted question", sessionId: S1 });
    wireApi({
      sessions: [{ session_id: S1, preview: "Interrupted", last_ts: ISO }],
      statuses: { [RID]: { request_id: RID, session_id: S1, status: "processing" } },
      histories: {
        [S1]: rowsOf(S1, [["Interrupted question", "Recovered by retry"]]),
      },
      post: () => Promise.resolve({ data: { session_id: S1, reply: "Recovered by retry" } }),
    });

    const { container } = await renderChat();

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post.mock.calls[0][1]).toMatchObject({
      request_id: RID,
      session_id: S1,
      message: "Interrupted question",
    });
    expect(text(container)).toContain("Recovered by retry");
  });

  test("a failed message in history is shown but never retried automatically", async () => {
    wireApi({
      sessions: [{ session_id: S1, preview: "Failed", last_ts: ISO }],
      histories: {
        [S1]: rowsOf(S1, [
          ["A question that failed", null, { status: "failed", error_code: "llm_unavailable" }],
        ]),
      },
    });

    const { container } = await renderChat();

    expect(text(container)).toContain("A question that failed");
    expect(text(container)).toContain("The AI service could not be reached when this message was sent.");
    expect(api.post).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="chat-retry"]')).toBeNull();
  });
});

describe("session switching safety", () => {
  test("a reply that lands after a switch is not shown in the newly opened conversation", async () => {
    const pendingPost = deferred();
    wireApi({
      sessions: [
        { session_id: S1, preview: "First", last_ts: ISO },
        { session_id: S2, preview: "Second", last_ts: ISO },
      ],
      histories: {
        [S1]: rowsOf(S1, [["First question", "First answer"]]),
        [S2]: rowsOf(S2, [["Second question", "Second answer"]]),
      },
      post: () => pendingPost.promise,
    });

    const { container } = await renderChat();
    expect(text(container)).toContain("First answer");

    type(container, "Slow question");
    submit(container);
    await flush();

    click(sessionItems(container)[1]);
    await flush();
    expect(text(container)).toContain("Second answer");

    pendingPost.resolve({ data: { session_id: S1, reply: "LEAKED ANSWER" } });
    await flush();

    expect(text(container)).not.toContain("LEAKED ANSWER");
    expect(text(container)).toContain("Second answer");
    expect(
      container.querySelector('[data-testid="chat-session-label"]').textContent,
    ).toContain("bbbbbbbb");
  });
});

describe("account isolation", () => {
  test("another account on the same tab sees none of the previous user's state", async () => {
    saveView(U1, { mode: "session", sessionId: S1 });
    savePending(U1, { requestId: RID, message: "Private question", sessionId: S1 });

    globalThis.__authUser = { id: U2, email: "u2@example.com" };
    wireApi({ sessions: [], histories: {} });

    const { container } = await renderChat();

    expect(text(container)).toContain("Ask DecisionLens AI anything.");
    expect(text(container)).not.toContain("Private question");
    expect(api.post).not.toHaveBeenCalled();
    expect(api.get).not.toHaveBeenCalledWith("/chat/requests/" + RID);
    // The previous account's keys are removed rather than merely ignored.
    expect(readView(U1)).toBeNull();
    expect(readPending(U1)).toBeNull();
  });
});

describe("existing chat behaviour", () => {
  test("sending still renders the reply and adopts the server session id", async () => {
    wireApi({
      sessions: [],
      histories: {},
      post: () => Promise.resolve({ data: { session_id: S3, reply: "A brand new answer" } }),
    });

    const { container } = await renderChat();
    type(container, "A brand new question");
    submit(container);
    await flush();

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post.mock.calls[0][1]).toMatchObject({
      message: "A brand new question",
      session_id: null,
    });
    expect(text(container)).toContain("A brand new question");
    expect(text(container)).toContain("A brand new answer");
    expect(
      container.querySelector('[data-testid="chat-session-label"]').textContent,
    ).toContain("cccccccc");
    expect(container.querySelector('[data-testid="chat-input"]').value).toBe("");
  });
});


describe("evidence attachment downloads", () => {
  const evidenceReply =
    "QA pending [E1].\n\n" +
    "Sources (references verified; claim support not independently verified):\n" +
    "- [E1](/api/decisions/decision-123/attachments/attachment-456/download) qa-report.txt";

  async function openEvidenceConversation() {
    saveView(U1, { mode: "session", sessionId: S1 });

    wireApi({
      sessions: [{ session_id: S1, preview: "QA review", last_ts: ISO }],
      histories: {
        [S1]: rowsOf(S1, [
          ["What does the QA document say?", evidenceReply],
        ]),
      },
    });

    const baseGet = api.get.getMockImplementation();
    const entry = await renderChat();

    const button = entry.container.querySelector(
      '[data-testid="mock-evidence-download"]'
    );

    expect(button).not.toBeNull();
    expect(text(entry.container)).toContain("What does the QA document say?");

    return { entry, button, baseGet };
  }

  test("restored evidence citation downloads via authenticated API", async () => {
    const { entry, button, baseGet } = await openEvidenceConversation();

    const expectedPath =
      "/decisions/decision-123/attachments/attachment-456/download";

    const downloadedNames = [];
    const clickSpy = jest.spyOn(
      HTMLAnchorElement.prototype,
      "click"
    ).mockImplementation(function () {
      downloadedNames.push(this.download);
    });

    const originalCreate = window.URL.createObjectURL;
    const originalRevoke = window.URL.revokeObjectURL;

    window.URL.createObjectURL = jest.fn(() => "blob:qa-test");
    window.URL.revokeObjectURL = jest.fn();

    api.get.mockImplementation((url, config) => {
      if (url === expectedPath) {
        return Promise.resolve({
          data: new Blob(["fictional QA"], { type: "text/plain" }),
          headers: {
            "content-disposition":
              "attachment; filename*=UTF-8''qa%20report.txt",
          },
        });
      }
      return baseGet(url, config);
    });

    try {
      jest.useFakeTimers();

      await act(async () => {
        button.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      await flush();

      expect(api.get).toHaveBeenCalledWith(
        expectedPath,
        { responseType: "blob" }
      );
      expect(window.URL.createObjectURL).toHaveBeenCalledTimes(1);
      expect(downloadedNames).toEqual(["qa report.txt"]);
      expect(messageCount(entry.container)).toBe(2);

      act(() => {
        jest.runOnlyPendingTimers();
      });

      expect(window.URL.revokeObjectURL).toHaveBeenCalledWith(
        "blob:qa-test"
      );
    } finally {
      jest.useRealTimers();
      clickSpy.mockRestore();
      window.URL.createObjectURL = originalCreate;
      window.URL.revokeObjectURL = originalRevoke;
    }
  });

  test("denied download displays an error and preserves chat", async () => {
    const { entry, button, baseGet } = await openEvidenceConversation();

    const expectedPath =
      "/decisions/decision-123/attachments/attachment-456/download";

    api.get.mockImplementation((url, config) => {
      if (url === expectedPath) {
        return Promise.reject({ response: { status: 403 } });
      }
      return baseGet(url, config);
    });

    await act(async () => {
      button.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    await flush();

    expect(api.get).toHaveBeenCalledWith(
      expectedPath,
      { responseType: "blob" }
    );

    const alert = entry.container.querySelector('[role="alert"]');

    expect(alert).not.toBeNull();
    expect(alert.textContent).toContain(
      "Could not download this document"
    );

    expect(messageCount(entry.container)).toBe(2);
    expect(text(entry.container)).toContain(
      "What does the QA document say?"
    );
  });
});
