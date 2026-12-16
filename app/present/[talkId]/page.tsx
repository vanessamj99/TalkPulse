"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toPng } from "html-to-image";
import { QRCodeSVG } from "qrcode.react";
import { PrivacyBadge } from "@/components/PrivacyBadge";
import { TrustFooter } from "@/components/TrustFooter";
import {
  Area,
  AreaChart,
  ReferenceLine,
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

type TalkStatus = "lobby" | "live" | "ended";

interface TalkMeta {
  talkId: string;
  title: string;
  speaker: string;
  status: TalkStatus;
  joinCode: string;
  startedAt?: number | null;
  bucketMs: number;
}

interface Bucket {
  bucketIndex: number;
  t: number;
  counts: Record<ReactionType, number>;
  total: number;
}
interface TimelineResp {
  talk: {
    talkId: string;
    status: TalkStatus;
    startedAt: number | null;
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
  const [loadError, setLoadError] = useState<string | null>(null);
  const [meta, setMeta] = useState<TalkMeta | null>(null);
  const [status, setStatus] = useState<TalkStatus | null>(null);
  const [data, setData] = useState<TimelineResp | null>(null);
  const [starting, setStarting] = useState(false);
  const [ending, setEnding] = useState(false);
  const [demo, setDemo] = useState(false);
  const [showShare, setShowShare] = useState(false);
  const [saving, setSaving] = useState(false);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const demoTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const captureRef = useRef<HTMLDivElement>(null);

  // One-time meta fetch — gives us title/speaker/status/joinCode/bucketMs.
  // Retry briefly: the public host's shared store can lag a moment behind Go live.
  useEffect(() => {
    let active = true;
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;

    const load = async () => {
      try {
        const r = await fetch(`/api/talks/${talkId}`, { cache: "no-store" });
        const d = r.ok ? await r.json() : null;
        if (!active) return;
        if (d?.talk) {
          setMeta(d.talk as TalkMeta);
          setStatus((prev) => prev ?? (d.talk.status as TalkStatus));
          return;
        }
      } catch {
        /* try again */
      }
      if (!active) return;
      attempts += 1;
      if (attempts < 8) {
        timer = setTimeout(load, 700);
      } else {
        setLoadError("This room is not on the server. Go back and create it again.");
      }
    };
    load();

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [talkId]);

  // Poll the recent-window timeline ONLY once the talk has started (live or
  // ended). In "lobby" there's nothing to poll. [polling/data — unchanged]
  const pollEnabled = status === "live" || status === "ended";
  useEffect(() => {
    if (!pollEnabled) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const res = await fetch(
          `/api/talks/${talkId}/timeline?window=${LIVE_WINDOW_SEC}`,
          { cache: "no-store" }
        );
        const json = await res.json();
        if (active && res.ok) {
          setData(json);
          setStatus(json.talk.status as TalkStatus);
        }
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
  }, [talkId, pollEnabled]);

  // Cosmetic 1s clock for the elapsed-time readout (not data polling).
  useEffect(() => {
    const id = setInterval(() => setClockNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Idempotent start helper; returns the resolved startedAt.
  const ensureStarted = useCallback(async (): Promise<number | null> => {
    const res = await fetch(`/api/talks/${talkId}/start`, { method: "POST" });
    const json = await res.json().catch(() => null);
    const t = json?.talk as TalkMeta | undefined;
    if (t) {
      setMeta(t);
      setStatus(t.status);
      return typeof t.startedAt === "number" ? t.startedAt : null;
    }
    return null;
  }, [talkId]);

  async function startTalk() {
    setStarting(true);
    try {
      await ensureStarted();
    } finally {
      setStarting(false);
    }
  }

  const stopDemo = useCallback(() => {
    demoTimers.current.forEach(clearTimeout);
    demoTimers.current = [];
    setDemo(false);
  }, []);

  // Demo mode: drive a synthetic audience from this browser via the real write
  // path on an accelerated clock. It AUTO-STARTS the talk first (idempotent) so
  // the accelerated demo runs unchanged regardless of lifecycle state.
  const startDemo = useCallback(async () => {
    const bucketMs = meta?.bucketMs ?? 2000;
    setDemo(true);
    let startedAt = typeof meta?.startedAt === "number" ? meta.startedAt : null;
    if (status !== "live" || startedAt == null) {
      startedAt = await ensureStarted();
    }
    if (startedAt == null) {
      setDemo(false);
      return;
    }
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
  }, [meta, status, ensureStarted, talkId]);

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

  async function saveImage() {
    if (!captureRef.current) return;
    setSaving(true);
    try {
      const url = await toPng(captureRef.current, {
        pixelRatio: 2,
        backgroundColor: "#0a0a0f",
      });
      const a = document.createElement("a");
      a.href = url;
      a.download = `talkpulse-arc-${talkId}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      console.error("save image failed", err);
    } finally {
      setSaving(false);
    }
  }

  const chart = useMemo(() => toChartRows(data), [data]);
  const stats = useMemo(() => computeStats(data), [data]);

  if (loadError) {
    return (
      <main className="grid min-h-screen place-items-center px-6">
        <p className="max-w-sm text-center text-muted">{loadError}</p>
      </main>
    );
  }

  // Loading shell until we know the talk's status.
  if (!meta || status === null) {
    return (
      <main className="grid min-h-screen place-items-center px-6">
        <div className="animate-pulse text-muted">Loading room…</div>
      </main>
    );
  }

  // ── LOBBY: not started yet — show QR/join code + prominent Start button ──
  if (status === "lobby") {
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    const joinUrl = `${origin}/t/${meta.joinCode}`;
    return (
      <main className="mx-auto flex min-h-screen max-w-2xl flex-col px-5 py-8">
        <header className="mb-8 flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-mindblown to-fire text-lg">
            💓
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold leading-tight">{meta.title}</h1>
            {meta.speaker ? (
              <p className="truncate text-sm text-muted">{meta.speaker}</p>
            ) : (
              <p className="text-sm text-muted">Open-source civic feedback</p>
            )}
          </div>
        </header>

        <section className="card p-6 text-center sm:p-8">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-semibold uppercase tracking-wider text-muted">
            <span className="h-1.5 w-1.5 rounded-full bg-muted" />
            In lobby
          </span>
          <p className="mt-4 text-sm text-muted">
            Have participants scan to join. No accounts. The timeline starts at
            <span className="font-semibold text-white"> 0:00</span> the moment
            you press Start.
          </p>

          <div className="mx-auto mt-6 w-fit rounded-2xl bg-white p-4">
            <QRCodeSVG value={joinUrl} size={196} />
          </div>

          <p className="mt-5 label">Join code</p>
          <p className="text-4xl font-black tracking-[0.3em]">{meta.joinCode}</p>
          <a
            href={joinUrl}
            className="mt-2 inline-block break-all text-sm text-question hover:underline"
          >
            {joinUrl}
          </a>

          <button
            onClick={startTalk}
            disabled={starting}
            className="btn-primary mt-8 w-full py-4 text-base"
          >
            {starting ? "Starting…" : "● Start the room"}
          </button>
          <div className="mt-4 flex justify-center">
            <PrivacyBadge />
          </div>
          <button
            onClick={startDemo}
            className="mt-2 w-full text-xs text-muted hover:text-white"
          >
            or run Demo mode (auto-starts + simulates participants)
          </button>
        </section>

        <TrustFooter className="text-xs" />
      </main>
    );
  }

  // ── LIVE / ENDED: the engagement arc dashboard ──────────────────────────
  const ended = status === "ended";
  const startedAt =
    (data?.talk.startedAt ?? null) ??
    (typeof meta.startedAt === "number" ? meta.startedAt : null);
  const elapsedMs = startedAt
    ? (ended && data?.talk.endedAt ? data.talk.endedAt : clockNow) - startedAt
    : 0;
  const leadingLabel = chart.length ? (chart[chart.length - 1].label as string) : null;

  return (
    <main className="mx-auto max-w-6xl px-4 py-5 sm:px-6">
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-mindblown to-fire text-xl">
            💓
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              {ended ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-muted">
                  Ended
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-lost/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wider text-lost">
                  <span className="relative flex h-2 w-2">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-lost opacity-75" />
                    <span className="relative inline-flex h-2 w-2 rounded-full bg-lost" />
                  </span>
                  Live
                </span>
              )}
              <span className="font-mono text-sm tabular-nums text-muted">
                {formatClock(elapsedMs)}
              </span>
            </div>
            <h1 className="truncate text-lg font-bold leading-tight sm:text-xl">
              {meta.title || "Live room"}
            </h1>
            {meta.speaker ? (
              <p className="truncate text-xs text-muted">{meta.speaker}</p>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={saveImage}
            disabled={saving}
            className="btn border border-white/15 px-3 text-sm text-muted hover:bg-white/5 hover:text-white"
            title="Save the engagement arc + readouts as an image"
          >
            {saving ? "Saving…" : "⬇ Save image"}
          </button>
          <button
            onClick={() => setShowShare(true)}
            className="btn border border-white/15 px-3 text-sm text-muted hover:bg-white/5 hover:text-white"
            title="Show the join QR / code for this session"
          >
            <span aria-hidden>▦</span> Join QR
          </button>
          {!ended && (
            <button
              onClick={demo ? stopDemo : startDemo}
              className={`btn text-sm ${
                demo
                  ? "bg-mindblown text-white"
                  : "border border-white/15 text-muted hover:bg-white/5 hover:text-white"
              }`}
            >
              {demo ? "● Simulating…" : "▶ Demo mode"}
            </button>
          )}
          {ended ? (
            <button
              onClick={() => router.push(`/present/${talkId}/recap`)}
              className="btn-primary text-sm"
            >
              View recap →
            </button>
          ) : (
            <button
              onClick={endTalk}
              disabled={ending}
              className="btn border border-white/15 px-3 text-sm text-muted hover:border-lost/50 hover:text-lost"
            >
              {ending ? "Closing…" : "Close room"}
            </button>
          )}
        </div>
      </header>

      {/* Captured region for "Save image": readouts + engagement arc. */}
      <div ref={captureRef} className="rounded-2xl">
      {/* ── Readouts ───────────────────────────────────────────────────── */}
      <div className="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:gap-4">
        <StatCard
          label="Energy"
          value={stats.energyPerMin}
          unit="/min"
          accent="#22c55e"
          hint={`${stats.total} total reactions`}
        />
        <StatCard
          label="Friction"
          value={`${stats.frictionPct}%`}
          accent={stats.frictionPct >= 25 ? "#ef4444" : "#eab308"}
          hint="confused + lost (recent)"
        />
        <StatCard
          label="Top reaction"
          value={stats.topEmoji}
          accent={stats.topColor}
          hint={stats.topLabel}
          big
        />
      </div>

      {/* ── Engagement arc (hero) ──────────────────────────────────────── */}
      <section className="card mt-4 p-4 sm:p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-muted">
            Engagement arc
          </h2>
          <Legend />
        </div>
        {/* Definite height (vh) so Recharts' ResponsiveContainer can measure it;
            sized so the chart is the clear hero on a laptop. */}
        <div className="h-[58vh] max-h-[640px] min-h-[320px] w-full">
          {chart.length === 0 ? (
            <EmptyChart demo={demo} onDemo={startDemo} />
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={chart}
                margin={{ top: 10, right: 12, left: 0, bottom: 0 }}
              >
                <defs>
                  {REACTION_TYPES.map((t) => (
                    <linearGradient id={`g-${t}`} key={t} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={REACTION_META[t].color} stopOpacity={0.85} />
                      <stop offset="100%" stopColor={REACTION_META[t].color} stopOpacity={0.12} />
                    </linearGradient>
                  ))}
                </defs>
                <XAxis
                  dataKey="label"
                  axisLine={false}
                  tickLine={false}
                  tickMargin={8}
                  minTickGap={28}
                  tick={{ fill: "#8b8ba7", fontSize: 11 }}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  width={38}
                  allowDecimals={false}
                  tick={{ fill: "#6b6b85", fontSize: 10 }}
                />
                <Tooltip
                  cursor={{ stroke: "#ffffff30", strokeWidth: 1 }}
                  contentStyle={{
                    background: "rgba(20,20,28,0.95)",
                    border: "1px solid #ffffff20",
                    borderRadius: 12,
                    fontSize: 12,
                    backdropFilter: "blur(8px)",
                  }}
                  labelStyle={{ color: "#8b8ba7", marginBottom: 4 }}
                  itemStyle={{ padding: "1px 0" }}
                />
                {leadingLabel && !ended && (
                  <ReferenceLine
                    x={leadingLabel}
                    stroke="#ffffff66"
                    strokeDasharray="3 3"
                    strokeWidth={1}
                  />
                )}
                {REACTION_TYPES.map((t) => (
                  <Area
                    key={t}
                    type="monotone"
                    dataKey={t}
                    name={REACTION_META[t].label}
                    stackId="1"
                    stroke={REACTION_META[t].color}
                    strokeWidth={2}
                    fill={`url(#g-${t})`}
                    isAnimationActive
                    animationDuration={650}
                    animationEasing="ease-out"
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>
      </div>

      {showShare && (
        <ShareOverlay joinCode={meta.joinCode} onClose={() => setShowShare(false)} />
      )}
    </main>
  );
}

// ── helpers / subcomponents ─────────────────────────────────────────────────

function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const ss = String(s % 60).padStart(2, "0");
  return `${m}:${ss}`;
}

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
    topColor: grand > 0 ? REACTION_META[topType].color : "#8b8ba7",
  };
}

function StatCard({
  label,
  value,
  unit,
  accent,
  hint,
  big,
}: {
  label: string;
  value: number | string;
  unit?: string;
  accent: string;
  hint?: string;
  big?: boolean;
}) {
  return (
    <div
      className="card relative overflow-hidden p-5"
      style={{ borderColor: `${accent}40` }}
    >
      <div className="label">{label}</div>
      <div className="mt-2 flex items-baseline gap-1.5">
        <span
          key={String(value)}
          className={`animate-valuePop font-black leading-none tabular-nums ${
            big ? "text-5xl" : "text-4xl"
          }`}
          style={{ color: accent }}
        >
          {value}
        </span>
        {unit && <span className="text-sm font-semibold text-muted">{unit}</span>}
      </div>
      {hint && <div className="mt-1.5 text-xs text-muted">{hint}</div>}
      {/* soft color glow */}
      <div
        className="pointer-events-none absolute -right-8 -top-8 h-24 w-24 rounded-full blur-2xl"
        style={{ background: `${accent}26` }}
      />
    </div>
  );
}

/**
 * Share overlay — pulls up the CURRENT session's join QR + code on demand, so a
 * speaker can let latecomers join mid-talk without navigating back to create a
 * new talk. The code/QR come from the existing meta (never regenerated).
 */
function ShareOverlay({
  joinCode,
  onClose,
}: {
  joinCode: string;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const joinUrl = `${origin}/t/${joinCode}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(joinUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="card w-full max-w-sm p-6 text-center"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold uppercase tracking-wider text-muted">
            Join this room
          </h3>
          <button
            onClick={onClose}
            className="text-muted hover:text-white"
            aria-label="Close"
          >
            ✕
          </button>
        </div>

        <div className="mx-auto mt-5 w-fit rounded-2xl bg-white p-4">
          <QRCodeSVG value={joinUrl} size={208} />
        </div>

        <p className="mt-5 label">Join code</p>
        <p className="text-4xl font-black tracking-[0.3em]">{joinCode}</p>

        <button onClick={copy} className="btn-ghost mt-5 w-full">
          {copied ? "✓ Link copied" : "Copy join link"}
        </button>
        <p className="mt-2 break-all text-xs text-muted">{joinUrl}</p>
      </div>
    </div>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {REACTION_TYPES.map((t) => (
        <span key={t} className="flex items-center gap-1.5 text-[11px] text-muted">
          <span
            className="h-2.5 w-2.5 rounded-[3px]"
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
