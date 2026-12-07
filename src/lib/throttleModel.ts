/**
 * The sign-in throttle rule, with no database in it. authThrottle.ts implements it as one SQL statement; the test double in
 * test/harness.ts and the PostgreSQL tests both use this to check that the SQL and the rule agree.
 */
export const COUNT_CAP = 100_000; // a counter never grows without bound inside one window

export type ThrottleState = { windowStart: Date; count: number };

/**
 * Give back ONE attempt: the counted attempt that turned out to be a success. Only within the window that attempt was counted
 * in (if that window has ended and a new one opened, the new window is not touched), one at a time (never "clear"), and a
 * counter that reaches zero is removed (the table requires count >= 1). Failures already counted stay counted.
 */
export function refundStep(state: ThrottleState | null, windowStart: Date): ThrottleState | null {
  if (!state || state.windowStart.getTime() !== windowStart.getTime()) return state;
  return state.count > 1 ? { windowStart: state.windowStart, count: state.count - 1 } : null;
}

/** State after one more attempt at `now`: a new window if none is open (or it has ended), otherwise one more in the window. */
export function throttleStep(state: ThrottleState | null, now: Date, windowSeconds: number): ThrottleState {
  const cutoff = now.getTime() - windowSeconds * 1000;
  if (!state || state.windowStart.getTime() <= cutoff) return { windowStart: now, count: 1 };
  return { windowStart: state.windowStart, count: Math.min(state.count + 1, COUNT_CAP) };
}
