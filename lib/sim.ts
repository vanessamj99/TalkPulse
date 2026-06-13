/**
 * Scripted demo curve — shared by the in-browser "Demo mode" toggle and the
 * CLI simulator (scripts/simulate.ts), so both produce the same recognizable
 * engagement arc:
 *
 *   • early ramp ........ warm applause (AGREE/FIRE) building up
 *   • ~35% key moment ... big MINDBLOWN spike
 *   • ~60% hard section . CONFUSED/LOST dip (friction rises)
 *   • ~92% finale ....... FIRE/AGREE applause spike
 *   • QUESTION ......... sprinkled throughout
 *
 * Everything is driven by a normalized progress p in [0,1] so the same shape
 * works on an accelerated demo clock (~60–90s) or a real talk.
 */

import { REACTION_TYPES, ReactionType } from "./config";

export interface SimEvent {
  /** ms offset from the start of the run. */
  atMs: number;
  type: ReactionType;
}

function gaussian(p: number, center: number, width: number): number {
  const d = (p - center) / width;
  return Math.exp(-0.5 * d * d);
}

/** Relative reaction "intensity" weights at progress p ∈ [0,1]. */
export function weightsAt(p: number): Record<ReactionType, number> {
  const ramp = Math.min(1, p / 0.15); // quick warm-up
  return {
    AGREE: 0.4 * ramp + 0.5 * gaussian(p, 0.92, 0.08) + 0.25 * gaussian(p, 0.35, 0.12),
    FIRE: 0.3 * ramp + 0.9 * gaussian(p, 0.92, 0.06) + 0.3 * gaussian(p, 0.35, 0.1),
    MINDBLOWN: 1.0 * gaussian(p, 0.35, 0.06) + 0.2 * gaussian(p, 0.92, 0.08),
    CONFUSED: 0.7 * gaussian(p, 0.6, 0.1) + 0.05,
    LOST: 0.55 * gaussian(p, 0.64, 0.08) + 0.03,
    QUESTION: 0.15 + 0.3 * gaussian(p, 0.6, 0.12),
  };
}

function pickWeighted(w: Record<ReactionType, number>): ReactionType {
  const total = REACTION_TYPES.reduce((s, t) => s + w[t], 0);
  let r = Math.random() * total;
  for (const t of REACTION_TYPES) {
    r -= w[t];
    if (r <= 0) return t;
  }
  return "AGREE";
}

/**
 * Build a full plan of synthetic reaction events for one run.
 *
 * @param durationMs total wall-clock duration of the run (accelerated for demos)
 * @param intensity  multiplier on the base ~events/sec (higher = bigger crowd)
 */
export function buildReactionPlan(opts: {
  durationMs: number;
  intensity?: number;
}): SimEvent[] {
  const durationMs = Math.max(5_000, opts.durationMs);
  const intensity = opts.intensity ?? 1;
  const events: SimEvent[] = [];

  // Step through the timeline in small slices and emit a burst per slice whose
  // size scales with the local crowd "energy" (sum of weights) at that point.
  const stepMs = 400;
  for (let t = 0; t < durationMs; t += stepMs) {
    const p = t / durationMs;
    const w = weightsAt(p);
    const energy = REACTION_TYPES.reduce((s, k) => s + w[k], 0);
    // base ~ a few taps per slice, scaled by energy + intensity
    const lambda = energy * 2.2 * intensity;
    const n = Math.round(lambda + (Math.random() - 0.5));
    for (let i = 0; i < n; i++) {
      events.push({
        atMs: t + Math.random() * stepMs,
        type: pickWeighted(w),
      });
    }
  }

  return events.sort((a, b) => a.atMs - b.atMs);
}
