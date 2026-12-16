"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { REACTION_TYPES, REACTION_META, ReactionType } from "@/lib/config";
import { PrivacyBadge } from "@/components/PrivacyBadge";

type TalkStatus = "lobby" | "live" | "ended";

interface ResolvedTalk {
  talkId: string;
  title: string;
  speaker: string;
  status: TalkStatus;
  startedAt?: number | null;
  bucketMs: number;
}

interface Floater {
  id: number;
  emoji: string;
  x: number;
}

const STATUS_POLL_MS = 2500;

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
  const [isPreview, setIsPreview] = useState(false);
  const floaterId = useRef(0);

  // When the speaker opens this from their own QR screen we tag the URL with
  // ?preview=1, so we can offer a way back to the QR (hidden from real audience).
  useEffect(() => {
    if (typeof window !== "undefined") {
      setIsPreview(new URLSearchParams(window.location.search).has("preview"));
    }
  }, []);

  // Resolve the join code, then keep polling its status so the pad flips from
  // "waiting" -> live -> ended on its own. Polling stops once ended.
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;

    let misses = 0;

    const poll = async () => {
      try {
        const res = await fetch(`/api/join/${code}`, { cache: "no-store" });
        const d = await res.json();
        if (!active) return;
        if (!res.ok) {
          misses += 1;
          if (misses < 8) {
            timer = setTimeout(poll, STATUS_POLL_MS);
            return;
          }
          setError(d.error || "Invalid join code");
          return;
        }
        misses = 0;
        setError(null);
        setTalk(d as ResolvedTalk);
        // Keep polling while not ended (catches lobby -> live and live -> ended).
        if (d.status !== "ended") {
          timer = setTimeout(poll, STATUS_POLL_MS);
        }
      } catch {
        if (active) timer = setTimeout(poll, STATUS_POLL_MS);
      }
    };
    poll();

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [code]);

  const live = talk?.status === "live";

  const react = useCallback(
    (type: ReactionType) => {
      // Only accept taps while the talk is live and has a real start clock.
      if (!talk || talk.status !== "live" || typeof talk.startedAt !== "number") {
        return;
      }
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
            the facilitator.
          </p>
          <div className="mt-4 flex justify-center">
            <PrivacyBadge />
          </div>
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
        {isPreview && <BackToQR talkId={talk.talkId} />}
        <div className="card p-8 text-center">
          <div className="text-4xl">🎬</div>
          <h1 className="mt-3 text-xl font-bold">{talk.title}</h1>
          <p className="mt-1 text-sm text-muted">
            This room has closed. Thanks for taking part.
          </p>
          <div className="mt-4 flex justify-center">
            <PrivacyBadge />
          </div>
        </div>
      </Centered>
    );
  }

  const total = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <main className="relative flex min-h-screen flex-col overflow-hidden px-4 pb-6 pt-5">
      {isPreview && <BackToQR talkId={talk.talkId} />}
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
        {live ? (
          <div className="inline-flex items-center gap-2 rounded-full bg-agree/15 px-3 py-1 text-xs font-medium text-agree">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-agree" />
            Live
          </div>
        ) : (
          <div className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-medium text-muted">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-muted" />
            Waiting to start
          </div>
        )}
        <h1 className="mt-2 line-clamp-2 text-lg font-bold">{talk.title}</h1>
        {talk.speaker && <p className="text-sm text-muted">{talk.speaker}</p>}
      </header>

      <div className="mt-3 flex justify-center">
        <PrivacyBadge />
      </div>

      <p className="mt-2 text-center text-xs text-muted">
        {live
          ? "Tap to show consensus, confusion, or a question. No account, no name."
          : "Waiting for the room to open…"}
      </p>

      <div className="relative mt-4 grid flex-1 grid-cols-2 gap-3">
        {!live && (
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
            <div className="rounded-full bg-black/55 px-4 py-2 text-sm font-medium text-white backdrop-blur-sm">
              ⏳ Reactions open when the facilitator starts the room
            </div>
          </div>
        )}
        {REACTION_TYPES.map((type) => {
          const meta = REACTION_META[type];
          return (
            <button
              key={type}
              onClick={() => react(type)}
              disabled={!live}
              aria-disabled={!live}
              className={`group relative flex flex-col items-center justify-center gap-2 rounded-3xl border border-white/10 text-white transition ${
                live ? "active:scale-95" : "opacity-40 grayscale"
              }`}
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
          <>
            You’ve sent <span className="font-bold text-white">{total}</span>{" "}
            reactions · nothing here is tied to your name
          </>
        ) : (
          <>
            Anonymous participation ·{" "}
            <Link href="/privacy" className="text-question hover:underline">
              Privacy
            </Link>
          </>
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

/** Speaker-only shortcut back to the session's QR (presenter view). */
function BackToQR({ talkId }: { talkId: string }) {
  return (
    <Link
      href={`/present/${talkId}`}
      className="fixed left-4 top-4 z-30 rounded-full border border-white/15 bg-black/40 px-3.5 py-1.5 text-sm font-medium text-muted backdrop-blur hover:bg-white/10 hover:text-white"
    >
      ← Back to QR code
    </Link>
  );
}
