/**
 * SQLite session store for local and self-hosted rooms.
 *
 * Same access patterns as the DynamoDB engine: room metadata, join-code
 * lookup, and write-sharded aggregate counters. No per-person event log.
 * Postgres is still ahead on the roadmap; this file does not open a network
 * database and does not import the AWS SDK.
 *
 * Requires Node's built-in `node:sqlite` (Node 22.13+). The dev machine and
 * the Docker image both meet that.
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

interface TalkRow {
  talk_id: string;
  title: string;
  speaker: string;
  status: Talk["status"];
  join_code: string;
  started_at: number | null;
  ended_at: number | null;
  bucket_ms: number;
}

interface AggRow {
  bucket_index: number;
  type: string;
  count: number;
}

type SqliteDb = {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    all(...params: unknown[]): unknown[];
    run(...params: unknown[]): { changes: number };
  };
};

let database: SqliteDb | null = null;

function dbFile(): string {
  return (
    process.env.SQLITE_PATH ||
    path.join(process.cwd(), "data", "talkpulse.sqlite")
  );
}

async function db(): Promise<SqliteDb> {
  if (database) return database;
  const file = dbFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const { DatabaseSync } = await import("node:sqlite");
  const opened = new DatabaseSync(file) as SqliteDb;
  opened.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS talks (
      talk_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      speaker TEXT NOT NULL,
      status TEXT NOT NULL,
      join_code TEXT NOT NULL UNIQUE,
      started_at INTEGER,
      ended_at INTEGER,
      bucket_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reactions (
      talk_id TEXT NOT NULL,
      bucket_index INTEGER NOT NULL,
      type TEXT NOT NULL,
      shard INTEGER NOT NULL,
      count INTEGER NOT NULL DEFAULT 0,
      ttl INTEGER,
      PRIMARY KEY (talk_id, bucket_index, type, shard)
    );
  `);
  database = opened;
  return opened;
}

function toTalk(row: TalkRow): Talk {
  return {
    talkId: row.talk_id,
    title: row.title,
    speaker: row.speaker,
    status: row.status,
    joinCode: row.join_code,
    ...(row.started_at != null ? { startedAt: row.started_at } : {}),
    ...(row.ended_at != null ? { endedAt: row.ended_at } : {}),
    bucketMs: row.bucket_ms,
  };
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

function isUnique(err: unknown): boolean {
  const code = (err as { code?: string }).code;
  const message = err instanceof Error ? err.message : "";
  return code === "SQLITE_CONSTRAINT_UNIQUE" || message.includes("UNIQUE");
}

async function createTalk(
  input: Parameters<SessionRepository["createTalk"]>[0]
): Promise<Talk> {
  const database = await db();
  const insert = database.prepare(
    `INSERT INTO talks (
      talk_id, title, speaker, status, join_code, bucket_ms
    ) VALUES (?, ?, ?, 'lobby', ?, ?)`
  );

  for (let attempt = 0; attempt < 5; attempt++) {
    const talk: Talk = {
      talkId: makeTalkId(),
      title: input.title.trim().slice(0, 140) || "Untitled talk",
      speaker: (input.speaker || "").trim().slice(0, 80),
      status: "lobby",
      joinCode: makeJoinCode(),
      bucketMs:
        input.bucketMs && input.bucketMs > 0 ? input.bucketMs : DEFAULT_BUCKET_MS,
    };
    try {
      insert.run(
        talk.talkId,
        talk.title,
        talk.speaker,
        talk.joinCode,
        talk.bucketMs
      );
      return talk;
    } catch (err) {
      if (isUnique(err) && attempt < 4) continue;
      throw err;
    }
  }
  throw new Error("Could not allocate a room id");
}

async function getTalk(talkId: string): Promise<Talk | null> {
  const database = await db();
  const row = database
    .prepare(
      `SELECT talk_id, title, speaker, status, join_code, started_at, ended_at, bucket_ms
       FROM talks WHERE talk_id = ?`
    )
    .get(talkId) as TalkRow | undefined;
  return row ? toTalk(row) : null;
}

async function startTalk(talkId: string): Promise<Talk | null> {
  const database = await db();
  const result = database
    .prepare(
      `UPDATE talks SET status = 'live', started_at = ?
       WHERE talk_id = ? AND status = 'lobby'`
    )
    .run(Date.now(), talkId);
  if (result.changes === 0) return getTalk(talkId);
  return getTalk(talkId);
}

async function resolveJoinCode(joinCode: string): Promise<Talk | null> {
  const database = await db();
  const row = database
    .prepare(
      `SELECT talk_id, title, speaker, status, join_code, started_at, ended_at, bucket_ms
       FROM talks WHERE join_code = ?`
    )
    .get(joinCode.toUpperCase()) as TalkRow | undefined;
  return row ? toTalk(row) : null;
}

async function recordReaction(
  params: Parameters<SessionRepository["recordReaction"]>[0]
): Promise<{ shard: number; bucketIndex: number }> {
  const database = await db();
  const shard = Math.floor(Math.random() * SHARD_COUNT);
  const anchor = params.ttlAnchorMs ?? Date.now();
  const ttl = Math.floor(anchor / 1000) + THIRTY_DAYS_S;
  database
    .prepare(
      `INSERT INTO reactions (talk_id, bucket_index, type, shard, count, ttl)
       VALUES (?, ?, ?, ?, 1, ?)
       ON CONFLICT(talk_id, bucket_index, type, shard)
       DO UPDATE SET count = count + 1`
    )
    .run(params.talkId, params.bucketIndex, params.type, shard, ttl);
  return { shard, bucketIndex: params.bucketIndex };
}

async function queryTimeline(
  talk: Talk,
  opts: { fromBucket?: number; toBucket?: number } = {}
): Promise<TimelineBucket[]> {
  const database = await db();
  const hasWindow =
    typeof opts.fromBucket === "number" && typeof opts.toBucket === "number";
  const rows = (
    hasWindow
      ? database
          .prepare(
            `SELECT bucket_index, type, SUM(count) AS count
             FROM reactions
             WHERE talk_id = ? AND bucket_index >= ? AND bucket_index <= ?
             GROUP BY bucket_index, type
             ORDER BY bucket_index`
          )
          .all(talk.talkId, opts.fromBucket, opts.toBucket)
      : database
          .prepare(
            `SELECT bucket_index, type, SUM(count) AS count
             FROM reactions
             WHERE talk_id = ?
             GROUP BY bucket_index, type
             ORDER BY bucket_index`
          )
          .all(talk.talkId)
  ) as AggRow[];

  const startedAt = talk.startedAt ?? 0;
  const byBucket = new Map<number, TimelineBucket>();
  for (const row of rows) {
    const type = row.type as ReactionType;
    if (!REACTION_TYPES.includes(type)) continue;
    let bucket = byBucket.get(row.bucket_index);
    if (!bucket) {
      bucket = {
        bucketIndex: row.bucket_index,
        t: startedAt + row.bucket_index * talk.bucketMs,
        counts: emptyCounts(),
        total: 0,
      };
      byBucket.set(row.bucket_index, bucket);
    }
    const count = Number(row.count) || 0;
    bucket.counts[type] += count;
    bucket.total += count;
  }
  return Array.from(byBucket.values()).sort(
    (a, b) => a.bucketIndex - b.bucketIndex
  );
}

async function endTalk(talkId: string): Promise<Talk | null> {
  const database = await db();
  database
    .prepare(
      `UPDATE talks SET status = 'ended', ended_at = ? WHERE talk_id = ?`
    )
    .run(Date.now(), talkId);
  return getTalk(talkId);
}

export const sqliteRepository: SessionRepository = {
  createTalk,
  getTalk,
  startTalk,
  resolveJoinCode,
  recordReaction,
  queryTimeline,
  endTalk,
};
