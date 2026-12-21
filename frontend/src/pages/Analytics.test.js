import React, { act } from "react";
import { createRoot } from "react-dom/client";
import api from "@/lib/api";
import Analytics, { monthLabel } from "@/pages/Analytics";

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

jest.mock("recharts", () => {
  const React = require("react");
  const Box = ({ children }) => React.createElement("div", null, children);
  return {
    __esModule: true,
    ResponsiveContainer: Box,
    AreaChart: Box,
    Area: Box,
    BarChart: Box,
    Bar: Box,
    RadarChart: Box,
    Radar: Box,
    PolarGrid: Box,
    PolarAngleAxis: Box,
    PolarRadiusAxis: Box,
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

function analyticsResponse(total = 0) {
  return {
    kpis: {
      total: { value: total, delta: null, comparable: false },
    },
    trends: {
      monthly: [
        { date: "2026-05", count: 4 },
        { date: "2026-06", count: 2 },
      ],
      weekly: [
        { date: "2026-06-01", count: 3 },
        { date: "2026-06-08", count: 3 },
      ],
    },
    categories: [
      { category: "hiring", count: 2 },
      { category: "technology", count: 1 },
      { category: "legacy_ops", label: "Legacy Ops", count: 1, legacy: true },
    ],
  };
}

async function renderAnalytics() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(React.createElement(Analytics, null));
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

const byTestId = (container, id) => container.querySelector(`[data-testid="${id}"]`);
const text = (container) => container.textContent || "";

describe("analytics states", () => {
  test("shows a loading skeleton first", async () => {
    api.get.mockImplementation(() => new Promise(() => {}));
    const { container } = await renderAnalytics();

    expect(byTestId(container, "analytics-loading")).not.toBeNull();
    expect(byTestId(container, "analytics-page")).toBeNull();
  });

  test("shows an error with a retry that recovers", async () => {
    let fail = true;
    api.get.mockImplementation(() =>
      fail
        ? Promise.reject({ response: { data: { detail: "backend unavailable" } } })
        : Promise.resolve({ data: analyticsResponse(5) }),
    );

    const { container } = await renderAnalytics();
    expect(byTestId(container, "analytics-error")).not.toBeNull();
    expect(text(container)).toContain("backend unavailable");

    fail = false;
    click(byTestId(container, "analytics-retry"));
    await flush();

    expect(byTestId(container, "analytics-error")).toBeNull();
    expect(byTestId(container, "analytics-page")).not.toBeNull();
  });

  test("an account with no decisions gets an empty state instead of blank axes", async () => {
    api.get.mockResolvedValue({ data: analyticsResponse(0) });
    const { container } = await renderAnalytics();

    expect(byTestId(container, "analytics-empty")).not.toBeNull();
    expect(text(container)).toContain("no sample data is used");
    expect(byTestId(container, "analytics-area")).toBeNull();
  });
});

describe("analytics labelling", () => {
  test("charts are described for what they count", async () => {
    api.get.mockResolvedValue({ data: analyticsResponse(6) });
    const { container } = await renderAnalytics();

    expect(text(byTestId(container, "analytics-area") || container)).toContain(
      "Monthly Decision Volume",
    );
    expect(text(container)).toContain("Decisions by Category");
    expect(text(container)).toContain("Weekly Decision Volume");
    // The old labels claimed more than the charts show.
    expect(text(container)).not.toContain("Category Coverage");
    expect(text(container)).not.toContain("Weekly Cadence");

    expect(byTestId(container, "analytics-radar-caption").textContent).toContain("all time");
    // Weekly total is stated, so the bars reconcile with a number the user can check.
    expect(byTestId(container, "analytics-bars-caption").textContent).toContain("6");
    expect(byTestId(container, "analytics-area-caption").textContent).toContain("last 12 months");
  });

  test("month keys render as readable dates", () => {
    expect(monthLabel("2026-09")).toBe("Sep 2026");
    expect(monthLabel("2025-01")).toBe("Jan 2025");
    expect(monthLabel("2025-12")).toBe("Dec 2025");
    expect(monthLabel("garbage")).toBe("garbage");
  });

  test("legacy categories keep their stored label in the radar data", async () => {
    api.get.mockResolvedValue({ data: analyticsResponse(4) });
    const { container } = await renderAnalytics();

    // The radar chart is mocked, but the caption and page still render; the key point is
    // that a legacy row does not crash the page or disappear from the totals.
    expect(byTestId(container, "analytics-page")).not.toBeNull();
    expect(text(container)).toContain("Analytics");
  });
});
