import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import api from "@/lib/api";
import Dashboard from "@/pages/Dashboard";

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

// The charts are not what these tests are about, and jsdom has no layout to measure.
jest.mock("recharts", () => {
  const React = require("react");
  const Box = ({ children }) => React.createElement("div", null, children);
  return {
    __esModule: true,
    ResponsiveContainer: Box,
    LineChart: Box,
    Line: Box,
    BarChart: Box,
    Bar: Box,
    PieChart: Box,
    Pie: Box,
    Cell: Box,
    XAxis: Box,
    YAxis: Box,
    Tooltip: Box,
    CartesianGrid: Box,
  };
});

let mounted = [];

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  api.get.mockReset();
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

function zeroSeries(length, keys) {
  return Array.from({ length }, (_, i) => ({
    ...keys(i),
    count: 0,
  }));
}

function summaryResponse(overrides = {}) {
  const kpis = {
    total: {
      value: 0,
      delta: null,
      previous: 0,
      comparable: false,
      basis: null,
      note: "New decisions in the last 30 complete days vs the 30 before (UTC).",
    },
    active: { value: 0, delta: null, previous: null, comparable: false, basis: null, note: "snapshot" },
    completed: { value: 0, delta: null, previous: null, comparable: false, basis: null, note: "snapshot" },
    review: { value: 0, delta: null, previous: null, comparable: false, basis: null, note: "snapshot" },
    confidence: {
      value: null,
      delta: null,
      previous: null,
      comparable: false,
      basis: null,
      note: "Arithmetic mean of 0 user-entered confidence values. Not an AI probability.",
    },
  };
  return {
    kpis,
    comparison: {
      period_days: 30,
      timezone: "UTC",
      current: { start: "2026-05-16", end: "2026-06-14" },
      previous: { start: "2026-04-16", end: "2026-05-15" },
      note: "Deltas compare complete UTC calendar days.",
    },
    health: {
      score: null,
      composite: false,
      label: "Decision hygiene",
      coverage: null,
      components: [
        {
          key: "analysis_coverage",
          label: "Analysis coverage",
          value: null,
          display: "—",
          detail: "0 of 0 decisions have an AI analysis",
          kind: "observed_ratio",
          observed: 0,
          possible: 0,
        },
        {
          key: "evidence_coverage",
          label: "Evidence coverage",
          value: null,
          display: "—",
          detail: "0 of 0 decisions have a supporting document",
          kind: "observed_ratio",
          observed: 0,
          possible: 0,
        },
        {
          key: "high_risk_open",
          label: "High-risk open",
          value: 0,
          display: "0",
          detail: "Active or in review with high/critical risk",
          kind: "observed_count",
          observed: 0,
          possible: null,
        },
        {
          key: "overdue",
          label: "Overdue",
          value: 0,
          display: "0",
          detail: "Not completed and past the deadline you entered",
          kind: "observed_count",
          observed: 0,
          possible: null,
        },
      ],
      note: "Observed counts and ratios only. No composite health score is calculated.",
    },
    trends: {
      daily: zeroSeries(30, (i) => ({ date: `day-${i}` })),
      weekly: zeroSeries(12, (i) => ({ date: `week-${i}` })),
      monthly: zeroSeries(12, (i) => ({ date: `month-${i}` })),
    },
    trends_meta: {
      timezone: "UTC",
      daily: { days: 30, includes_today: true, note: "Last 30 days including today; today is partial." },
      weekly: {
        weeks: 12,
        week_starts_on: "monday",
        includes_current_week: true,
        note: "Last 12 Monday-aligned weeks; the current week is partial.",
      },
      monthly: {
        months: 12,
        includes_current_month: true,
        note: "Last 12 calendar months; the current month is to date.",
      },
    },
    status_distribution: [
      { status: "draft", count: 0 },
      { status: "active", count: 0 },
      { status: "review", count: 0 },
      { status: "complete", count: 0 },
    ],
    categories: [
      { category: "business_strategy", count: 0 },
      { category: "hiring", count: 0 },
      { category: "investment", count: 0 },
      { category: "operations", count: 0 },
      { category: "marketing", count: 0 },
      { category: "technology", count: 0 },
    ],
    risk_distribution: [
      { risk: "low", count: 0 },
      { risk: "medium", count: 0 },
      { risk: "high", count: 0 },
      { risk: "critical", count: 0 },
    ],
    recent_decisions: [],
    generated_at: "2026-06-15T12:00:00+00:00",
    ...overrides,
  };
}

function wire(summary = summaryResponse(), recs = []) {
  api.get.mockImplementation((url) => {
    if (url === "/dashboard/summary") return Promise.resolve({ data: summary });
    if (url === "/recommendations") return Promise.resolve({ data: recs });
    return Promise.resolve({ data: [] });
  });
}

async function renderDashboard() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      React.createElement(MemoryRouter, null, React.createElement(Dashboard, null)),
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

const text = (container) => container.textContent || "";
const byTestId = (container, id) => container.querySelector(`[data-testid="${id}"]`);

describe("dashboard states", () => {
  test("shows a loading skeleton until the summary resolves", async () => {
    api.get.mockImplementation(() => new Promise(() => {}));
    const { container } = await renderDashboard();

    expect(byTestId(container, "dashboard-loading")).not.toBeNull();
    expect(byTestId(container, "dashboard-page")).toBeNull();
  });

  test("shows an error with a retry that recovers", async () => {
    let fail = true;
    api.get.mockImplementation((url) => {
      if (fail) {
        return Promise.reject({ response: { data: { detail: "backend unavailable" } } });
      }
      if (url === "/dashboard/summary") return Promise.resolve({ data: summaryResponse() });
      return Promise.resolve({ data: [] });
    });

    const { container } = await renderDashboard();
    expect(byTestId(container, "dashboard-error")).not.toBeNull();
    expect(text(container)).toContain("backend unavailable");

    fail = false;
    click(byTestId(container, "dashboard-retry"));
    await flush();

    expect(byTestId(container, "dashboard-error")).toBeNull();
    expect(byTestId(container, "dashboard-page")).not.toBeNull();
  });

  test("an empty account gets an honest empty state, not zeros dressed as performance", async () => {
    wire(summaryResponse());
    const { container } = await renderDashboard();

    expect(byTestId(container, "dashboard-empty")).not.toBeNull();
    expect(text(container)).toContain("nothing on this page is simulated");
    expect(byTestId(container, "health-card")).toBeNull();
    // No fabricated growth: every card shows an em dash for its delta.
    ["total", "active", "completed", "review", "confidence"].forEach((key) => {
      expect(byTestId(container, `kpi-${key}-delta`).textContent).toContain("—");
    });
  });
});

describe("dashboard KPIs", () => {
  const populated = () => {
    const base = summaryResponse();
    return {
      ...base,
      kpis: {
        ...base.kpis,
        total: {
          ...base.kpis.total,
          value: 7,
          delta: 40,
          previous: 5,
          comparable: true,
          basis: "decisions_created",
        },
        active: { ...base.kpis.active, value: 3 },
        completed: { ...base.kpis.completed, value: 2 },
        review: { ...base.kpis.review, value: 1 },
        confidence: { ...base.kpis.confidence, value: 72.5, delta: null },
      },
      health: { ...base.health, coverage: 43 },
      recent_decisions: [
        {
          id: "d1",
          title: "Vendor selection",
          status: "active",
          confidence: 60,
          created_at: "2026-06-10T10:00:00+00:00",
        },
        {
          id: "d2",
          title: "Legacy record",
          status: "review",
          confidence: null,
          created_at: "2026-05-01T10:00:00+00:00",
        },
      ],
    };
  };

  test("renders all five KPIs, including review and the confidence mean", async () => {
    wire(populated());
    const { container } = await renderDashboard();

    expect(byTestId(container, "kpi-total").textContent).toContain("7");
    expect(byTestId(container, "kpi-active").textContent).toContain("3");
    expect(byTestId(container, "kpi-completed").textContent).toContain("2");
    expect(byTestId(container, "kpi-review").textContent).toContain("1");
    expect(byTestId(container, "kpi-confidence").textContent).toContain("72.5");
    expect(text(byTestId(container, "kpi-confidence"))).toContain("%");
    expect(text(byTestId(container, "kpi-confidence"))).toContain("not an AI probability");
  });

  test("shows a delta only when the backend says the periods are comparable", async () => {
    const data = populated();
    wire(data);
    const { container } = await renderDashboard();

    // Total: current 7 vs previous 5 -> +40% from real cohorts.
    expect(byTestId(container, "kpi-total-delta").textContent).toContain("+40%");
    // Snapshot counts and a null confidence delta must stay an em dash.
    expect(byTestId(container, "kpi-active-delta").textContent).toContain("—");
    expect(byTestId(container, "kpi-review-delta").textContent).toContain("—");
    expect(byTestId(container, "kpi-confidence-delta").textContent).toContain("—");
    // The reporting window is stated in plain language.
    expect(text(byTestId(container, "comparison-period"))).toContain("2026-05-16");
    expect(text(byTestId(container, "comparison-period"))).toContain("2026-04-16");
  });

  test("renders a malformed recent confidence as an em dash rather than a low score", async () => {
    wire(populated());
    const { container } = await renderDashboard();

    const rows = Array.from(container.querySelectorAll("tbody tr"));
    const legacy = rows.find((row) => (row.textContent || "").includes("Legacy record"));
    expect(legacy).toBeTruthy();
    const cells = legacy.querySelectorAll("td");
    expect(cells[cells.length - 1].textContent).toContain("—");
    const normal = rows.find((row) => (row.textContent || "").includes("Vendor selection"));
    expect(normal.querySelectorAll("td")[2].textContent).toContain("60%");
  });
});

describe("dashboard honesty labels", () => {
  test("the health panel is an observed-component panel with no composite score", async () => {
    const data = summaryResponse();
    const base = data.health;
    wire({
      ...data,
      kpis: { ...data.kpis, total: { ...data.kpis.total, value: 4 } },
      health: { ...base, coverage: 50 },
    });
    const { container } = await renderDashboard();

    expect(text(byTestId(container, "health-card"))).toContain("Decision hygiene");
    expect(text(byTestId(container, "health-card"))).toContain("Observed");
    expect(byTestId(container, "health-score").textContent).toContain("50");
    expect(text(byTestId(container, "health-card"))).toContain("% analysed");
    expect(byTestId(container, "health-note").textContent).toContain("No composite health score");
    // Components are the four observed indicators, not invented factors.
    expect(byTestId(container, "health-component-analysis_coverage")).not.toBeNull();
    expect(byTestId(container, "health-component-evidence_coverage")).not.toBeNull();
    expect(byTestId(container, "health-component-high_risk_open")).not.toBeNull();
    expect(byTestId(container, "health-component-overdue")).not.toBeNull();
    expect(text(container).toLowerCase()).not.toContain("stakeholder alignment");
  });

  test("recommendations are labelled as rule-based, not AI insights", async () => {
    wire(
      {
        ...summaryResponse(),
        kpis: { ...summaryResponse().kpis, total: { ...summaryResponse().kpis.total, value: 1 } },
      },
      [{ id: "r1", title: "Review overdue decisions", body: "Two are overdue.", severity: "warning", icon: "alert-triangle" }],
    );
    const { container } = await renderDashboard();

    expect(text(byTestId(container, "recommendations-card"))).toContain("Rule-based signals");
    expect(byTestId(container, "recs-disclaimer").textContent).toContain("not by the AI model");
    expect(text(container)).not.toContain("AI Insights");
    expect(byTestId(container, "rec-0")).not.toBeNull();
  });

  test("an empty recommendation list says so instead of rendering nothing", async () => {
    const data = summaryResponse();
    wire({ ...data, kpis: { ...data.kpis, total: { ...data.kpis.total, value: 2 } } }, []);
    const { container } = await renderDashboard();

    expect(byTestId(container, "recs-empty")).not.toBeNull();
  });
});
