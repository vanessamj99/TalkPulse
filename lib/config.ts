/**
 * Shared TalkPulse constants and small pure helpers.
 *
 * Kept dependency-free so it can be imported from React client components,
 * API route handlers, and the standalone scripts alike.
 */

/** The six audience reaction types. Order is the canonical display order. */
export const REACTION_TYPES = [
  "MINDBLOWN",
  "AGREE",
  "FIRE",
  "CONFUSED",
  "LOST",
  "QUESTION",
] as const;

export type ReactionType = (typeof REACTION_TYPES)[number];

export function isReactionType(v: unknown): v is ReactionType {
  return typeof v === "string" && (REACTION_TYPES as readonly string[]).includes(v);
}

/**
 * Write-sharding factor. Every reaction write picks a random shard in
 * [0, SHARD_COUNT), so a hot talk spreads its counter writes across this many
 * physical items (and therefore partitions) instead of hammering one.
 * Reads sum across all shards. 10 balances write spread vs. read fan-out for
 * talk-scale traffic.
 */
export const SHARD_COUNT = 10;

/** Default time-bucket width for a new talk (ms). Configurable per talk. */
export const DEFAULT_BUCKET_MS = 10_000;

/** Presentation metadata for each reaction type (emoji, label, color, friction flag). */
export const REACTION_META: Record<
  ReactionType,
  { emoji: string; label: string; color: string; friction: boolean }
> = {
  MINDBLOWN: { emoji: "🤯", label: "Mind blown", color: "#a855f7", friction: false },
  AGREE: { emoji: "👍", label: "Agree", color: "#22c55e", friction: false },
  FIRE: { emoji: "🔥", label: "Fire", color: "#f97316", friction: false },
  CONFUSED: { emoji: "😕", label: "Confused", color: "#eab308", friction: true },
  LOST: { emoji: "😵", label: "Lost", color: "#ef4444", friction: true },
  QUESTION: { emoji: "🙋", label: "Question", color: "#38bdf8", friction: false },
};

/** Bucket indices are zero-padded to this width so SKs sort lexically == numerically. */
export const BUCKET_PAD = 6;

export function padBucket(index: number): string {
  return String(Math.max(0, Math.floor(index))).padStart(BUCKET_PAD, "0");
}

/**
 * Map an absolute timestamp to a talk-relative bucket index.
 * bucketIndex = floor((now - startedAt) / bucketMs), never negative.
 */
export function computeBucketIndex(
  startedAt: number,
  bucketMs: number,
  now: number = Date.now()
): number {
  if (!bucketMs || bucketMs <= 0) return 0;
  return Math.max(0, Math.floor((now - startedAt) / bucketMs));
}

/** 6-char join code (no ambiguous chars like O/0/I/1). */
const JOIN_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export function makeJoinCode(len = 6): string {
  let out = "";
  for (let i = 0; i < len; i++) {
    out += JOIN_ALPHABET[Math.floor(Math.random() * JOIN_ALPHABET.length)];
  }
  return out;
}

/** URL-safe-ish short talk id. */
export function makeTalkId(): string {
  return (
    Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  ).toLowerCase();
}
