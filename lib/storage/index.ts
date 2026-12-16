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
import { jsonFileRepository } from "./json-file";
import { sqliteRepository } from "./sqlite-adapter";
import type { SessionRepository } from "./types";

export function getSessionRepository(): SessionRepository {
  const driver = (process.env.STORAGE_DRIVER || "sqlite").toLowerCase();
  // Vercel can write only to /tmp and may not provide node:sqlite. The public
  // site uses a JSON file there. A clone or Docker install keeps SQLite.
  if (driver === "sqlite" && process.env.VERCEL) return jsonFileRepository;
  if (driver === "sqlite") return sqliteRepository;
  if (driver === "postgres") {
    throw new Error(
      "STORAGE_DRIVER=postgres is not implemented yet. Use STORAGE_DRIVER=sqlite for a local file database, or dynamodb when AWS is available."
    );
  }
  return dynamoRepository;
}

export type { SessionRepository } from "./types";
