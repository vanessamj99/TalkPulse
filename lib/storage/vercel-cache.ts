/**
 * Shared room store for the public Vercel site.
 *
 * Each Vercel server has its own /tmp, so a room saved on the server that
 * handled "Go live" was invisible to the facilitator view and to phones.
 * The runtime cache is shared by every server in the deployment.
 *
 * Local development and Docker do not use this. They keep the SQLite file.
 */

import { getCache } from "@vercel/functions";
import {
  DEFAULT_BUCKET_MS,
  REACTION_TYPES,
  ReactionType,
  SHARD_COUNT,
  makeJoinCode,
  makeTalkId,
} from "../config";
import type { Talk, TimelineBucket } from "../dynamo";
import type { SessionRepository } from "./types";

const TTL_SECONDS = 60 * 60 * 12;

interface ReactionRow {
  talkId: string;
  bucketIndex: number;
  type: ReactionType;
  shard: number;
  count: number;
}

interface SharedCache {
  get(key: string): Promise<unknown | null>;
  set(key: string, value: unknown, options?: { ttl?: number }): Promise<void>;
}

const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");

/**
 * Vercel injects the shared runtime cache on the request, not as env vars.
 * Requiring RUNTIME_CACHE_ENDPOINT rejected every Go live on the public site.
 * In-memory fallback is per server and is what made phones miss the room, so
 * we refuse that path instead of pretending the write was shared.
 */
function cacheForRequest(): SharedCache {
  const holder = (
    globalThis as Record<symbol, { get?: () => { cache?: unknown } } | undefined>
  )[REQUEST_CONTEXT];
  const platformCache = holder?.get?.()?.cache;
  const endpointReady = Boolean(
    process.env.RUNTIME_CACHE_ENDPOINT && process.env.RUNTIME_CACHE_HEADERS
  );
  if (!platformCache && !endpointReady) {
    throw new Error(
      "This public host has no shared store for rooms. Run TalkPulse on one computer so everyone joins that same address."
    );
  }
  const cache = getCache({ namespace: "talkpulse" });
  return {
    get: (key) => cache.get(key),
    set: (key, value, options) =>
      cache.set(key, value, { ttl: options?.ttl, name: key }),
  };
}

export function createCacheRepository(cache: SharedCache): SessionRepository {
  const roomKey = (talkId: string) => `room:${talkId}`;
  const codeKey = (joinCode: string) => `code:${joinCode}`;
  const countsKey = (talkId: string) => `counts:${talkId}`;

  async function createTalk(
    input: Parameters<SessionRepository["createTalk"]>[0]
  ): Promise<Talk> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const talk: Talk = {
        talkId: makeTalkId(),
        title: input.title.trim().slice(0, 140) || "Untitled talk",
        speaker: (input.speaker || "").trim().slice(0, 80),
        status: "lobby",
        joinCode: makeJoinCode(),
        bucketMs:
          input.bucketMs && input.bucketMs > 0
            ? input.bucketMs
            : DEFAULT_BUCKET_MS,
      };
      const [idTaken, codeTaken] = await Promise.all([
        cache.get(roomKey(talk.talkId)),
        cache.get(codeKey(talk.joinCode)),
      ]);
      if (idTaken || codeTaken) continue;
      await cache.set(roomKey(talk.talkId), talk, { ttl: TTL_SECONDS });
      await cache.set(codeKey(talk.joinCode), talk.talkId, { ttl: TTL_SECONDS });
      await cache.set(countsKey(talk.talkId), [], { ttl: TTL_SECONDS });
      return talk;
    }
    throw new Error("Could not allocate a room id");
  }

  async function getTalk(talkId: string): Promise<Talk | null> {
    const talk = await cache.get(roomKey(talkId));
    if (!talk || typeof talk !== "object") return null;
    return talk as Talk;
  }

  async function startTalk(talkId: string): Promise<Talk | null> {
    const talk = await getTalk(talkId);
    if (!talk) return null;
    if (talk.status === "lobby") {
      talk.status = "live";
      talk.startedAt = Date.now();
      await cache.set(roomKey(talkId), talk, { ttl: TTL_SECONDS });
    }
    return talk;
  }

  async function resolveJoinCode(joinCode: string): Promise<Talk | null> {
    const talkId = await cache.get(codeKey(joinCode.toUpperCase()));
    if (typeof talkId !== "string" || !talkId) return null;
    return getTalk(talkId);
  }

  async function recordReaction(
    params: Parameters<SessionRepository["recordReaction"]>[0]
  ): Promise<{ shard: number; bucketIndex: number }> {
    const shard = Math.floor(Math.random() * SHARD_COUNT);
    const current = await cache.get(countsKey(params.talkId));
    const rows: ReactionRow[] = Array.isArray(current)
      ? (current as ReactionRow[])
      : [];
    const existing = rows.find(
      (row) =>
        row.talkId === params.talkId &&
        row.bucketIndex === params.bucketIndex &&
        row.type === params.type &&
        row.shard === shard
    );
    if (existing) existing.count += 1;
    else {
      rows.push({
        talkId: params.talkId,
        bucketIndex: params.bucketIndex,
        type: params.type,
        shard,
        count: 1,
      });
    }
    await cache.set(countsKey(params.talkId), rows, { ttl: TTL_SECONDS });
    return { shard, bucketIndex: params.bucketIndex };
  }

  async function queryTimeline(
    talk: Talk,
    opts: { fromBucket?: number; toBucket?: number } = {}
  ): Promise<TimelineBucket[]> {
    const current = await cache.get(countsKey(talk.talkId));
    const rows: ReactionRow[] = Array.isArray(current)
      ? (current as ReactionRow[])
      : [];
    const hasWindow =
      typeof opts.fromBucket === "number" && typeof opts.toBucket === "number";
    const startedAt = talk.startedAt ?? 0;
    const byBucket = new Map<number, TimelineBucket>();
    for (const row of rows) {
      if (row.talkId !== talk.talkId) continue;
      if (
        hasWindow &&
        (row.bucketIndex < opts.fromBucket! || row.bucketIndex > opts.toBucket!)
      ) {
        continue;
      }
      if (!REACTION_TYPES.includes(row.type)) continue;
      let bucket = byBucket.get(row.bucketIndex);
      if (!bucket) {
        bucket = {
          bucketIndex: row.bucketIndex,
          t: startedAt + row.bucketIndex * talk.bucketMs,
          counts: {
            MINDBLOWN: 0,
            AGREE: 0,
            FIRE: 0,
            CONFUSED: 0,
            LOST: 0,
            QUESTION: 0,
          },
          total: 0,
        };
        byBucket.set(row.bucketIndex, bucket);
      }
      bucket.counts[row.type] += row.count;
      bucket.total += row.count;
    }
    return Array.from(byBucket.values()).sort(
      (a, b) => a.bucketIndex - b.bucketIndex
    );
  }

  async function endTalk(talkId: string): Promise<Talk | null> {
    const talk = await getTalk(talkId);
    if (!talk) return null;
    talk.status = "ended";
    talk.endedAt = Date.now();
    await cache.set(roomKey(talkId), talk, { ttl: TTL_SECONDS });
    return talk;
  }

  return {
    createTalk,
    getTalk,
    startTalk,
    resolveJoinCode,
    recordReaction,
    queryTimeline,
    endTalk,
  };
}

let vercelRepository: SessionRepository | null = null;

export function getVercelCacheRepository(): SessionRepository {
  if (!vercelRepository) {
    vercelRepository = createCacheRepository({
      get: (key) => cacheForRequest().get(key),
      set: (key, value, options) => cacheForRequest().set(key, value, options),
    });
  }
  return vercelRepository;
}
