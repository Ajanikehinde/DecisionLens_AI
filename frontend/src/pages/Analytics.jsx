import React, { useCallback, useEffect, useState } from "react";
import {
  AreaChart,
  Area,
  BarChart,
  Bar,
  RadarChart,
  PolarGrid,
  PolarAngleAxis,
  PolarRadiusAxis,
  Radar,
  ResponsiveContainer,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from "recharts";
import { AlertTriangle, Sparkles } from "lucide-react";
import api, { formatApiError } from "@/lib/api";

const CATEGORY_LABEL = {
  business_strategy: "Strategy",
  hiring: "Hiring",
  investment: "Investment",
  operations: "Operations",
  marketing: "Marketing",
  technology: "Technology",
};

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** "2026-09" -> "Sep 2026", so the axis reads as a date rather than a database key. */
export function monthLabel(key) {
  const [year, month] = String(key || "").split("-");
  const index = Number(month) - 1;
  if (!year || Number.isNaN(index) || index < 0 || index > 11) return String(key || "");
  return `${MONTHS[index]} ${year}`;
}

function fmtCount(value) {
  return typeof value === "number" ? value.toLocaleString("en-US") : "—";
}

export default function Analytics() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await api.get("/dashboard/summary");
      setData(r.data);
    } catch (e) {
      setError(`Could not load analytics: ${formatApiError(e.response?.data?.detail)}`);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (!data && !error) {
    return (
      <div className="space-y-6" data-testid="analytics-loading">
        <div className="skeleton h-8 w-48" />
        <div className="skeleton h-80" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-6" data-testid="analytics-error">
        <div
          role="alert"
          className="card p-4 border-rose-500/30 bg-rose-500/5 flex items-start gap-3"
        >
          <AlertTriangle size={16} className="text-rose-400 mt-0.5 shrink-0" />
          <div className="flex-1">
            <p className="text-sm text-rose-200">{error}</p>
            <button onClick={load} className="btn btn-secondary mt-2" data-testid="analytics-retry">
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  const total = data.kpis?.total?.value ?? 0;
  const isEmpty = total === 0;
  const monthly = (data.trends?.monthly || []).map((d) => ({ ...d, label: monthLabel(d.date) }));
  const weekly = data.trends?.weekly || [];
  const radar = (data.categories || []).map((c) => ({
    category: c.label || CATEGORY_LABEL[c.category] || c.category,
    value: c.count,
  }));

  if (isEmpty) {
    return (
      <div className="space-y-6" data-testid="analytics-page">
        <div>
          <div className="label-eyebrow">Deep Dive</div>
          <h1 className="font-sora text-3xl font-semibold mt-1">Analytics</h1>
        </div>
        <div className="card p-10 text-center" data-testid="analytics-empty">
          <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-500/10 text-violet-300">
            <Sparkles size={22} aria-hidden="true" />
          </div>
          <h2 className="font-sora text-xl font-semibold">Nothing to chart yet</h2>
          <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-400">
            These charts are built from your saved decisions. Once you create decisions,
            the volume and category breakdowns appear here — no sample data is used.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="analytics-page">
      <div>
        <div className="label-eyebrow">Deep Dive</div>
        <h1 className="font-sora text-3xl font-semibold mt-1">Analytics</h1>
        <p className="mt-2 max-w-2xl text-xs leading-relaxed text-slate-500">
          Counts come from your saved decisions. The current month and week are still in
          progress, so their final bucket is partial.
        </p>
      </div>

      <div className="card p-6" data-testid="analytics-area">
        <div className="font-sora text-lg font-semibold mb-4">Monthly Decision Volume</div>
        <ResponsiveContainer width="100%" height={280}>
          <AreaChart data={monthly}>
            <defs>
              <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#8b5cf6" stopOpacity={0.5} />
                <stop offset="100%" stopColor="#8b5cf6" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid stroke="rgba(255,255,255,0.04)" vertical={false} />
            <XAxis dataKey="label" stroke="#475569" tick={{ fontSize: 10, fill: "#64748b" }} tickLine={false} axisLine={false} />
            <YAxis stroke="#475569" tick={{ fontSize: 10, fill: "#64748b" }} tickLine={false} axisLine={false} width={32} allowDecimals={false} />
            <Tooltip
              contentStyle={{
                background: "rgba(15,23,42,0.92)",
                border: "1px solid rgba(139,92,246,0.3)",
                borderRadius: 10,
                fontFamily: "JetBrains Mono",
                fontSize: 11,
              }}
            />
            <Area type="monotone" dataKey="count" stroke="#a78bfa" strokeWidth={2} fill="url(#areaGrad)" />
          </AreaChart>
        </ResponsiveContainer>
        <p className="mt-3 text-[11px] text-slate-500" data-testid="analytics-area-caption">
          Decisions created per calendar month, last 12 months · UTC (current month to date).
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="card p-6" data-testid="analytics-radar">
          <div className="font-sora text-lg font-semibold mb-4">Decisions by Category</div>
          <ResponsiveContainer width="100%" height={300}>
            <RadarChart data={radar}>
              <PolarGrid stroke="rgba(255,255,255,0.08)" />
              <PolarAngleAxis dataKey="category" tick={{ fill: "#94a3b8", fontSize: 11 }} />
              <PolarRadiusAxis tick={{ fill: "#64748b", fontSize: 10 }} stroke="rgba(255,255,255,0.06)" allowDecimals={false} />
              <Radar dataKey="value" stroke="#3b82f6" fill="#3b82f6" fillOpacity={0.35} />
              <Tooltip
                contentStyle={{
                  background: "rgba(15,23,42,0.92)",
                  border: "1px solid rgba(59,130,246,0.3)",
                  borderRadius: 10,
                  fontSize: 11,
                }}
              />
            </RadarChart>
          </ResponsiveContainer>
          <p className="mt-3 text-[11px] text-slate-500" data-testid="analytics-radar-caption">
            How many saved decisions you have in each category, all time. This is a count —
            not a coverage or quality score.
          </p>
        </div>

        <div className="card p-6" data-testid="analytics-bars">
          <div className="font-sora text-lg font-semibold mb-4">Weekly Decision Volume</div>
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={weekly}>
              <CartesianGrid stroke="rgba(255,255,255,0.04)" vertical={false} />
              <XAxis dataKey="date" stroke="#475569" tick={{ fontSize: 9, fill: "#64748b" }} tickLine={false} axisLine={false} />
              <YAxis stroke="#475569" tick={{ fontSize: 10, fill: "#64748b" }} tickLine={false} axisLine={false} width={28} allowDecimals={false} />
              <Tooltip
                contentStyle={{
                  background: "rgba(15,23,42,0.92)",
                  border: "1px solid rgba(20,184,166,0.3)",
                  borderRadius: 10,
                  fontFamily: "JetBrains Mono",
                  fontSize: 11,
                }}
              />
              <Bar dataKey="count" fill="#14b8a6" radius={[4, 4, 0, 0]} maxBarSize={28} />
            </BarChart>
          </ResponsiveContainer>
          <p className="mt-3 text-[11px] text-slate-500" data-testid="analytics-bars-caption">
            Decisions created per Monday-aligned week, last 12 weeks · UTC (current week
            partial). Total for the period: {fmtCount(weekly.reduce((sum, w) => sum + (w.count || 0), 0))}.
          </p>
        </div>
      </div>
    </div>
  );
}
