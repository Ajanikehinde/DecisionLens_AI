import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import api from "@/lib/api";
import DecisionDetail from "@/pages/DecisionDetail";

jest.mock("@/lib/api", () => {
  const api = { get: jest.fn(), post: jest.fn(), patch: jest.fn(), delete: jest.fn() };
  return {
    __esModule: true,
    default: api,
    formatApiError: (detail) =>
      typeof detail === "string" ? detail : detail?.message || "Something went wrong.",
    limitInfo: () => null,
  };
});

jest.mock("@/components/Markdown", () => {
  const React = require("react");
  return {
    __esModule: true,
    default: ({ children }) => React.createElement("span", null, children),
  };
});

const DID = "decision-1111";
const ISO = "2026-12-07T10:00:00.000Z";

let mounted = [];

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  api.get.mockReset();
  api.post.mockReset();
  api.patch.mockReset();
  api.delete.mockReset();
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

function decisionWith(analysis, extra = {}) {
  return {
    id: DID,
    user_id: "user-1",
    title: "Vendor selection",
    description: "Should we buy the vendor?",
    category: "technology",
    risk: "medium",
    status: "active",
    confidence: 60,
    stakeholders: [],
    deadline: null,
    created_at: ISO,
    ai_analysis: analysis,
    ai_analysis_at: ISO,
    ...extra,
  };
}

function citation(excerptId = "E1", filename = "quote.txt", text = "The vendor quoted 120k.") {
  return {
    excerpt_id: excerptId,
    document_id: "D1",
    attachment_id: "a1",
    filename,
    text,
  };
}

function groundedAnalysis(extra = {}) {
  return {
    executive_summary: "Summary of the decision.",
    recommendation: "Negotiate first.",
    pros: ["Fast rollout"],
    cons: ["High price"],
    risks: ["Lock-in"],
    next_steps: ["Request a quote"],
    evidence_supported_findings: [
      { claim: "The vendor quoted 120k", support: "cited", citations: [citation()] },
    ],
    assumptions: ["Pricing holds for a year"],
    conflicting_evidence: [],
    missing_information: ["No SLA was supplied"],
    insufficient_evidence: false,
    unsupported_claims: [],
    evidence: {
      mode: "documents",
      documents: [
        {
          document_id: "D1",
          attachment_id: "a1",
          filename: "quote.txt",
          excerpt_ids: ["E1"],
          truncated: false,
        },
      ],
      omitted_documents: [],
      note: "Used 1 document and 1 excerpt.",
      signature: "sig-1",
      limits: {},
    },
    citation_validation: {
      checked: 1,
      valid: 1,
      invalid: 0,
      invalid_ids: [],
      note: "Citation ids are checked for existence only.",
    },
    interpretation_note: "Recommendations are model interpretation.",
    ...extra,
  };
}

function metadataOnlyAnalysis() {
  return groundedAnalysis({
    evidence_supported_findings: [],
    assumptions: ["No documents were supplied"],
    conflicting_evidence: [],
    missing_information: ["Vendor pricing"],
    insufficient_evidence: true,
    evidence: {
      mode: "metadata_only",
      documents: [],
      omitted_documents: [],
      note: "No supporting documents were supplied; this analysis uses decision metadata only.",
      signature: "sig-empty",
      limits: {},
    },
    citation_validation: { checked: 0, valid: 0, invalid: 0, invalid_ids: [], note: "" },
  });
}

function wireApi({ decision, attachments = [] }) {
  api.get.mockImplementation((url) => {
    if (url === `/decisions/${DID}`) return Promise.resolve({ data: decision });
    if (url === `/decisions/${DID}/comments`) return Promise.resolve({ data: [] });
    if (url === `/decisions/${DID}/activity`) return Promise.resolve({ data: [] });
    if (url === `/decisions/${DID}/attachments`) return Promise.resolve({ data: attachments });
    return Promise.resolve({ data: [] });
  });
}

async function renderDetail() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      React.createElement(
        MemoryRouter,
        { initialEntries: [`/decisions/${DID}`] },
        React.createElement(
          Routes,
          null,
          React.createElement(Route, {
            path: "/decisions/:id",
            element: React.createElement(DecisionDetail, null),
          }),
        ),
      ),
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

function click(element) {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function text(container) {
  return container.textContent || "";
}

describe("evidence-grounded analysis rendering", () => {
  test("shows the grounding banner and cited findings with expandable sources", async () => {
    wireApi({ decision: decisionWith(groundedAnalysis()) });
    const { container } = await renderDetail();

    expect(container.querySelector('[data-testid="analysis-grounding"]').textContent).toContain(
      "Used 1 document and 1 excerpt",
    );
    expect(text(container)).toContain("The vendor quoted 120k");
    expect(container.querySelector('[data-testid="analysis-finding-cited-0"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="excerpt-E1"]')).toBeNull();

    click(container.querySelector('[data-testid="citation-E1"]'));
    await flush();

    const excerpt = container.querySelector('[data-testid="excerpt-E1"]');
    expect(excerpt).not.toBeNull();
    expect(excerpt.textContent).toContain("The vendor quoted 120k.");
    expect(excerpt.textContent).toContain("quote.txt");
    // Existing analysis sections survive the change.
    expect(container.querySelector('[data-testid="analysis-recommendation"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="analysis-pros"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="analysis-risks"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="analysis-next_steps"]')).not.toBeNull();
  });

  test("metadata-only analysis is labelled and says the evidence was insufficient", async () => {
    wireApi({ decision: decisionWith(metadataOnlyAnalysis()) });
    const { container } = await renderDetail();

    expect(container.querySelector('[data-testid="analysis-metadata-only"]').textContent).toContain(
      "Decision metadata only",
    );
    expect(container.querySelector('[data-testid="analysis-grounding"]')).toBeNull();
    expect(container.querySelector('[data-testid="analysis-insufficient"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="analysis-missing"]')).not.toBeNull();
  });

  test("a legacy analysis without evidence metadata is reported as pre-grounding", async () => {
    const legacy = {
      executive_summary: "Old summary",
      recommendation: "Old recommendation",
      pros: [],
      cons: [],
      risks: [],
      next_steps: [],
    };
    wireApi({ decision: decisionWith(legacy) });
    const { container } = await renderDetail();

    expect(container.querySelector('[data-testid="analysis-grounding-legacy"]')).not.toBeNull();
    expect(text(container)).toContain("Old summary");
  });

  test("unsupported claims are marked for review, not presented as cited", async () => {
    const analysis = groundedAnalysis({
      evidence_supported_findings: [
        { claim: "The vendor quoted 120k", support: "cited", citations: [citation()] },
        {
          claim: "The vendor is ISO 27001 certified",
          support: "unsupported",
          citations: [],
        },
      ],
      unsupported_claims: ["The vendor is ISO 27001 certified"],
    });
    wireApi({ decision: decisionWith(analysis) });
    const { container } = await renderDetail();

    expect(container.querySelector('[data-testid="analysis-finding-unsupported-1"]')).not.toBeNull();
    expect(text(container)).toContain("needs verification");
    expect(text(container)).toContain("The vendor is ISO 27001 certified");
  });

  test("conflicting evidence, omitted documents and rejected citations are all surfaced", async () => {
    const analysis = groundedAnalysis({
      conflicting_evidence: [
        {
          topic: "Price",
          description: "Two quotes disagree.",
          citations: [citation("E1"), citation("E2", "other.txt", "The other quote is 90k.")],
        },
      ],
      evidence: {
        ...groundedAnalysis().evidence,
        omitted_documents: [
          { attachment_id: "a9", filename: "scan.pdf", reason: "empty" },
          { attachment_id: "a8", filename: "extra.txt", reason: "document_limit" },
        ],
      },
      citation_validation: {
        checked: 3,
        valid: 2,
        invalid: 1,
        invalid_ids: ["E99"],
        note: "Checked for existence only.",
      },
    });
    wireApi({ decision: decisionWith(analysis) });
    const { container } = await renderDetail();

    expect(container.querySelector('[data-testid="analysis-conflicts"]')).not.toBeNull();
    expect(text(container)).toContain("Two quotes disagree.");
    expect(container.querySelector('[data-testid="analysis-omitted"]').textContent).toContain(
      "scan.pdf",
    );
    expect(container.querySelector('[data-testid="analysis-omitted"]').textContent).toContain(
      "no readable text could be extracted",
    );
    expect(
      container.querySelector('[data-testid="analysis-invalid-citations"]').textContent,
    ).toContain("1 citation identifier");
    expect(container.querySelector('[data-testid="analysis-assumptions"]')).not.toBeNull();
  });

  test("a stale analysis is flagged and re-analysis clears the flag", async () => {
    wireApi({ decision: decisionWith(groundedAnalysis(), { ai_analysis_stale: true }) });
    const { container } = await renderDetail();

    expect(container.querySelector('[data-testid="analysis-stale"]')).not.toBeNull();
    api.post.mockResolvedValue({
      data: {
        ai_analysis: groundedAnalysis(),
        ai_analysis_at: ISO,
        ai_analysis_stale: false,
      },
    });

    click(container.querySelector('[data-testid="analysis-stale-reanalyse"]'));
    await flush();

    // The request carries an idempotency key so a retry after a dropped response resumes
    // the same server-side run instead of spending a second provider call.
    expect(api.post).toHaveBeenCalledWith(
      `/decisions/${DID}/analyse`,
      expect.objectContaining({ request_id: expect.any(String) }),
    );
    expect(container.querySelector('[data-testid="analysis-stale"]')).toBeNull();
    expect(container.querySelector('[data-testid="analysis-grounding"]')).not.toBeNull();
  });

  test("an analysis failure does not replace the saved analysis", async () => {
    wireApi({ decision: decisionWith(groundedAnalysis()) });
    const { container } = await renderDetail();
    api.post.mockRejectedValue({
      response: { status: 503, data: { detail: { message: "The AI service could not be reached." } } },
    });

    click(container.querySelector('[data-testid="analyse-btn"]'));
    await flush();

    expect(container.querySelector('[data-testid="analysis-error"]').textContent).toContain(
      "could not be reached",
    );
    // The previously saved, evidence-grounded analysis is still on screen.
    expect(container.querySelector('[data-testid="analysis-grounding"]')).not.toBeNull();
    expect(text(container)).toContain("The vendor quoted 120k");
  });
});
