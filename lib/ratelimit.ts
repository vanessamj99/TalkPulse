/**
 * Best-effort in-memory token-bucket rate limiter.
 *
 * Used to blunt obvious abuse of the anonymous reaction endpoint (a script
 * hammering thousands of writes/sec to inflate counts). A human tapping — or
 * Demo mode — bursts at tens/sec, which stays comfortably under the default
 * limits; a spam loop gets throttled down to the sustained refill rate.
 *
 * The key may include a client IP. Buckets live only in this process and are
 * deleted after about 60 seconds of idle. IPs are not written to DynamoDB,
 * application logs, or cookies.
 *
 * Tradeoff: state is per server instance, not global. The 2027–2028 path
 * replaces IP keys with blind-token rate limiting (see ROADMAP.md) so abuse
 * control does not depend on network identity and still does not store it.
 */

interface Bucket {
  tokens: number;
  last: number; // ms
}

const buckets = new Map<string, Bucket>();
let lastSweep = 0;

/**
 * Returns true if the request is allowed (and consumes a token), false if the
 * caller has exhausted their bucket.
 *
 * @param key          identity to limit on (e.g. `react:<ip>`)
 * @param capacity     max burst (bucket size)
 * @param refillPerSec sustained allowed rate (tokens added per second)
 */
export function allow(
  key: string,
  capacity: number,
  refillPerSec: number
): boolean {
  const now = Date.now();

  // Opportunistic cleanup so the map can't grow unbounded across many IPs.
  if (now - lastSweep > 30_000) {
    lastSweep = now;
    for (const [k, b] of buckets) {
      if (now - b.last > 60_000) buckets.delete(k);
    }
  }

  let b = buckets.get(key);
  if (!b) {
    b = { tokens: capacity, last: now };
    buckets.set(key, b);
  } else {
    const elapsedSec = (now - b.last) / 1000;
    b.tokens = Math.min(capacity, b.tokens + elapsedSec * refillPerSec);
    b.last = now;
  }

  if (b.tokens >= 1) {
    b.tokens -= 1;
    return true;
  }
  return false;
}
