/**
 * File-backed room store for hosts that cannot open node:sqlite.
 *
 * Vercel’s filesystem is read-only except /tmp, and its Node version may not
 * include node:sqlite. This keeps the same room shape as the SQLite adapter:
 * metadata, a join code, and sharded counters. No per-person event log.
 *
 * /tmp is local to one server instance. A second instance will not see the
 * file. Local development and Docker keep using SQLite instead.
 */

import fs from "fs";
import path from "path";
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

const THIRTY_DAYS_S = 30 * 24 * 60 * 60;

interface ReactionRow {
  talkId: string;
  bucketIndex: number;
  type: ReactionType;
  shard: number;
  count: number;
  ttl: number;
}

interface State {
  talks: Talk[];
  reactions: ReactionRow[];
}

function statePath(): string {
  if (process.env.VERCEL && !process.env.SQLITE_PATH) {
    return "/tmp/talkpulse.json";
  }
  const base =
    process.env.SQLITE_PATH ||
    path.join(process.cwd(), "data", "talkpulse.sqlite");
  if (base.endsWith(".json")) return base;
  return base.replace(/\.sqlite$/, "") + ".json";
}

let chain: Promise<unknown> = Promise.resolve();

function locked<T>(fn: () => T): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

function emptyState(): State {
  return { talks: [], reactions: [] };
}

function read(): State {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath(), "utf8")) as State;
    if (!parsed || !Array.isArray(parsed.talks) || !Array.isArray(parsed.reactions)) {
      return emptyState();
    }
    return parsed;
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "ENOENT") return emptyState();
    throw err;
  }
}

function write(state: State) {
  const file = statePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, file);
}

function emptyCounts(): Record<ReactionType, number> {
  return {
    MINDBLOWN: 0,
    AGREE: 0,
    FIRE: 0,
    CONFUSED: 0,
    LOST: 0,
    QUESTION: 0,
  };
}

async function createTalk(
  input: Parameters<SessionRepository["createTalk"]>[0]
): Promise<Talk> {
  return locked(() => {
    const state = read();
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
      const idTaken = state.talks.some((item) => item.talkId === talk.talkId);
      const codeTaken = state.talks.some(
        (item) => item.joinCode === talk.joinCode
      );
      if (idTaken || codeTaken) continue;
      state.talks.push(talk);
      write(state);
      return talk;
    }
    throw new Error("Could not allocate a room id");
  });
}

async function getTalk(talkId: string): Promise<Talk | null> {
  return locked(() => read().talks.find((item) => item.talkId === talkId) ?? null);
}

async function startTalk(talkId: string): Promise<Talk | null> {
  return locked(() => {
    const state = read();
    const talk = state.talks.find((item) => item.talkId === talkId);
    if (!talk) return null;
    if (talk.status === "lobby") {
      talk.status = "live";
      talk.startedAt = Date.now();
      write(state);
    }
    return talk;
  });
}

async function resolveJoinCode(joinCode: string): Promise<Talk | null> {
  const code = joinCode.toUpperCase();
  return locked(
    () => read().talks.find((item) => item.joinCode === code) ?? null
  );
}

async function recordReaction(
  params: Parameters<SessionRepository["recordReaction"]>[0]
): Promise<{ shard: number; bucketIndex: number }> {
  return locked(() => {
    const state = read();
    const shard = Math.floor(Math.random() * SHARD_COUNT);
    const anchor = params.ttlAnchorMs ?? Date.now();
    const existing = state.reactions.find(
      (row) =>
        row.talkId === params.talkId &&
        row.bucketIndex === params.bucketIndex &&
        row.type === params.type &&
        row.shard === shard
    );
    if (existing) {
      existing.count += 1;
    } else {
      state.reactions.push({
        talkId: params.talkId,
        bucketIndex: params.bucketIndex,
        type: params.type,
        shard,
        count: 1,
        ttl: Math.floor(anchor / 1000) + THIRTY_DAYS_S,
      });
    }
    write(state);
    return { shard, bucketIndex: params.bucketIndex };
  });
}

async function queryTimeline(
  talk: Talk,
  opts: { fromBucket?: number; toBucket?: number } = {}
): Promise<TimelineBucket[]> {
  return locked(() => {
    const hasWindow =
      typeof opts.fromBucket === "number" && typeof opts.toBucket === "number";
    const rows = read().reactions.filter((row) => {
      if (row.talkId !== talk.talkId) return false;
      if (!hasWindow) return true;
      return (
        row.bucketIndex >= opts.fromBucket! && row.bucketIndex <= opts.toBucket!
      );
    });
    const startedAt = talk.startedAt ?? 0;
    const byBucket = new Map<number, TimelineBucket>();
    for (const row of rows) {
      if (!REACTION_TYPES.includes(row.type)) continue;
      let bucket = byBucket.get(row.bucketIndex);
      if (!bucket) {
        bucket = {
          bucketIndex: row.bucketIndex,
          t: startedAt + row.bucketIndex * talk.bucketMs,
          counts: emptyCounts(),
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
  });
}

async function endTalk(talkId: string): Promise<Talk | null> {
  return locked(() => {
    const state = read();
    const talk = state.talks.find((item) => item.talkId === talkId);
    if (!talk) return null;
    talk.status = "ended";
    talk.endedAt = Date.now();
    write(state);
    return talk;
  });
}

export const jsonFileRepository: SessionRepository = {
  createTalk,
  getTalk,
  startTalk,
  resolveJoinCode,
  recordReaction,
  queryTimeline,
  endTalk,
};
