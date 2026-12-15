/**
 * Persistence port for live rooms.
 *
 * API routes depend on this interface, not on a specific database. The
 * DynamoDB adapter (`dynamo-adapter.ts`) is the cloud engine. The SQLite
 * adapter is a single-file store for local and Docker installs. Postgres is
 * still unimplemented.
 *
 * Stored field names (`talkId`, `speaker`) are the existing schema. The UI
 * calls `speaker` the facilitator and a talk a room. Do not rename those
 * fields here — join, reactions, and the sharded counters key off them.
 */

import type { ReactionType } from "../config";
import type { Talk, TimelineBucket } from "../dynamo";

export interface CreateSessionInput {
  title: string;
  speaker?: string;
  bucketMs?: number;
}

export interface RecordReactionInput {
  talkId: string;
  type: ReactionType;
  bucketIndex: number;
  /** TTL anchor in ms; the DynamoDB adapter defaults this to now. */
  ttlAnchorMs?: number;
}

export interface TimelineQuery {
  fromBucket?: number;
  toBucket?: number;
}

export interface SessionRepository {
  createTalk(input: CreateSessionInput): Promise<Talk>;
  getTalk(talkId: string): Promise<Talk | null>;
  startTalk(talkId: string): Promise<Talk | null>;
  resolveJoinCode(joinCode: string): Promise<Talk | null>;
  recordReaction(
    params: RecordReactionInput
  ): Promise<{ shard: number; bucketIndex: number }>;
  queryTimeline(talk: Talk, opts?: TimelineQuery): Promise<TimelineBucket[]>;
  endTalk(talkId: string): Promise<Talk | null>;
}
