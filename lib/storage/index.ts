/**
 * Session persistence entry point.
 *
 * STORAGE_DRIVER=sqlite   — default. Local/self-hosted file database. No AWS.
 * STORAGE_DRIVER=dynamodb — write-sharded DynamoDB engine (needs a live AWS account).
 * STORAGE_DRIVER=postgres — not built yet; it does not fall through to either store.
 *
 * An unset STORAGE_DRIVER uses SQLite, so a fresh clone can open a room
 * without an AWS account.
 */

import { dynamoRepository } from "./dynamo-adapter";
import { getVercelCacheRepository } from "./vercel-cache";
import { sqliteRepository } from "./sqlite-adapter";
import type { SessionRepository } from "./types";

export function getSessionRepository(): SessionRepository {
  const driver = (process.env.STORAGE_DRIVER || "sqlite").toLowerCase();
  // Vercel servers do not share /tmp. The public site uses the runtime cache
  // so the facilitator view and a phone see the room created by Go live.
  if (driver === "sqlite" && process.env.VERCEL) return getVercelCacheRepository();
  if (driver === "sqlite") return sqliteRepository;
  if (driver === "postgres") {
    throw new Error(
      "STORAGE_DRIVER=postgres is not implemented yet. Use STORAGE_DRIVER=sqlite for a local file database, or dynamodb when AWS is available."
    );
  }
  return dynamoRepository;
}

export type { SessionRepository } from "./types";
