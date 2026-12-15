/**
 * TalkPulse — DynamoDB single-table data layer.
 *
 * This module is the working engine behind `lib/storage` (SessionRepository).
 * API routes call `getSessionRepository()`, which binds these functions when
 * STORAGE_DRIVER=dynamodb. The default driver is SQLite. Do not change the key scheme or the
 * atomic ADD / shard-sum path from the UI refactor — live rooms depend on it.
 * =============================================
 *
 * EVERYTHING lives in one pre-provisioned table (the Vercel AWS Databases
 * integration creates it and injects its config via env):
 *
 *   DYNAMODB_TABLE_NAME            table name
 *   DYNAMODB_TABLE_PARTITION_KEY  partition-key ATTRIBUTE NAME
 *   DYNAMODB_TABLE_SORT_KEY       sort-key ATTRIBUTE NAME
 *   AWS_REGION / AWS_ROLE_ARN     region + IAM role for OIDC auth
 *
 * Auth is role-based via Vercel OIDC (no static access keys): we hand the SDK
 * `awsCredentialsProvider({ roleArn: AWS_ROLE_ARN })`, which works on Vercel and
 * locally when a `VERCEL_OIDC_TOKEN` is present (pulled via `vercel env pull`).
 *
 * The key ATTRIBUTE NAMES come from env, but the composite key VALUE scheme is
 * ours (`TALK#<id>` / `META`, `AGG#<bucket>#<type>#<shard>`, `JOIN#<code>`).
 *
 * ── Item shapes ───────────────────────────────────────────────────────────
 *
 *  Talk metadata
 *    <pk> = TALK#<talkId>      <sk> = META
 *    attrs: title, speaker, status("live"|"ended"), joinCode,
 *           startedAt(ms), endedAt(ms?), bucketMs
 *
 *  Join-code mapping  (replaces the old GSI1 — table has no secondary index)
 *    <pk> = JOIN#<joinCode>    <sk> = JOIN
 *    attrs: talkId
 *
 *  Reaction aggregate bucket  (write-sharded atomic counter — the core idea)
 *    <pk> = TALK#<talkId>
 *    <sk> = AGG#<bucketIndex(6)>#<reactionType>#<shard>
 *    attrs: count(N), ttl(N)
 *
 * ── Access patterns (each maps to one exported function below) ─────────────
 *   1. Create / read talk meta .......... createTalk / getTalk    (Put / GetItem)
 *   2. Resolve join code -> talk ........ resolveJoinCode         (GetItem mapping)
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
import { awsCredentialsProvider } from "@vercel/functions/oidc";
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

// ── Table + key-attribute names (from the Vercel integration's env) ─────────
//
// IMPORTANT: these are read LAZILY (at call time), never captured at module
// load. The standalone scripts load `.env.local` via dotenv in their body,
// which runs AFTER static imports are evaluated — so reading env at import
// time would capture the fallbacks instead of the real values.

function tableName(): string {
  return (
    process.env.DYNAMODB_TABLE_NAME || process.env.DYNAMODB_TABLE || "TalkPulse"
  );
}
/** The actual attribute NAME of the table's partition key (e.g. "PK"). */
function pkAttr(): string {
  return process.env.DYNAMODB_TABLE_PARTITION_KEY || "PK";
}
/** The actual attribute NAME of the table's sort key (e.g. "SK"). */
function skAttr(): string {
  return process.env.DYNAMODB_TABLE_SORT_KEY || "SK";
}

// ── Client (singleton across warm lambda invocations) ──────────────────────

let _doc: DynamoDBDocumentClient | null = null;

/**
 * Lazily build a DocumentClient using Vercel OIDC role assumption. No secrets
 * are ever hardcoded or read from static keys — the credential provider
 * exchanges the request's OIDC token for temporary creds for AWS_ROLE_ARN.
 */
export function doc(): DynamoDBDocumentClient {
  if (_doc) return _doc;
  const region = process.env.AWS_REGION || "us-east-1";
  const roleArn = process.env.AWS_ROLE_ARN;

  const client = new DynamoDBClient({
    region,
    // If a role ARN is present, assume it via OIDC; otherwise fall back to the
    // default provider chain (useful for non-Vercel/local-IAM setups).
    ...(roleArn
      ? { credentials: awsCredentialsProvider({ roleArn }) }
      : {}),
  });
  _doc = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true },
  });
  return _doc;
}

// ── Key helpers (single source of truth for the key schema) ────────────────

/** Build a primary-key object using the table's real attribute names. */
function key(pk: string, sk: string): Record<string, string> {
  return { [pkAttr()]: pk, [skAttr()]: sk };
}

const pkTalk = (talkId: string) => `TALK#${talkId}`;
const SK_META = "META";
const pkJoin = (code: string) => `JOIN#${code.toUpperCase()}`;
const SK_JOIN = "JOIN";
const skAgg = (bucketIndex: number, type: ReactionType, shard: number) =>
  `AGG#${padBucket(bucketIndex)}#${type}#${shard}`;
/** SK bounds for a single bucket's items, used for range queries. */
const skAggBucketLo = (bucketIndex: number) => `AGG#${padBucket(bucketIndex)}`;
const skAggBucketHi = (bucketIndex: number) => `AGG#${padBucket(bucketIndex)}#~`; // '~' sorts after type/shard

const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

// ── Types ──────────────────────────────────────────────────────────────────

export type TalkStatus = "lobby" | "live" | "ended";

export interface Talk {
  talkId: string;
  title: string;
  speaker: string;
  status: TalkStatus;
  joinCode: string;
  /** Unset while in "lobby"; set to the real content start when started. */
  startedAt?: number;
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
  // New talks open in "lobby": joinCode + bucketMs are fixed now, but the
  // timeline clock (startedAt) is deliberately NOT set until startTalk(), so
  // bucket 0 lines up with the real content start rather than creation time.
  const talk: Talk = {
    talkId: makeTalkId(),
    title: input.title.trim().slice(0, 140) || "Untitled talk",
    speaker: (input.speaker || "").trim().slice(0, 80),
    status: "lobby",
    joinCode: makeJoinCode(),
    bucketMs: input.bucketMs && input.bucketMs > 0 ? input.bucketMs : DEFAULT_BUCKET_MS,
  };

  await Promise.all([
    // Meta item.
    doc().send(
      new PutCommand({
        TableName: tableName(),
        Item: { ...key(pkTalk(talk.talkId), SK_META), ...talk },
        ConditionExpression: "attribute_not_exists(#pk)",
        ExpressionAttributeNames: { "#pk": pkAttr() },
      })
    ),
    // Join-code mapping item (replaces the GSI1 lookup).
    doc().send(
      new PutCommand({
        TableName: tableName(),
        Item: { ...key(pkJoin(talk.joinCode), SK_JOIN), talkId: talk.talkId },
      })
    ),
  ]);

  return talk;
}

/** GetItem <pk>=TALK#id, <sk>=META. */
export async function getTalk(talkId: string): Promise<Talk | null> {
  const res = await doc().send(
    new GetCommand({ TableName: tableName(), Key: key(pkTalk(talkId), SK_META) })
  );
  return (res.Item as Talk | undefined) ?? null;
}

/**
 * Start a talk: flip status "lobby" -> "live" and stamp startedAt = now.
 *
 * IDEMPOTENT by design — the conditional write only fires while the talk is
 * still in "lobby", so re-pressing "Start" never resets startedAt (and never
 * "un-ends" an ended talk). If the condition fails (already live/ended) we just
 * return the current meta. Only touches the META item; no key/shard/bucket
 * change. The startedAt it sets is the single source of truth for bucket math.
 */
export async function startTalk(talkId: string): Promise<Talk | null> {
  try {
    const res = await doc().send(
      new UpdateCommand({
        TableName: tableName(),
        Key: key(pkTalk(talkId), SK_META),
        UpdateExpression: "SET #s = :live, startedAt = :now",
        ConditionExpression: "attribute_exists(#pk) AND #s = :lobby",
        ExpressionAttributeNames: { "#s": "status", "#pk": pkAttr() },
        ExpressionAttributeValues: {
          ":live": "live",
          ":lobby": "lobby",
          ":now": Date.now(),
        },
        ReturnValues: "ALL_NEW",
      })
    );
    return (res.Attributes as Talk | undefined) ?? null;
  } catch (err) {
    // Already started (or ended): idempotent no-op, return current state.
    if ((err as { name?: string })?.name === "ConditionalCheckFailedException") {
      return getTalk(talkId);
    }
    throw err;
  }
}

// ── Access pattern 2: resolve join code -> talk (GetItem mapping item) ─────

export async function resolveJoinCode(joinCode: string): Promise<Talk | null> {
  const res = await doc().send(
    new GetCommand({ TableName: tableName(), Key: key(pkJoin(joinCode), SK_JOIN) })
  );
  const talkId = res.Item?.talkId as string | undefined;
  if (!talkId) return null;
  return getTalk(talkId);
}

// ── Access pattern 3: record a reaction (atomic ADD on a random shard) ──────

/**
 * The hot write path. Pure `UpdateItem ADD count :one` — never a
 * read-modify-write. A random shard suffix spreads concurrent writes for the
 * same (bucket,type) across SHARD_COUNT partitions so no single partition key
 * becomes hot. Reads sum across shards.
 *
 * `bucketIndex` is computed by the caller from the talk's startedAt + bucketMs
 * (carried over from the join step) so this path needs ZERO reads.
 */
export async function recordReaction(params: {
  talkId: string;
  type: ReactionType;
  bucketIndex: number;
  /** TTL anchor; defaults to now. */
  ttlAnchorMs?: number;
}): Promise<{ shard: number; bucketIndex: number }> {
  const shard = Math.floor(Math.random() * SHARD_COUNT);
  const anchor = params.ttlAnchorMs ?? Date.now();
  const ttl = Math.floor(anchor / 1000) + THIRTY_DAYS_S;

  await doc().send(
    new UpdateCommand({
      TableName: tableName(),
      Key: key(pkTalk(params.talkId), skAgg(params.bucketIndex, params.type, shard)),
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
 * Uses `<sk> BETWEEN` over the zero-padded bucket range (begins_with(<sk>,AGG#)
 * for the full range), a single tight partition query — no scans.
 */
export async function queryTimeline(
  talk: Talk,
  opts: { fromBucket?: number; toBucket?: number } = {}
): Promise<TimelineBucket[]> {
  const hasWindow =
    typeof opts.fromBucket === "number" && typeof opts.toBucket === "number";

  const keyCond = hasWindow
    ? "#pk = :pk AND #sk BETWEEN :lo AND :hi"
    : "#pk = :pk AND begins_with(#sk, :agg)";

  const values = hasWindow
    ? {
        ":pk": pkTalk(talk.talkId),
        ":lo": skAggBucketLo(opts.fromBucket!),
        ":hi": skAggBucketHi(opts.toBucket!),
      }
    : { ":pk": pkTalk(talk.talkId), ":agg": "AGG#" };

  // startedAt is unset only in "lobby" (which has no aggregate items), so this
  // fallback never affects a talk that actually has data.
  const startedAt = talk.startedAt ?? 0;
  const byBucket = new Map<number, TimelineBucket>();
  let ExclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const res = await doc().send(
      new QueryCommand({
        TableName: tableName(),
        KeyConditionExpression: keyCond,
        ExpressionAttributeNames: { "#pk": pkAttr(), "#sk": skAttr() },
        ExpressionAttributeValues: values,
        ExclusiveStartKey,
      })
    );

    for (const item of res.Items ?? []) {
      // <sk> = AGG#<bucket>#<type>#<shard>
      const parts = String(item[skAttr()]).split("#");
      if (parts.length < 4) continue;
      const bucketIndex = Number(parts[1]);
      const type = parts[2] as ReactionType;
      const count = Number(item.count) || 0;
      if (!REACTION_TYPES.includes(type)) continue;

      let bucket = byBucket.get(bucketIndex);
      if (!bucket) {
        bucket = {
          bucketIndex,
          t: startedAt + bucketIndex * talk.bucketMs,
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

// ── Observability: per-shard raw counts (for load tests / sharding proof) ──

export interface ShardStat {
  bucketIndex: number;
  type: ReactionType;
  shard: number;
  count: number;
}

/**
 * Like queryTimeline, but returns the RAW per-shard items WITHOUT summing —
 * used by the load test to prove that writes for a hot (bucket,type) counter
 * are spread evenly across all SHARD_COUNT shards. Not on any hot path.
 */
export async function queryShardStats(talk: Talk): Promise<ShardStat[]> {
  const out: ShardStat[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const res = await doc().send(
      new QueryCommand({
        TableName: tableName(),
        KeyConditionExpression: "#pk = :pk AND begins_with(#sk, :agg)",
        ExpressionAttributeNames: { "#pk": pkAttr(), "#sk": skAttr() },
        ExpressionAttributeValues: { ":pk": pkTalk(talk.talkId), ":agg": "AGG#" },
        ExclusiveStartKey,
      })
    );

    for (const item of res.Items ?? []) {
      const parts = String(item[skAttr()]).split("#"); // AGG#<bucket>#<type>#<shard>
      if (parts.length < 4) continue;
      const type = parts[2] as ReactionType;
      if (!REACTION_TYPES.includes(type)) continue;
      out.push({
        bucketIndex: Number(parts[1]),
        type,
        shard: Number(parts[3]),
        count: Number(item.count) || 0,
      });
    }
    ExclusiveStartKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;
  } while (ExclusiveStartKey);

  return out;
}

// ── Access pattern 6: end a talk ───────────────────────────────────────────

export async function endTalk(talkId: string): Promise<Talk | null> {
  const res = await doc().send(
    new UpdateCommand({
      TableName: tableName(),
      Key: key(pkTalk(talkId), SK_META),
      UpdateExpression: "SET #s = :ended, endedAt = :now",
      ConditionExpression: "attribute_exists(#pk)",
      ExpressionAttributeNames: { "#s": "status", "#pk": pkAttr() },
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
