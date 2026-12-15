import type { Metadata } from "next";
import Link from "next/link";
import { GITHUB_REPO_URL, SITE_DESCRIPTION } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy — TalkPulse",
  description: SITE_DESCRIPTION,
};

export default function PrivacyPage() {
  return (
    <main className="mx-auto min-h-screen max-w-2xl px-5 py-10">
      <p className="text-sm font-medium uppercase tracking-wider text-muted">
        <Link href="/" className="hover:text-white">
          TalkPulse
        </Link>
      </p>
      <h1 className="mt-3 text-3xl font-bold leading-tight">
        Privacy and zero-PII data model
      </h1>
      <p className="mt-4 text-lg leading-relaxed text-white/85">
        TalkPulse is non-commercial public infrastructure for live rooms. It
        records how a room responds, not who responded.
      </p>

      <section className="card mt-8 p-6 sm:p-8">
        <h2 className="text-xl font-semibold">What a room stores</h2>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-base leading-relaxed text-white/85">
          <li>The session topic and an optional facilitator name.</li>
          <li>A short join code and whether the room is in the lobby, live, or closed.</li>
          <li>
            Anonymous tallies: how many times each reaction (agree, confused,
            question, and the rest) was tapped in each time bucket.
          </li>
        </ul>
        <p className="mt-4 text-base leading-relaxed text-muted">
          A tap increments a counter. It is not stored as an event with a
          person, device, or account attached. There is no participant list.
        </p>
      </section>

      <section className="card mt-4 p-6 sm:p-8">
        <h2 className="text-xl font-semibold">What TalkPulse does not do</h2>
        <ul className="mt-4 list-disc space-y-2 pl-5 text-base leading-relaxed text-white/85">
          <li>No user accounts, logins, or profiles.</li>
          <li>No tracking cookies and no localStorage identity.</li>
          <li>
            No third-party analytics, advertising, or Next.js telemetry
            (telemetry is disabled in the app scripts and the container).
          </li>
          <li>
            No IP addresses written to the database or to application logs.
            Joining and reacting are ordinary HTTP requests with no session
            cookie.
          </li>
        </ul>
        <p className="mt-4 text-base leading-relaxed text-muted">
          The reaction route keeps a best-effort rate limit in server memory,
          sometimes keyed by IP, and drops idle entries after about a minute.
          That memory is not a log and is not shared with a vendor. Replacing
          it with blind tokens, so abuse control does not use network identity,
          is on the{" "}
          <a
            href={`${GITHUB_REPO_URL}/blob/main/ROADMAP.md`}
            className="text-question hover:underline"
          >
            roadmap
          </a>
          .
        </p>
      </section>

      <section className="card mt-4 p-6 sm:p-8">
        <h2 className="text-xl font-semibold">How long data lasts</h2>
        <p className="mt-4 text-base leading-relaxed text-white/85">
          Aggregate counters carry an automatic expiration of 30 days from the
          write. Room metadata (topic, optional facilitator name, join code,
          start and end times) currently remains until it is removed. Wiping
          the whole room, including metadata, when the facilitator closes it is
          the next retention milestone — not the behavior of the live demo
          today.
        </p>
        <p className="mt-3 text-base leading-relaxed text-muted">
          Hosting this demo on Vercel and Amazon DynamoDB means those providers
          can see ordinary infrastructure metadata (for example connection
          logs) even though TalkPulse does not copy it into the room. Running
          the app yourself is how a union, school, or town avoids that vendor
          path. See the repository for the Docker scaffold and the database
          adapter still to be built.
        </p>
      </section>

      <section className="card mt-4 p-6 sm:p-8">
        <h2 className="text-xl font-semibold">Who this is meant to protect</h2>
        <p className="mt-4 text-base leading-relaxed text-white/85">
          A worker in a union meeting, a student in a classroom, or a neighbor
          at a town hall should be able to signal confusion or dissent without
          handing a vendor, an employer, or a moderator a list of who tapped
          what. TalkPulse does not deanonymize taps because it never attaches
          them to a person. It does not yet offer cryptographic anonymity
          against a network observer or a host who controls the server. That
          limit is written down in{" "}
          <a
            href={`${GITHUB_REPO_URL}/blob/main/PRIVACY.md`}
            className="text-question hover:underline"
          >
            PRIVACY.md
          </a>
          .
        </p>
      </section>

      <p className="mt-8 text-sm text-muted">
        <Link href="/" className="text-question hover:underline">
          Start a live room
        </Link>
        <span aria-hidden="true"> · </span>
        <a
          href={GITHUB_REPO_URL}
          className="text-question hover:underline"
          rel="noreferrer"
          target="_blank"
        >
          Source (Apache-2.0)
        </a>
      </p>
    </main>
  );
}
