"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  REACTION_TYPES,
  REACTION_META,
  ReactionType,
} from "@/lib/config";
import { buildReactionPlan } from "@/lib/sim";

interface Bucket {
  bucketIndex: number;
  t: number;
  counts: Record<ReactionType, number>;
  total: number;
}
interface TimelineResp {
  talk: {
    talkId: string;
    status: "live" | "ended";
    startedAt: number;
    endedAt: number | null;
    bucketMs: number;
  };
  buckets: Bucket[];
  serverNow: number;
}

const LIVE_WINDOW_SEC = 180;
const POLL_MS = 1500;

export default function PresenterView({
  params,
}: {
  params: { talkId: string };
}) {
  const router = useRouter();
  const { talkId } = params;
  const [data, setData] = useState<TimelineResp | null>(null);
  const [ending, setEnding] = useState(false);
  const [demo, setDemo] = useState(false);
  const demoTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

  // Poll the recent-window timeline (access pattern 4).
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await fetch(
          `/api/talks/${talkId}/timeline?window=${LIVE_WINDOW_SEC}`,
          { cache: "no-store" }
        );
        const json = await res.json();
        if (active && res.ok) setData(json);
      } catch {
        /* keep last good data */
      }
      if (active) timer = setTimeout(tick, POLL_MS);
    };
    tick();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [talkId]);

  const stopDemo = useCallback(() => {
    demoTimers.current.forEach(clearTimeout);
    demoTimers.current = [];
    setDemo(false);
  }, []);

  // Demo mode: drive a synthetic audience from this browser via the real
  // write path on an accelerated clock so the arc forms in ~75s.
  const startDemo = useCallback(() => {
    if (!data) return;
    setDemo(true);
    const { startedAt, bucketMs } = data.talk;
    const plan = buildReactionPlan({ durationMs: 75_000, intensity: 1.2 });
    demoTimers.current = plan.map((ev) =>
      setTimeout(() => {
        fetch("/api/react", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ talkId, type: ev.type, startedAt, bucketMs }),
          keepalive: true,
        }).catch(() => {});
      }, ev.atMs)
    );
    // auto-clear flag when plan finishes
    demoTimers.current.push(setTimeout(() => setDemo(false), 76_000));
  }, [data, talkId]);

  useEffect(() => () => demoTimers.current.forEach(clearTimeout), []);

  async function endTalk() {
    setEnding(true);
    stopDemo();
    try {
      await fetch(`/api/talks/${talkId}/end`, { method: "POST" });
      router.push(`/present/${talkId}/recap`);
    } catch {
      setEnding(false);
    }
  }

  const chart = useMemo(() => toChartRows(data), [data]);
  const stats = useMemo(() => computeStats(data), [data]);
  const ended = data?.talk.status === "ended";

  return (
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-gradient-to-br from-mindblown to-fire">
            💓
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-bold">Presenter</h1>
              {ended ? (
                <span className="rounded-full bg-white/10 px-2 py-0.5 text-xs">
                  ended
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-agree/15 px-2 py-0.5 text-xs font-medium text-agree">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-agree" />
                  live
                </span>
              )}
            </div>
            <p className="text-xs text-muted">
              polling every {POLL_MS / 1000}s · {LIVE_WINDOW_SEC}s window
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!ended && (
            <button
              onClick={demo ? stopDemo : startDemo}
              className={`btn ${
                demo ? "bg-mindblown text-white" : "btn-ghost"
              }`}
            >
              {demo ? "● Simulating…" : "▶ Demo mode"}
            </button>
          )}
          {ended ? (
            <button
              onClick={() => router.push(`/present/${talkId}/recap`)}
              className="btn-primary"
            >
              View recap →
            </button>
          ) : (
            <button onClick={endTalk} disabled={ending} className="btn-primary">
              {ending ? "Ending…" : "End talk"}
            </button>
          )}
        </div>
      </header>

      {/* Readouts */}
      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Total reactions" value={stats.total} accent="#ffffff" />
        <Stat
          label="Energy / min"
          value={stats.energyPerMin}
          accent="#f97316"
          hint="recent pace"
        />
        <Stat
          label="Friction"
          value={`${stats.frictionPct}%`}
          accent={stats.frictionPct >= 25 ? "#ef4444" : "#eab308"}
          hint="confused + lost (recent)"
        />
        <Stat
          label="Top reaction"
          value={stats.topEmoji}
          accent={stats.topColor}
          hint={stats.topLabel}
        />
      </div>

      {/* Engagement arc */}
      <section className="card mt-4 p-4 sm:p-5">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-semibold">Engagement arc</h2>
          <Legend />
        </div>
        <div className="h-[340px] w-full">
          {chart.length === 0 ? (
            <EmptyChart demo={demo} onDemo={startDemo} />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chart} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                <defs>
                  {REACTION_TYPES.map((t) => (
                    <linearGradient id={`g-${t}`} key={t} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={REACTION_META[t].color} stopOpacity={0.7} />
                      <stop offset="100%" stopColor={REACTION_META[t].color} stopOpacity={0.05} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#ffffff12" />
                <XAxis
                  dataKey="label"
                  tick={{ fill: "#8b8ba7", fontSize: 11 }}
                  stroke="#ffffff20"
                />
                <YAxis tick={{ fill: "#8b8ba7", fontSize: 11 }} stroke="#ffffff20" allowDecimals={false} />
                <Tooltip
                  contentStyle={{
                    background: "#14141c",
                    border: "1px solid #ffffff20",
                    borderRadius: 12,
                    fontSize: 12,
                  }}
                  labelStyle={{ color: "#8b8ba7" }}
                />
                {REACTION_TYPES.map((t) => (
                  <Area
                    key={t}
                    type="monotone"
                    dataKey={t}
                    stackId="1"
                    stroke={REACTION_META[t].color}
                    fill={`url(#g-${t})`}
                    isAnimationActive={false}
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>
    </main>
  );
}

// ── helpers / subcomponents ─────────────────────────────────────────────────

function toChartRows(data: TimelineResp | null) {
  if (!data || data.buckets.length === 0) return [];
  const { bucketMs } = data.talk;
  const buckets = data.buckets;
  const min = buckets[0].bucketIndex;
  const max = buckets[buckets.length - 1].bucketIndex;
  const byIndex = new Map(buckets.map((b) => [b.bucketIndex, b]));
  const rows: Array<Record<string, number | string>> = [];
  for (let i = min; i <= max; i++) {
    const b = byIndex.get(i);
    const elapsedSec = Math.round((i * bucketMs) / 1000);
    const row: Record<string, number | string> = {
      label: `${elapsedSec}s`,
    };
    for (const t of REACTION_TYPES) row[t] = b ? b.counts[t] : 0;
    rows.push(row);
  }
  return rows;
}

function computeStats(data: TimelineResp | null) {
  const empty = {
    total: 0,
    energyPerMin: 0,
    frictionPct: 0,
    topEmoji: "—",
    topLabel: "no data yet",
    topColor: "#8b8ba7",
  };
  if (!data || data.buckets.length === 0) return empty;

  const totals: Record<string, number> = {};
  let grand = 0;
  for (const b of data.buckets) {
    for (const t of REACTION_TYPES) {
      totals[t] = (totals[t] || 0) + b.counts[t];
      grand += b.counts[t];
    }
  }

  // Recent pace: last ~6 buckets.
  const recent = data.buckets.slice(-6);
  const recentTotal = recent.reduce((s, b) => s + b.total, 0);
  const recentFriction = recent.reduce(
    (s, b) => s + b.counts.CONFUSED + b.counts.LOST,
    0
  );
  const spanMs =
    recent.length > 0 ? recent.length * data.talk.bucketMs : data.talk.bucketMs;
  const energyPerMin = Math.round((recentTotal / spanMs) * 60_000);
  const frictionPct =
    recentTotal > 0 ? Math.round((recentFriction / recentTotal) * 100) : 0;

  let topType: ReactionType = "AGREE";
  for (const t of REACTION_TYPES) if ((totals[t] || 0) > (totals[topType] || 0)) topType = t;

  return {
    total: grand,
    energyPerMin,
    frictionPct,
    topEmoji: grand > 0 ? REACTION_META[topType].emoji : "—",
    topLabel: grand > 0 ? REACTION_META[topType].label : "no data yet",
    topColor: REACTION_META[topType].color,
  };
}

function Stat({
  label,
  value,
  accent,
  hint,
}: {
  label: string;
  value: number | string;
  accent: string;
  hint?: string;
}) {
  return (
    <div className="card p-4">
      <div className="label">{label}</div>
      <div
        className="mt-1 text-2xl font-black tabular-nums"
        style={{ color: accent }}
      >
        {value}
      </div>
      {hint && <div className="mt-0.5 text-[11px] text-muted">{hint}</div>}
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {REACTION_TYPES.map((t) => (
        <span key={t} className="flex items-center gap-1 text-[11px] text-muted">
          <span
            className="h-2 w-2 rounded-full"
            style={{ background: REACTION_META[t].color }}
          />
          {REACTION_META[t].label}
        </span>
      ))}
    </div>
  );
}

function EmptyChart({ demo, onDemo }: { demo: boolean; onDemo: () => void }) {
  return (
    <div className="grid h-full place-items-center text-center">
      <div>
        <div className="text-4xl">📡</div>
        <p className="mt-2 text-sm text-muted">
          Waiting for the first reactions…
        </p>
        {!demo && (
          <button onClick={onDemo} className="btn-ghost mt-3">
            ▶ Run demo mode
          </button>
        )}
      </div>
    </div>
  );
}
