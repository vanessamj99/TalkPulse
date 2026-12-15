"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { toPng } from "html-to-image";
import {
  REACTION_TYPES,
  REACTION_META,
  ReactionType,
} from "@/lib/config";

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
}

export default function RecapPage({
  params,
}: {
  params: { talkId: string };
}) {
  const { talkId } = params;
  const [data, setData] = useState<TimelineResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const captureRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let active = true;
    // Full-range timeline (access pattern 5) — no window param.
    fetch(`/api/talks/${talkId}/timeline`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => active && setData(d))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [talkId]);

  const model = useMemo(() => buildModel(data), [data]);

  async function saveImage() {
    if (!captureRef.current) return;
    setSaving(true);
    try {
      const url = await toPng(captureRef.current, {
        pixelRatio: 2,
        backgroundColor: "#0a0a0f",
      });
      download(url, `talkpulse-recap-${talkId}.png`);
    } catch (err) {
      console.error("save image failed", err);
    } finally {
      setSaving(false);
    }
  }


  return (
    <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-lg bg-gradient-to-br from-mindblown to-fire">
            💓
          </div>
          <div>
            <h1 className="text-lg font-bold">Assembly recap</h1>
            <p className="text-xs text-muted">
              consensus and friction across the whole session
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {model && model.buckets.length > 0 && (
            <button
              onClick={saveImage}
              disabled={saving}
              className="btn border border-white/15 px-3 text-sm text-muted hover:bg-white/5 hover:text-white"
            >
              {saving ? "Saving…" : "⬇ Save image"}
            </button>
          )}
          <Link href={`/present/${talkId}`} className="btn-ghost">
            ← Presenter
          </Link>
        </div>
      </header>

      {loading ? (
        <div className="mt-20 text-center text-muted">Loading recap…</div>
      ) : !model || model.buckets.length === 0 ? (
        <div className="card mt-6 p-10 text-center">
          <div className="text-4xl">🤷</div>
          <p className="mt-2 text-muted">
            No reactions were recorded for this session.
          </p>
        </div>
      ) : (
        <div ref={captureRef} className="rounded-2xl">
          {/* Peak callouts */}
          <div className="mt-6 grid gap-3 sm:grid-cols-2">
            <PeakCard
              title="Peak moment"
              emoji="🤯"
              color={REACTION_META.MINDBLOWN.color}
              when={model.mindPeak.label}
              detail={`${model.mindPeak.count} mind-blown reactions`}
              empty={model.mindPeak.count === 0}
            />
            <PeakCard
              title="Biggest friction"
              emoji="😵"
              color={REACTION_META.LOST.color}
              when={model.frictionPeak.label}
              detail={`${model.frictionPeak.count} confused + lost`}
              empty={model.frictionPeak.count === 0}
            />
          </div>

          {/* Summary chips */}
          <div className="mt-4 flex flex-wrap gap-2">
            {REACTION_TYPES.map((t) => (
              <span
                key={t}
                className="flex items-center gap-1.5 rounded-full border border-white/10 px-3 py-1 text-sm tabular-nums"
              >
                <span style={{ color: REACTION_META[t].color }}>
                  {REACTION_META[t].emoji}
                </span>
                {model.totals[t]}
              </span>
            ))}
            <span className="rounded-full bg-white/10 px-3 py-1 text-sm">
              {model.grand} total · {formatDuration(model.durationMs)}
            </span>
          </div>

          {/* Heatmap */}
          <section className="card mt-4 overflow-hidden p-4 sm:p-5">
            <h2 className="mb-3 font-semibold">Reaction heatmap</h2>
            <div className="overflow-x-auto pb-2">
              <div className="min-w-fit">
                {REACTION_TYPES.map((t) => (
                  <div key={t} className="flex items-center gap-2">
                    <div className="w-9 shrink-0 text-right text-lg">
                      {REACTION_META[t].emoji}
                    </div>
                    <div className="flex gap-[3px]">
                      {model.buckets.map((b) => {
                        const v = b.counts[t];
                        const intensity = model.max[t]
                          ? v / model.max[t]
                          : 0;
                        return (
                          <div
                            key={b.bucketIndex}
                            title={`${REACTION_META[t].label} · ${b.label} · ${v}`}
                            className="h-7 w-[14px] rounded-[3px] transition"
                            style={{
                              background:
                                v === 0
                                  ? "#ffffff08"
                                  : REACTION_META[t].color,
                              opacity: v === 0 ? 1 : 0.2 + intensity * 0.8,
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>
                ))}
                {/* time axis */}
                <div className="mt-1.5 flex items-center gap-2">
                  <div className="w-9 shrink-0" />
                  <div className="flex gap-[3px] text-[10px] text-muted">
                    {model.buckets.map((b, i) => (
                      <div key={b.bucketIndex} className="w-[14px] text-center">
                        {i % 5 === 0 ? b.elapsedSec : ""}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="mt-1 pl-11 text-[10px] text-muted">
                  seconds into the session →
                </div>
              </div>
            </div>
          </section>

          <p className="mt-4 text-center text-xs text-muted">
            Aggregate counts only — no participant identities.{" "}
            <Link href="/privacy" className="text-question hover:underline">
              Privacy
            </Link>
          </p>
        </div>
      )}
    </main>
  );
}

/** Trigger a browser download for a data/object URL. */
function download(url: string, filename: string) {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ── model building ───────────────────────────────────────────────────────────

function buildModel(data: TimelineResp | null) {
  if (!data || data.buckets.length === 0) return null;
  const bucketMs = data.talk.bucketMs;

  const min = data.buckets[0].bucketIndex;
  const max = data.buckets[data.buckets.length - 1].bucketIndex;
  const byIndex = new Map(data.buckets.map((b) => [b.bucketIndex, b]));

  const buckets: Array<{
    bucketIndex: number;
    elapsedSec: number;
    label: string;
    counts: Record<ReactionType, number>;
  }> = [];
  for (let i = min; i <= max; i++) {
    const b = byIndex.get(i);
    const elapsedSec = Math.round((i * bucketMs) / 1000);
    buckets.push({
      bucketIndex: i,
      elapsedSec,
      label: `${elapsedSec}s`,
      counts: b
        ? b.counts
        : { MINDBLOWN: 0, AGREE: 0, FIRE: 0, CONFUSED: 0, LOST: 0, QUESTION: 0 },
    });
  }

  const totals: Record<string, number> = {};
  const maxByType: Record<string, number> = {};
  let grand = 0;
  for (const t of REACTION_TYPES) {
    totals[t] = 0;
    maxByType[t] = 0;
  }
  for (const b of buckets) {
    for (const t of REACTION_TYPES) {
      totals[t] += b.counts[t];
      grand += b.counts[t];
      if (b.counts[t] > maxByType[t]) maxByType[t] = b.counts[t];
    }
  }

  // Peak detection.
  let mindPeak = { count: 0, label: "—" };
  let frictionPeak = { count: 0, label: "—" };
  for (const b of buckets) {
    if (b.counts.MINDBLOWN > mindPeak.count) {
      mindPeak = { count: b.counts.MINDBLOWN, label: `${b.elapsedSec}s in` };
    }
    const friction = b.counts.CONFUSED + b.counts.LOST;
    if (friction > frictionPeak.count) {
      frictionPeak = { count: friction, label: `${b.elapsedSec}s in` };
    }
  }

  const durationMs =
    data.talk.endedAt && data.talk.startedAt
      ? data.talk.endedAt - data.talk.startedAt
      : (max + 1) * bucketMs;

  return {
    buckets,
    totals: totals as Record<ReactionType, number>,
    max: maxByType as Record<ReactionType, number>,
    grand,
    mindPeak,
    frictionPeak,
    durationMs,
  };
}

function formatDuration(ms: number) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s % 60}s`;
}

function PeakCard({
  title,
  emoji,
  color,
  when,
  detail,
  empty,
}: {
  title: string;
  emoji: string;
  color: string;
  when: string;
  detail: string;
  empty: boolean;
}) {
  return (
    <div
      className="card p-5"
      style={{ borderColor: empty ? undefined : `${color}55` }}
    >
      <div className="label">{title}</div>
      <div className="mt-1 flex items-center gap-3">
        <span className="text-3xl">{emoji}</span>
        <div>
          <div className="text-xl font-black" style={{ color: empty ? "#8b8ba7" : color }}>
            {empty ? "—" : when}
          </div>
          <div className="text-xs text-muted">{empty ? "none recorded" : detail}</div>
        </div>
      </div>
    </div>
  );
}
