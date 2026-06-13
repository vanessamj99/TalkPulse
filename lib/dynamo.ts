/**
 * TalkPulse — DynamoDB single-table data layer.
 * =============================================
 *
 * EVERYTHING lives in one table (`DYNAMODB_TABLE`, default "TalkPulse"):
 *
 *   PK (S)   partition key
 *   SK (S)   sort key
 *   ttl (N)  epoch-seconds TTL attribute (auto-expiry)
 *   GSI1     GSI1PK (S) / GSI1SK (S)  — join-code lookups
 *   billing  PAY_PER_REQUEST (on-demand) — absorbs live-talk spikes
 *
 * ── Item shapes ───────────────────────────────────────────────────────────
 *
 *  Talk metadata
 *    PK     = TALK#<talkId>
 *    SK     = META
 *    GSI1PK = JOIN#<joinCode>      GSI1SK = TALK#<talkId>
 *    attrs  : title, speaker, status("live"|"ended"), joinCode,
 *             startedAt(ms), endedAt(ms?), bucketMs
 *
 *  Reaction aggregate bucket  (write-sharded atomic counter — the core idea)
 *    PK     = TALK#<talkId>
 *    SK     = AGG#<bucketIndex(6)>#<reactionType>#<shard>
 *    attrs  : count(N), ttl(N)
 *
 * ── Access patterns (each maps to one exported function below) ─────────────
 *   1. Create / read talk meta .......... createTalk / getTalk    (Put / GetItem)
 *   2. Resolve join code -> talk ........ resolveJoinCode         (Query GSI1)
 *   3. Record a reaction ................ recordReaction          (UpdateItem ADD)
 *   4. Live timeline (recent window) .... queryTimeline           (Query + sum shards)
 *   5. Post-talk heatmap (full range) ... queryTimeline (full)    (Query + sum shards)
 *   6. End a talk ....................... endTalk                 (UpdateItem)
 *   (Auto-expire is handled by DynamoDB TTL on `ttl`.)
 */

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import {
  REACTION_TYPES,
  ReactionType,
  SHARD_COUNT,
  DEFAULT_BUCKET_MS,
  padBucket,
  computeBucketIndex,
  makeJoinCode,
  makeTalkId,
} from "./config";

// ── Client (singleton across warm lambda invocations) ──────────────────────

export const TABLE = process.env.DYNAMODB_TABLE || "TalkPulse";
export const GSI1 = "GSI1";

let _doc: DynamoDBDocumentClient | null = null;

/**
 * Lazily build a DocumentClient. Credentials/region come from the standard
 * AWS env vars (AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY) — the
 * SDK's default provider chain — so the code is source-agnostic and never
 * hardcodes secrets.
 */
export function doc(): DynamoDBDocumentClient {
  if (_doc) return _doc;
  const client = new DynamoDBClient({
    region: process.env.AWS_REGION || "us-east-1",
  });
  _doc = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });
  return _doc;
}

// ── Key builders (single source of truth for the key schema) ───────────────

const pkTalk = (talkId: string) => `TALK#${talkId}`;
const skMeta = () => "META";
const gsi1Join = (code: string) => `JOIN#${code.toUpperCase()}`;
const skAgg = (bucketIndex: number, type: ReactionType, shard: number) =>
  `AGG#${padBucket(bucketIndex)}#${type}#${shard}`;
/** SK prefix that bounds a single bucket's items, used for range queries. */
const skAggBucketLo = (bucketIndex: number) => `AGG#${padBucket(bucketIndex)}`;
const skAggBucketHi = (bucketIndex: number) => `AGG#${padBucket(bucketIndex)}#~`; // '~' sorts after type/shard

const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

// ── Types ──────────────────────────────────────────────────────────────────

export interface Talk {
  talkId: string;
  title: string;
  speaker: string;
  status: "live" | "ended";
  joinCode: string;
  startedAt: number;
  endedAt?: number;
  bucketMs: number;
}

/** One timeline data point: per bucket, the summed count for each reaction type. */
export interface TimelineBucket {
  bucketIndex: number;
  /** Absolute ms timestamp at the START of this bucket. */
  t: number;
  counts: Record<ReactionType, number>;
  total: number;
}

// ── Access pattern 1: create / read talk meta ──────────────────────────────

export async function createTalk(input: {
  title: string;
  speaker?: string;
  bucketMs?: number;
}): Promise<Talk> {
  const talk: Talk = {
    talkId: makeTalkId(),
    title: input.title.trim().slice(0, 140) || "Untitled talk",
    speaker: (input.speaker || "").trim().slice(0, 80),
    status: "live",
    joinCode: makeJoinCode(),
    startedAt: Date.now(),
    bucketMs: input.bucketMs && input.bucketMs > 0 ? input.bucketMs : DEFAULT_BUCKET_MS,
  };

  await doc().send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        PK: pkTalk(talk.talkId),
        SK: skMeta(),
        GSI1PK: gsi1Join(talk.joinCode),
        GSI1SK: pkTalk(talk.talkId),
        ...talk,
      },
      // Defensive: never clobber an existing talk id.
      ConditionExpression: "attribute_not_exists(PK)",
    })
  );

  return talk;
}

/** GetItem PK=TALK#id, SK=META. */
export async function getTalk(talkId: string): Promise<Talk | null> {
  const res = await doc().send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: pkTalk(talkId), SK: skMeta() },
    })
  );
  return (res.Item as Talk | undefined) ?? null;
}

// ── Access pattern 2: resolve join code -> talk (Query GSI1) ───────────────

export async function resolveJoinCode(joinCode: string): Promise<Talk | null> {
  const res = await doc().send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: GSI1,
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": gsi1Join(joinCode) },
      Limit: 1,
    })
  );
  const item = res.Items?.[0] as Talk | undefined;
  return item ?? null;
}

// ── Access pattern 3: record a reaction (atomic ADD on a random shard) ──────

/**
 * The hot write path. Pure `UpdateItem ADD count :one` — never a
 * read-modify-write. A random shard suffix spreads concurrent writes for the
 * same (bucket,type) across SHARD_COUNT partitions so no single partition key
 * becomes hot. Returns the chosen shard/bucket for optional client feedback.
 *
 * `bucketIndex` is computed by the caller from the talk's startedAt + bucketMs
 * (passed through from the join step) so this path needs ZERO reads.
 */
export async function recordReaction(params: {
  talkId: string;
  type: ReactionType;
  bucketIndex: number;
  /** TTL anchor; defaults to now. Real expiry is anchored to talk end + 30d. */
  ttlAnchorMs?: number;
}): Promise<{ shard: number; bucketIndex: number }> {
  const shard = Math.floor(Math.random() * SHARD_COUNT);
  const anchor = params.ttlAnchorMs ?? Date.now();
  const ttl = Math.floor(anchor / 1000) + THIRTY_DAYS_S;

  await doc().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: {
        PK: pkTalk(params.talkId),
        SK: skAgg(params.bucketIndex, params.type, shard),
      },
      UpdateExpression: "ADD #c :one SET #ttl = if_not_exists(#ttl, :ttl)",
      ExpressionAttributeNames: { "#c": "count", "#ttl": "ttl" },
      ExpressionAttributeValues: { ":one": 1, ":ttl": ttl },
    })
  );

  return { shard, bucketIndex: params.bucketIndex };
}

// ── Access patterns 4 & 5: timeline / heatmap (Query + sum across shards) ───

/**
 * Query aggregate buckets for a talk and fold the sharded items back into one
 * point per (bucketIndex, reactionType).
 *
 * - Pattern 4 (live): pass a recent `fromBucket`/`toBucket` window so the
 *   presenter only pulls the tail of the timeline each poll.
 * - Pattern 5 (recap): omit the window to read the whole talk for the heatmap.
 *
 * Uses `SK BETWEEN` over the zero-padded bucket range (begins_with(AGG#) for
 * the full range), which is a single tight partition query — no scans.
 */
export async function queryTimeline(
  talk: Talk,
  opts: { fromBucket?: number; toBucket?: number } = {}
): Promise<TimelineBucket[]> {
  const hasWindow =
    typeof opts.fromBucket === "number" && typeof opts.toBucket === "number";

  const keyCond = hasWindow
    ? "PK = :pk AND SK BETWEEN :lo AND :hi"
    : "PK = :pk AND begins_with(SK, :agg)";

  const values = hasWindow
    ? {
        ":pk": pkTalk(talk.talkId),
        ":lo": skAggBucketLo(opts.fromBucket!),
        ":hi": skAggBucketHi(opts.toBucket!),
      }
    : { ":pk": pkTalk(talk.talkId), ":agg": "AGG#" };

  // Accumulate across pages and shards.
  const byBucket = new Map<number, TimelineBucket>();
  let ExclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const res = await doc().send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: keyCond,
        ExpressionAttributeValues: values,
        ExclusiveStartKey,
      })
    );

    for (const item of res.Items ?? []) {
      // SK = AGG#<bucket>#<type>#<shard>
      const parts = String(item.SK).split("#");
      if (parts.length < 4) continue;
      const bucketIndex = Number(parts[1]);
      const type = parts[2] as ReactionType;
      const count = Number(item.count) || 0;
      if (!REACTION_TYPES.includes(type)) continue;

      let bucket = byBucket.get(bucketIndex);
      if (!bucket) {
        bucket = {
          bucketIndex,
          t: talk.startedAt + bucketIndex * talk.bucketMs,
          counts: emptyCounts(),
          total: 0,
        };
        byBucket.set(bucketIndex, bucket);
      }
      bucket.counts[type] += count; // sum shards for this (bucket,type)
      bucket.total += count;
    }

    ExclusiveStartKey = res.LastEvaluatedKey as
      | Record<string, unknown>
      | undefined;
  } while (ExclusiveStartKey);

  return Array.from(byBucket.values()).sort(
    (a, b) => a.bucketIndex - b.bucketIndex
  );
}

// ── Access pattern 6: end a talk ───────────────────────────────────────────

export async function endTalk(talkId: string): Promise<Talk | null> {
  const res = await doc().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: pkTalk(talkId), SK: skMeta() },
      UpdateExpression: "SET #s = :ended, endedAt = :now",
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: { "#s": "status" },
      ExpressionAttributeValues: { ":ended": "ended", ":now": Date.now() },
      ReturnValues: "ALL_NEW",
    })
  );
  return (res.Attributes as Talk | undefined) ?? null;
}

// ── helpers ─────────────────────────────────────────────────────────────────

export function emptyCounts(): Record<ReactionType, number> {
  return {
    MINDBLOWN: 0,
    AGREE: 0,
    FIRE: 0,
    CONFUSED: 0,
    LOST: 0,
    QUESTION: 0,
  };
}

/** Re-export so callers compute bucket indices consistently. */
export { computeBucketIndex };
