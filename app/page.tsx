"use client";

import { useState } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { REACTION_TYPES, REACTION_META } from "@/lib/config";
import { PrivacyBadge } from "@/components/PrivacyBadge";
import { TrustFooter } from "@/components/TrustFooter";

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
      if (!res.ok) throw new Error(data.error || "Failed to create room");
      setTalk(data.talk);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col px-5 py-10">
      <header className="mb-5 flex items-center gap-3">
        <div className="grid h-12 w-12 place-items-center rounded-xl bg-gradient-to-br from-mindblown to-fire text-2xl">
          💓
        </div>
        <div>
          <h1 className="text-3xl font-bold leading-none">TalkPulse</h1>
          <p className="mt-1.5 text-sm font-medium uppercase tracking-wider text-muted">
            Public infrastructure
          </p>
        </div>
      </header>

      <h2 className="max-w-xl text-2xl font-semibold leading-snug text-white sm:text-3xl">
        Open-source, zero-surveillance live consensus and dissent.
      </h2>
      <p className="mb-10 mt-3 max-w-xl text-lg leading-relaxed text-white/80">
        Real-time feedback and Q&A for town halls, union meetings, classrooms,
        and community assemblies—with no accounts, no tracking cookies, and no
        vendor lock-in.
      </p>

      {!talk ? (
        <section className="card p-6 sm:p-8">
          <h2 className="text-3xl font-bold">Start a live room</h2>
          <p className="mt-2 text-base text-muted">
            Open a room for a town hall, union meeting, classroom, or community
            assembly. Share a code. No one creates an account.
          </p>

          <p className="mt-5 text-base leading-relaxed text-muted">
            <span className="font-semibold text-white">Create a room</span>
            <span aria-hidden="true" className="px-1.5 text-muted">→</span>
            participants join via code with zero accounts
            <span aria-hidden="true" className="px-1.5 text-muted">→</span>
            surface live consensus, confusion, and questions in real time
          </p>

          <form onSubmit={create} className="mt-6 space-y-5">
            <div>
              <label className="label text-sm">Session or assembly topic</label>
              <input
                className="input mt-1.5"
                placeholder="Tenant union: rent stabilization vote"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={140}
                required
                autoFocus
              />
            </div>
            <div>
              <label className="label text-sm">Facilitator / Organizer (optional)</label>
              <input
                className="input mt-1.5"
                placeholder="Optional — not shown to identify participants"
                value={speaker}
                onChange={(e) => setSpeaker(e.target.value)}
                maxLength={80}
              />
            </div>
            <div>
              <label className="label text-sm">Time resolution</label>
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
                    className={`flex min-h-[2.75rem] items-center justify-center rounded-xl border px-3 py-2.5 text-base font-medium transition ${
                      bucketMs === opt.ms
                        ? "border-white/40 bg-white/10"
                        : "border-white/10 hover:bg-white/5"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-sm text-muted">
                Smaller buckets give the live chart faster resolution. Great for demos.
              </p>
            </div>

            {error && (
              <p className="rounded-lg bg-lost/15 px-3 py-2 text-base text-lost">
                {error}
              </p>
            )}

            <div className="flex justify-center">
              <PrivacyBadge />
            </div>

            <button
              className="btn-primary w-full min-h-[2.75rem] text-base"
              disabled={loading}
            >
              {loading ? "Creating…" : "Go live →"}
            </button>
          </form>

          <div className="mt-8 flex flex-wrap gap-2">
            {REACTION_TYPES.map((t) => (
              <span
                key={t}
                className="rounded-full border border-white/10 px-3.5 py-1.5 text-base"
              >
                {REACTION_META[t].emoji} {REACTION_META[t].label}
              </span>
            ))}
          </div>
        </section>
      ) : (
        <section className="card p-6 text-center sm:p-8">
          <div className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3.5 py-1.5 text-base font-medium text-muted">
            <span className="h-2 w-2 rounded-full bg-muted" />
            Ready to start
          </div>
          <h2 className="mt-4 text-3xl font-bold">{talk.title}</h2>
          {talk.speaker && (
            <p className="text-base text-muted">Facilitated by {talk.speaker}</p>
          )}
          <p className="mt-3 text-sm text-muted">
            Share the code, open the facilitator view, and press{" "}
            <span className="font-semibold text-white">Start the room</span> when
            you begin. The timeline zeroes at that moment.
          </p>

          <div className="mx-auto mt-6 w-fit rounded-2xl bg-white p-4">
            <QRCodeSVG value={joinUrl} size={188} />
          </div>

          <p className="mt-5 label text-sm">Join code</p>
          <p className="text-5xl font-black tracking-[0.3em]">{talk.joinCode}</p>
          <a
            href={joinUrl}
            className="mt-2 inline-block break-all text-base text-question hover:underline"
          >
            {joinUrl}
          </a>

          <div className="mt-8 grid gap-3 sm:grid-cols-2">
            <Link
              href={`/present/${talk.talkId}`}
              className="btn-primary min-h-[2.75rem] text-base"
            >
              Open facilitator view →
            </Link>
            <Link
              href={`/t/${talk.joinCode}?preview=1`}
              className="btn-ghost min-h-[2.75rem] text-base"
            >
              Preview participant pad
            </Link>
          </div>
          <div className="mt-6 flex justify-center">
            <PrivacyBadge />
          </div>
        </section>
      )}

      <TrustFooter />
    </main>
  );
}
