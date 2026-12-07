export const IDLE_AFTER_MS = 5 * 60_000;
export const VISIT_CAP_MS = 2 * 60 * 60_000;

export type VisitTimer = {
  interact: (now: number) => void;
  read: (now: number) => number;
};

export function createVisitTimer(startedAt: number): VisitTimer {
  let activeMs = 0;
  let lastTick = startedAt;
  let lastInteraction = startedAt;

  const advance = (now: number) => {
    const end = Math.min(now, lastInteraction + IDLE_AFTER_MS);
    if (end > lastTick) activeMs += end - lastTick;
    lastTick = Math.max(lastTick, now);
  };

  return {
    interact(now) {
      advance(now);
      lastInteraction = now;
    },
    read(now) {
      advance(now);
      return Math.min(Math.round(activeMs), VISIT_CAP_MS);
    },
  };
}
