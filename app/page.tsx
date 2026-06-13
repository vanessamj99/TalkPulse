"use client";

import { useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { REACTION_TYPES, REACTION_META } from "@/lib/config";

interface CreatedTalk {
  talkId: string;
  title: string;
  speaker: string;
  joinCode: string;
  bucketMs: number;
}

export default function CreateTalkPage() {
  const [title, setTitle] = useState("");
  const [speaker, setSpeaker] = useState("");
  const [bucketMs, setBucketMs] = useState(10000);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [talk, setTalk] = useState<CreatedTalk | null>(null);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const joinUrl = talk ? `${origin}/t/${talk.joinCode}` : "";

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/talks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, speaker, bucketMs }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create talk");
      setTalk(data.talk);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col px-5 py-10">
      <header className="mb-10 flex items-center gap-3">
        <div className="grid h-10 w-10 place-items-center rounded-xl bg-gradient-to-br from-mindblown to-fire text-lg">
          💓
        </div>
        <div>
          <h1 className="text-xl font-bold leading-none">TalkPulse</h1>
          <p className="text-sm text-muted">the emotional EKG of a talk</p>
        </div>
      </header>

      {!talk ? (
        <section className="card p-6 sm:p-8">
          <h2 className="text-2xl font-bold">Start a talk</h2>
          <p className="mt-1 text-sm text-muted">
            Create a live session, share the code, and watch your engagement arc
            form in real time.
          </p>

          <form onSubmit={create} className="mt-6 space-y-5">
            <div>
              <label className="label">Talk title</label>
              <input
                className="input mt-1.5"
                placeholder="Scaling DynamoDB to a billion taps"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={140}
                required
                autoFocus
              />
            </div>
            <div>
              <label className="label">Speaker (optional)</label>
              <input
                className="input mt-1.5"
                placeholder="Your name"
                value={speaker}
                onChange={(e) => setSpeaker(e.target.value)}
                maxLength={80}
              />
            </div>
            <div>
              <label className="label">Time resolution</label>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {[
                  { ms: 2000, label: "Demo · 2s" },
                  { ms: 5000, label: "Fast · 5s" },
                  { ms: 10000, label: "Real · 10s" },
                ].map((opt) => (
                  <button
                    type="button"
                    key={opt.ms}
                    onClick={() => setBucketMs(opt.ms)}
                    className={`rounded-xl border px-3 py-2.5 text-sm font-medium transition ${
                      bucketMs === opt.ms
                        ? "border-white/40 bg-white/10"
                        : "border-white/10 hover:bg-white/5"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-xs text-muted">
                Smaller buckets give the live chart faster resolution. Great for demos.
              </p>
            </div>

            {error && (
              <p className="rounded-lg bg-lost/15 px-3 py-2 text-sm text-lost">
                {error}
              </p>
            )}

            <button className="btn-primary w-full" disabled={loading}>
              {loading ? "Creating…" : "Go live →"}
            </button>
          </form>

          <div className="mt-8 flex flex-wrap gap-2">
            {REACTION_TYPES.map((t) => (
              <span
                key={t}
                className="rounded-full border border-white/10 px-3 py-1 text-sm"
              >
                {REACTION_META[t].emoji} {REACTION_META[t].label}
              </span>
            ))}
          </div>
        </section>
      ) : (
        <section className="card p-6 text-center sm:p-8">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-sm font-medium text-muted">
            <span className="h-2 w-2 rounded-full bg-muted" />
            Ready to start
          </div>
          <h2 className="mt-4 text-2xl font-bold">{talk.title}</h2>
          {talk.speaker && (
            <p className="text-sm text-muted">by {talk.speaker}</p>
          )}
          <p className="mt-2 text-xs text-muted">
            Share the code now — open the presenter view and press{" "}
            <span className="font-semibold text-white">Start talk</span> when
            you begin. The timeline zeroes at that moment.
          </p>

          <div className="mx-auto mt-6 w-fit rounded-2xl bg-white p-4">
            <QRCodeSVG value={joinUrl} size={188} />
          </div>

          <p className="mt-5 label">Join code</p>
          <p className="text-4xl font-black tracking-[0.3em]">{talk.joinCode}</p>
          <a
            href={joinUrl}
            className="mt-2 inline-block break-all text-sm text-question hover:underline"
          >
            {joinUrl}
          </a>

          <div className="mt-8 grid gap-3 sm:grid-cols-2">
            <Link href={`/present/${talk.talkId}`} className="btn-primary">
              Open presenter view →
            </Link>
            <Link href={`/t/${talk.joinCode}?preview=1`} className="btn-ghost">
              Preview audience pad
            </Link>
          </div>
        </section>
      )}

      <footer className="mt-auto pt-10 text-center text-xs text-muted">
        Single-table on Amazon DynamoDB · on-demand · write sharded counters
      </footer>
    </main>
  );
}
