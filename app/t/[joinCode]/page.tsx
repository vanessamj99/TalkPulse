"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { REACTION_TYPES, REACTION_META, ReactionType } from "@/lib/config";

interface ResolvedTalk {
  talkId: string;
  title: string;
  speaker: string;
  status: "live" | "ended";
  startedAt: number;
  bucketMs: number;
}

interface Floater {
  id: number;
  emoji: string;
  x: number;
}

export default function AudiencePad({
  params,
}: {
  params: { joinCode: string };
}) {
  const code = params.joinCode.toUpperCase();
  const [talk, setTalk] = useState<ResolvedTalk | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const floaterId = useRef(0);

  useEffect(() => {
    let active = true;
    fetch(`/api/join/${code}`)
      .then((r) => r.json().then((d) => ({ ok: r.ok, d })))
      .then(({ ok, d }) => {
        if (!active) return;
        if (!ok) setError(d.error || "Invalid join code");
        else setTalk(d);
      })
      .catch(() => active && setError("Could not connect"));
    return () => {
      active = false;
    };
  }, [code]);

  const react = useCallback(
    (type: ReactionType) => {
      if (!talk) return;
      // Optimistic UI: bump local count + spawn a floating emoji immediately.
      setCounts((c) => ({ ...c, [type]: (c[type] || 0) + 1 }));
      const id = floaterId.current++;
      setFloaters((f) => [
        ...f,
        { id, emoji: REACTION_META[type].emoji, x: 10 + Math.random() * 80 },
      ]);
      setTimeout(
        () => setFloaters((f) => f.filter((fl) => fl.id !== id)),
        900
      );
      if (navigator.vibrate) navigator.vibrate(12);

      // Fire-and-forget write (pure atomic ADD on the server).
      fetch("/api/react", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          talkId: talk.talkId,
          type,
          startedAt: talk.startedAt,
          bucketMs: talk.bucketMs,
        }),
        keepalive: true,
      }).catch(() => {});
    },
    [talk]
  );

  if (error) {
    return (
      <Centered>
        <div className="card p-8 text-center">
          <div className="text-4xl">🔌</div>
          <h1 className="mt-3 text-xl font-bold">{error}</h1>
          <p className="mt-1 text-sm text-muted">
            Double-check the code <span className="font-mono">{code}</span> with
            your speaker.
          </p>
        </div>
      </Centered>
    );
  }

  if (!talk) {
    return (
      <Centered>
        <div className="animate-pulse text-muted">Joining {code}…</div>
      </Centered>
    );
  }

  if (talk.status === "ended") {
    return (
      <Centered>
        <div className="card p-8 text-center">
          <div className="text-4xl">🎬</div>
          <h1 className="mt-3 text-xl font-bold">{talk.title}</h1>
          <p className="mt-1 text-sm text-muted">
            This talk has ended. Thanks for the energy!
          </p>
        </div>
      </Centered>
    );
  }

  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden px-4 pb-6 pt-5">
      {/* Floating reaction emojis */}
      <div className="pointer-events-none absolute inset-0 z-20">
        {floaters.map((f) => (
          <span
            key={f.id}
            className="absolute bottom-32 animate-floatUp text-4xl"
            style={{ left: `${f.x}%` }}
          >
            {f.emoji}
          </span>
        ))}
      </div>

      <header className="text-center">
        <div className="inline-flex items-center gap-2 rounded-full bg-agree/15 px-3 py-1 text-xs font-medium text-agree">
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-agree" />
          Live
        </div>
        <h1 className="mt-2 line-clamp-2 text-lg font-bold">{talk.title}</h1>
        {talk.speaker && (
          <p className="text-sm text-muted">{talk.speaker}</p>
        )}
      </header>

      <p className="mt-2 text-center text-xs text-muted">
        Tap how you feel — as often as you like
      </p>

      <div className="mt-4 grid flex-1 grid-cols-2 gap-3">
        {REACTION_TYPES.map((type) => {
          const meta = REACTION_META[type];
          return (
            <button
              key={type}
              onClick={() => react(type)}
              className="group relative flex flex-col items-center justify-center gap-2 rounded-3xl border border-white/10 text-white transition active:scale-95"
              style={{
                background: `linear-gradient(160deg, ${meta.color}33, ${meta.color}14)`,
              }}
            >
              <span className="text-5xl transition group-active:animate-pop">
                {meta.emoji}
              </span>
              <span className="text-sm font-semibold">{meta.label}</span>
              {counts[type] ? (
                <span className="absolute right-3 top-3 rounded-full bg-black/30 px-2 py-0.5 text-xs font-bold tabular-nums">
                  {counts[type]}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <footer className="mt-4 text-center text-xs text-muted">
        {total > 0 ? (
          <>You’ve sent <span className="font-bold text-white">{total}</span> reactions</>
        ) : (
          "Anonymous · no login · powered by DynamoDB"
        )}
      </footer>
    </main>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center px-6">{children}</main>
  );
}
