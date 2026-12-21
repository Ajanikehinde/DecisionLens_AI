import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  LineChart,
  Line,
  BarChart,
  Bar,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import {
  TrendingUp,
  TrendingDown,
  ArrowUpRight,
  Lightbulb,
  ShieldAlert,
  AlertTriangle,
  Users,
  Target,
  Activity,
  Minus,
  Sparkles,
} from "lucide-react";
import api, { formatApiError } from "@/lib/api";
import { Link, useNavigate } from "react-router-dom";

const CATEGORY_LABEL = {
  business_strategy: "Strategy",
  hiring: "Hiring",
  investment: "Investment",
  operations: "Operations",
  marketing: "Marketing",
  technology: "Technology",
};

const RISK_COLORS = {
  low: "#10b981",
  medium: "#f59e0b",
  high: "#f97316",
  critical: "#ef4444",
};

const RISK_LABEL = {
  low: "Low Risk",
  medium: "Medium Risk",
  high: "High Risk",
  critical: "Critical Risk",
};

const ICONS = {
  "alert-triangle": AlertTriangle,
  "shield-alert": ShieldAlert,
  users: Users,
  target: Target,
  activity: Activity,
  lightbulb: Lightbulb,
};

function formatDelta(delta) {
  if (typeof delta !== "number") return null;
  const rounded = Number.isInteger(delta) ? delta : delta.toFixed(1);
  return `${delta > 0 ? "+" : ""}${rounded}%`;
}

/**
 * KPI card with an explicit provenance line.
 *
 * A delta is shown only when the backend says the two periods are comparable. When they
 * are not, the card renders an em dash and the reason, instead of a green up-arrow that
 * would imply growth the data does not support.
 */
function KpiCard({ label, value, suffix, delta, comparable, hint, definition, testid }) {
  const hasValue = typeof value === "number";
  const showDelta = comparable === true && typeof delta === "number";
  const tone = !showDelta
    ? "text-slate-500"
    : delta > 0
    ? "text-emerald-400"
    : delta < 0
    ? "text-rose-400"
    : "text-slate-400";
  const ToneIcon = !showDelta ? Minus : delta >= 0 ? TrendingUp : TrendingDown;

  return (
    <div className="card p-5" data-testid={testid} title={definition}>
      <div className="flex items-start justify-between gap-2">
        <div className="label-eyebrow">{label}</div>
        <div
          className={`flex items-center gap-1 text-[11px] font-mono ${tone}`}
          data-testid={`${testid}-delta`}
          aria-label={
            showDelta
              ? `Change versus the previous period: ${formatDelta(delta)}`
              : "No comparable previous period"
          }
        >
          <ToneIcon size={12} aria-hidden="true" />
          {showDelta ? formatDelta(delta) : "—"}
        </div>
      </div>
      <div className="metric-num text-4xl mt-2">
        {hasValue ? value : "—"}
        {suffix && hasValue && <span className="text-xl text-slate-500 ml-0.5">{suffix}</span>}
      </div>
      <p className="mt-2 text-[11px] leading-snug text-slate-500">{hint}</p>
    </div>
  );
}

function HealthRing({ percent }) {
  const radius = 56;
  const circ = 2 * Math.PI * radius;
  const has = typeof percent === "number";
  const pct = has ? Math.max(0, Math.min(100, percent)) : 0;
  const dash = (pct / 100) * circ;
  return (
    <div
      className="relative w-[140px] h-[140px] flex items-center justify-center"
      role="img"
      aria-label={
        has
          ? `${percent}% of decisions have an AI analysis`
          : "No decisions yet, so coverage cannot be calculated"
      }
    >
      <svg width="140" height="140" className="-rotate-90">
        <defs>
          <linearGradient id="ringGrad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="#a78bfa" />
            <stop offset="100%" stopColor="#60a5fa" />
          </linearGradient>
        </defs>
        <circle cx="70" cy="70" r={radius} stroke="rgba(255,255,255,0.06)" strokeWidth="10" fill="none" />
        <circle
          cx="70"
          cy="70"
          r={radius}
          stroke="url(#ringGrad)"
          strokeWidth="10"
          fill="none"
          strokeLinecap="round"
          strokeDasharray={`${dash} ${circ}`}
          style={{ filter: "drop-shadow(0 0 12px rgba(139,92,246,0.55))" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <div className="metric-num text-4xl leading-none" data-testid="health-score">
          {has ? percent : "—"}
        </div>
        <div className="font-mono text-[10px] tracking-widest uppercase text-slate-500 mt-1">
          {has ? "% analysed" : "no data"}
        </div>
      </div>
    </div>
  );
}

function StatusPill({ status }) {
  const cls =
    {
      active: "pill pill-active",
      complete: "pill pill-complete",
      review: "pill pill-review",
      draft: "pill pill-draft",
    }[status] || "pill pill-draft";
  return <span className={cls}>{status}</span>;
}

/**
 * Row click -> open the decision. Ignores clicks that started on a link or button so
 * the title link (and the row-level delete button) keep their own behaviour.
 */
function openRow(e, id, navigate) {
  if (e.target.closest("a, button")) return;
  navigate(`/decisions/${id}`);
}

const KPI_DEFINITION = {
  total: "Every saved decision, all statuses.",
  active: "Decisions whose status is Active. Draft, In review and Complete are excluded.",
  completed: "Decisions whose status is Complete.",
  review: "Decisions whose status is In review.",
  confidence:
    "Arithmetic mean of the confidence values you entered (0–100). This is a user assessment, not an AI probability.",
};

const TREND_CAPTION = {
  daily: "Last 30 days including today · UTC (today is partial)",
  weekly: "Last 12 weeks, Monday start · UTC (current week is partial)",
  monthly: "Last 12 months · UTC (current month to date)",
};

function DashboardEmpty() {
  return (
    <div className="card p-10 text-center" data-testid="dashboard-empty">
      <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-500/10 text-violet-300">
        <Sparkles size={22} aria-hidden="true" />
      </div>
      <h2 className="font-sora text-xl font-semibold">No decisions yet</h2>
      <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-slate-400">
        Your dashboard only reports decisions you save. Create one to see real counts,
        confidence and trends — nothing on this page is simulated.
      </p>
      <Link
        to="/decisions/new"
        className="btn btn-primary mt-5 inline-flex"
        data-testid="dashboard-empty-cta"
      >
        Create your first decision
      </Link>
    </div>
  );
}

export default function Dashboard() {
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [recs, setRecs] = useState([]);
  const [error, setError] = useState(null);
  const [trendMode, setTrendMode] = useState("daily");

  const load = useCallback(async () => {
    setError(null);
    try {
      const [summary, recommendations] = await Promise.all([
        api.get("/dashboard/summary"),
        api.get("/recommendations"),
      ]);
      setData(summary.data);
      setRecs(recommendations.data);
    } catch (e) {
      setError(`Could not load your dashboard: ${formatApiError(e.response?.data?.detail)}`);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const trendSeries = useMemo(() => {
    if (!data) return [];
    return data.trends[trendMode].map((d) => ({ ...d, label: d.date }));
  }, [data, trendMode]);

  if (!data && !error) {
    return (
      <div className="space-y-6" data-testid="dashboard-loading">
        <div className="skeleton h-7 w-64" />
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="skeleton h-28" />
          ))}
        </div>
        <div className="skeleton h-72" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-6" data-testid="dashboard-error">
        <div
          role="alert"
          className="card p-4 border-rose-500/30 bg-rose-500/5 flex items-start gap-3"
        >
          <AlertTriangle size={16} className="text-rose-400 mt-0.5 shrink-0" />
          <div className="flex-1">
            <p className="text-sm text-rose-200">{error}</p>
            <button onClick={load} className="btn btn-secondary mt-2" data-testid="dashboard-retry">
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  const k = data.kpis;
  const health = data.health || {};
  const comparison = data.comparison;
  const isEmpty = (k.total?.value || 0) === 0;
  const trendCaption = data.trends_meta?.[trendMode]?.note || TREND_CAPTION[trendMode];

  return (
    <div className="space-y-6" data-testid="dashboard-page">
      {/* Header */}
      <div className="flex items-end justify-between">
        <div>
          <div className="label-eyebrow">Decision Cockpit</div>
          <h1 className="font-sora text-3xl font-semibold mt-1">Dashboard</h1>
        </div>
        <Link to="/decisions/new" className="btn btn-primary" data-testid="cta-new-decision">
          + New Decision
        </Link>
      </div>

      {/* KPI Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
        <KpiCard
          label="Total Decisions"
          value={k.total.value}
          delta={k.total.delta}
          comparable={k.total.comparable}
          hint={
            k.total.comparable
              ? "New in the last 30 days vs the 30 before"
              : "No prior-period decisions to compare"
          }
          definition={KPI_DEFINITION.total}
          testid="kpi-total"
        />
        <KpiCard
          label="Active"
          value={k.active.value}
          delta={k.active.delta}
          comparable={k.active.comparable}
          hint="Current snapshot · status = active"
          definition={KPI_DEFINITION.active}
          testid="kpi-active"
        />
        <KpiCard
          label="Completed"
          value={k.completed.value}
          delta={k.completed.delta}
          comparable={k.completed.comparable}
          hint="Current snapshot · status = complete"
          definition={KPI_DEFINITION.completed}
          testid="kpi-completed"
        />
        <KpiCard
          label="In Review"
          value={k.review.value}
          delta={k.review.delta}
          comparable={k.review.comparable}
          hint="Current snapshot · status = review"
          definition={KPI_DEFINITION.review}
          testid="kpi-review"
        />
        <KpiCard
          label="Avg Confidence"
          value={k.confidence.value}
          suffix="%"
          delta={k.confidence.delta}
          comparable={k.confidence.comparable}
          hint={
            typeof k.confidence.value !== "number"
              ? "No confidence values recorded"
              : k.confidence.comparable
              ? "User-entered mean · vs prior 30 days"
              : "User-entered mean, not an AI probability"
          }
          definition={KPI_DEFINITION.confidence}
          testid="kpi-confidence"
        />
      </div>

      {comparison && (
        <p className="text-[11px] text-slate-500 -mt-2" data-testid="comparison-period">
          Comparisons use complete UTC days: {comparison.current.start} →{" "}
          {comparison.current.end} vs {comparison.previous.start} →{" "}
          {comparison.previous.end}. An em dash means the comparison is not available.
        </p>
      )}

      {isEmpty ? (
        <DashboardEmpty />
      ) : (
        <div className="space-y-6">
      {/* Signature + Trends */}
      <div className="grid grid-cols-1 lg:grid-cols-4 gap-4">
        {/* Decision Health Score */}
        <div className="signature-card p-6 lg:col-span-1" data-testid="health-card">
          <div className="flex items-center justify-between mb-3">
            <div>
              <div className="label-eyebrow">Observed indicators</div>
              <div className="font-sora text-lg font-semibold mt-0.5">
                {health.label || "Decision hygiene"}
              </div>
            </div>
            <div className="text-[10px] font-mono uppercase tracking-widest text-violet-300/80">
              Observed
            </div>
          </div>
          <div className="flex flex-col items-center">
            <HealthRing percent={health.coverage} />
            <div className="mt-3 w-full space-y-2.5">
              {(health.components || []).map((c) => (
                <div key={c.key} className="text-xs" data-testid={`health-component-${c.key}`}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-300">{c.label}</span>
                    <span className="font-mono text-slate-400">{c.display}</span>
                  </div>
                  <div className="text-[10px] leading-snug text-slate-500">{c.detail}</div>
                </div>
              ))}
            </div>
            <p
              className="mt-3 text-[10px] leading-relaxed text-slate-500"
              data-testid="health-note"
            >
              {health.note}
            </p>
          </div>
        </div>

        {/* Decision Trends */}
        <div className="card p-6 lg:col-span-3" data-testid="trends-card">
          <div className="flex items-center justify-between mb-4">
            <div>
              <div className="label-eyebrow">Activity</div>
              <div className="font-sora text-lg font-semibold mt-0.5">Decision Trends</div>
            </div>
            <div className="flex gap-1 bg-white/5 p-1 rounded-lg">
              {["daily", "weekly", "monthly"].map((m) => (
                <button
                  key={m}
                  onClick={() => setTrendMode(m)}
                  className={`tab ${trendMode === m ? "active" : ""}`}
                  data-testid={`trend-tab-${m}`}
                  aria-pressed={trendMode === m}
                >
                  {m[0].toUpperCase() + m.slice(1)}
                </button>
              ))}
            </div>
          </div>
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={trendSeries}>
              <defs>
                <linearGradient id="lineGrad" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#8b5cf6" />
                  <stop offset="100%" stopColor="#3b82f6" />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="rgba(255,255,255,0.04)" vertical={false} />
              <XAxis
                dataKey="label"
                stroke="#475569"
                tick={{ fontSize: 10, fill: "#64748b", fontFamily: "JetBrains Mono" }}
                tickLine={false}
                axisLine={false}
                interval="preserveStartEnd"
              />
              <YAxis
                stroke="#475569"
                tick={{ fontSize: 10, fill: "#64748b", fontFamily: "JetBrains Mono" }}
                tickLine={false}
                axisLine={false}
                width={32}
              />
              <Tooltip
                contentStyle={{
                  background: "rgba(15,23,42,0.92)",
                  border: "1px solid rgba(139,92,246,0.3)",
                  borderRadius: 10,
                  fontFamily: "JetBrains Mono",
                  fontSize: 11,
                }}
                labelStyle={{ color: "#cbd5e1" }}
              />
              <Line
                type="monotone"
                dataKey="count"
                stroke="url(#lineGrad)"
                strokeWidth={2.5}
                dot={{ r: 3, fill: "#8b5cf6", strokeWidth: 0 }}
                activeDot={{ r: 5, fill: "#a78bfa" }}
              />
            </LineChart>
          </ResponsiveContainer>
          <p className="mt-3 text-[11px] text-slate-500" data-testid="trends-caption">
            {trendCaption}
          </p>
        </div>
      </div>

      {/* Categories + Risk */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="card p-6" data-testid="categories-card">
          <div className="label-eyebrow">Breakdown</div>
          <div className="font-sora text-lg font-semibold mt-0.5 mb-4">Decision Categories</div>
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={data.categories.map((c) => ({ ...c, name: c.label || CATEGORY_LABEL[c.category] || c.category }))}>
              <defs>
                <linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#fb923c" />
                  <stop offset="100%" stopColor="#f97316" />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="rgba(255,255,255,0.04)" vertical={false} />
              <XAxis
                dataKey="name"
                stroke="#475569"
                tick={{ fontSize: 10, fill: "#94a3b8" }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                stroke="#475569"
                tick={{ fontSize: 10, fill: "#64748b", fontFamily: "JetBrains Mono" }}
                tickLine={false}
                axisLine={false}
                width={28}
              />
              <Tooltip
                cursor={{ fill: "rgba(139,92,246,0.06)" }}
                contentStyle={{
                  background: "rgba(15,23,42,0.92)",
                  border: "1px solid rgba(249,115,22,0.3)",
                  borderRadius: 10,
                  fontFamily: "JetBrains Mono",
                  fontSize: 11,
                }}
              />
              <Bar
                dataKey="count"
                fill="url(#barGrad)"
                radius={[6, 6, 0, 0]}
                maxBarSize={48}
              />
            </BarChart>
          </ResponsiveContainer>
          <p className="mt-3 text-[11px] text-slate-500" data-testid="categories-caption">
            Counts of all saved decisions, all time. Legacy categories still stored are shown.
          </p>
        </div>

        <div className="card p-6" data-testid="risk-card">
          <div className="label-eyebrow">Exposure</div>
          <div className="font-sora text-lg font-semibold mt-0.5 mb-4">Risk Distribution</div>
          <div className="grid grid-cols-2 gap-4 items-center">
            <ResponsiveContainer width="100%" height={220}>
              <PieChart>
                <Pie
                  data={data.risk_distribution}
                  dataKey="count"
                  nameKey="risk"
                  innerRadius={55}
                  outerRadius={85}
                  paddingAngle={3}
                  stroke="none"
                >
                  {data.risk_distribution.map((r) => (
                    <Cell key={r.risk} fill={RISK_COLORS[r.risk] || "#64748b"} />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    background: "rgba(15,23,42,0.92)",
                    border: "1px solid rgba(139,92,246,0.3)",
                    borderRadius: 10,
                    fontFamily: "JetBrains Mono",
                    fontSize: 11,
                  }}
                />
              </PieChart>
            </ResponsiveContainer>
            <div className="space-y-2">
              {data.risk_distribution.map((r) => (
                <div
                  key={r.risk}
                  className="flex items-center justify-between text-sm"
                  data-testid={`risk-${r.risk}`}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className="w-2.5 h-2.5 rounded-full"
                      style={{
                        background: RISK_COLORS[r.risk] || "#64748b",
                        boxShadow: `0 0 10px ${RISK_COLORS[r.risk] || "#64748b"}`,
                      }}
                    />
                    <span className="text-slate-300">{RISK_LABEL[r.risk] || r.label || r.risk}</span>
                  </div>
                  <span className="font-mono text-slate-400">{r.count}</span>
                </div>
              ))}
            </div>
          </div>
          <p className="mt-3 text-[11px] text-slate-500" data-testid="risk-caption">
            Counts of all saved decisions, all time. Risk is the level you assigned.
          </p>
        </div>
      </div>

      {/* Recent + Recommendations */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="card p-6 lg:col-span-2" data-testid="recent-card">
          <div className="flex items-center justify-between mb-4">
            <div>
              <div className="label-eyebrow">Latest</div>
              <div className="font-sora text-lg font-semibold mt-0.5">Recent Decisions</div>
            </div>
            <Link to="/decisions" className="text-xs text-violet-300 hover:text-violet-200 flex items-center gap-1">
              View all <ArrowUpRight size={12} />
            </Link>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="label-eyebrow text-left pb-3 border-b border-white/5">Decision</th>
                <th className="label-eyebrow text-left pb-3 border-b border-white/5">Status</th>
                <th className="label-eyebrow text-right pb-3 border-b border-white/5">Confidence</th>
              </tr>
            </thead>
            <tbody>
              {data.recent_decisions.map((d) => (
                <tr
                key={d.id}
                onClick={(e) => openRow(e, d.id, navigate)}
                className="border-b border-white/5 hover:bg-white/[0.02] transition-colors cursor-pointer"
              >
                  <td className="py-3 text-slate-200">
                    <Link to={`/decisions/${d.id}`} className="hover:text-violet-300" data-testid={`recent-open-${d.id}`}>
                      {d.title}
                    </Link>
                  </td>
                  <td className="py-3">
                    <StatusPill status={d.status} />
                  </td>
                  <td className="py-3 text-right font-mono">
                    {(() => {
                      // Malformed or missing confidence renders as an em dash: a stored
                      // "—" is not the same statement as a low score.
                      if (typeof d.confidence !== "number" || Number.isNaN(d.confidence)) {
                        return <span className="text-slate-500">—</span>;
                      }
                      return (
                        <span
                          className={
                            d.confidence >= 85
                              ? "text-emerald-400"
                              : d.confidence >= 70
                              ? "text-amber-400"
                              : "text-rose-400"
                          }
                          title="Confidence you entered (0–100), not an AI probability"
                        >
                          {d.confidence}%
                        </span>
                      );
                    })()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="space-y-3" data-testid="recommendations-card">
          <div className="label-eyebrow">Rule-based signals</div>
          <div className="font-sora text-lg font-semibold mt-0.5">Recommendations</div>
          <p className="text-[11px] leading-snug text-slate-500" data-testid="recs-disclaimer">
            Generated by fixed rules over your records — not by the AI model, and not a
            prediction of outcomes.
          </p>
          {recs.length === 0 && (
            <div className="card p-4 text-xs text-slate-400" data-testid="recs-empty">
              No signals right now. Add decisions, risks and deadlines to surface them.
            </div>
          )}
          {recs.map((r, i) => {
            const Icon = ICONS[r.icon] || Lightbulb;
            const tone =
              r.severity === "danger"
                ? "border-rose-500/30 bg-rose-500/5"
                : r.severity === "warning"
                ? "border-orange-500/30 bg-orange-500/5"
                : "border-violet-500/30 bg-violet-500/5";
            const iconTone =
              r.severity === "danger"
                ? "text-rose-400"
                : r.severity === "warning"
                ? "text-orange-400"
                : "text-violet-300";
            return (
              <div
                key={r.id}
                className={`card p-4 border ${tone}`}
                data-testid={`rec-${i}`}
              >
                <div className="flex items-start gap-3">
                  <div className={`w-8 h-8 rounded-lg bg-white/5 flex items-center justify-center ${iconTone}`}>
                    <Icon size={15} />
                  </div>
                  <div className="flex-1">
                    <div className="text-sm font-semibold text-white mb-0.5">
                      #{i + 1} · {r.title}
                    </div>
                    <div className="text-xs text-slate-400 leading-relaxed">{r.body}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>
        </div>
      )}
    </div>
  );
}
