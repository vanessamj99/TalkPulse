/**
 * DynamoDB adapter. Thin binding over `lib/dynamo.ts`.
 *
 * The write-sharded atomic counters, join-code mapping, and timeline queries
 * stay in that module. This file only satisfies `SessionRepository` so routes
 * can swap drivers later without touching the hot path.
 */

import {
  createTalk,
  endTalk,
  getTalk,
  queryTimeline,
  recordReaction,
  resolveJoinCode,
  startTalk,
} from "../dynamo";
import type { SessionRepository } from "./types";

export const dynamoRepository: SessionRepository = {
  createTalk,
  getTalk,
  startTalk,
  resolveJoinCode,
  recordReaction,
  queryTimeline,
  endTalk,
};
