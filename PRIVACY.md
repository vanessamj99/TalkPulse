# Privacy and threat model

TalkPulse is public infrastructure for live rooms: town halls, union assemblies, classrooms, and community gatherings. People in those rooms can face retaliation if a tool records who dissented. This document says what the software protects today, what it does not, and what the [2027–2028 roadmap](ROADMAP.md) changes.

The same promises are summarized for participants at [`/privacy`](app/privacy/page.tsx) in the running app.

## Assets

- The fact that a particular person signaled confusion, dissent, or a question.
- The optional facilitator name and the session topic (these are public to everyone in the room by design).
- Network identity (IP address, device) that could tie a tap to a person after the meeting.

## Adversaries

| Who | What they want |
| --- | --- |
| Employer, dean, chair, or landlord | A list of who challenged them in the room |
| Moderator with database access | The ability to see, or quietly erase, individual submissions |
| Commercial feedback vendor | Profiles, contact lists, and cross-meeting tracking |
| Network observer on venue Wi-Fi | Which device sent which request |
| Cloud operator (current demo: Vercel and AWS) | Infrastructure logs that the application itself does not keep |

## What the current design does

Participation is anonymous at the application layer.

- There are no accounts and no participant roster.
- The browser does not set tracking cookies or write an identity to `localStorage`. A review of the app found no analytics scripts.
- Each reaction is an atomic increment of a time-bucket counter (`lib/dynamo.ts`). The database stores counts, not a row per person.
- Join is a code lookup. The client keeps no session token. Refreshing the page does not identify a returning participant to the app.
- Next.js telemetry is disabled (`NEXT_TELEMETRY_DISABLED=1`).

A best-effort rate limiter (`lib/ratelimit.ts`) may hold a client IP in process memory for about a minute, then drop it. That value is not written beside the counters and is not logged by TalkPulse. It is still network identity on the server. Blind-token rate limiting is the planned replacement.

Aggregate counter items expire 30 days after they are written (DynamoDB TTL). Room metadata is not wiped when the facilitator closes the room. Automatic wipe-on-close is a roadmap item, and the privacy page says so.

## What this does not protect against

- **A host who runs the server** can see request metadata the platform or reverse proxy records, even though TalkPulse does not copy it into the room. Self-hosting moves that trust from a vendor to the organization holding the meeting.
- **Venue Wi-Fi and TLS terminators** can observe connections. TalkPulse does not add cover traffic or mix clients.
- **Someone watching the facilitator screen** sees live totals. Totals can still be identifying in a very small room (a single tap is visible as a jump of one). The product does not claim differential privacy.
- **The moderator can end a room.** They cannot edit individual taps, because individual taps are not stored. They also cannot yet be stopped from deleting a future text question, because text questions are not stored yet. Signed append-only logs are how that guarantee will be made once questions are text.
- **Cryptographic anonymity is not implemented.** There are no blind tokens and no Merkle audit log in this repository today.

## Data inventory

| Data | Stored? | Tied to a person? |
| --- | --- | --- |
| Session topic | Yes | Public to the room |
| Facilitator name (optional) | Yes | The organizer, not the participants |
| Join code | Yes | Shared secret for the room, not an identity |
| Reaction counts per time bucket | Yes, sharded counters | No |
| Question text | No | — |
| Account, email, name of participant | No | — |
| Cookie or localStorage identity | No | — |
| IP address in the database or app logs | No | Held briefly in memory for rate limiting only |
| Third-party analytics | No | — |

## Reporting

Security and privacy issues can be opened on the [GitHub repository](https://github.com/vanessamj99/TalkPulse). Please avoid including a real meeting's join code or facilitator name in a public issue.
