"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { createVisitTimer, type VisitTimer } from "@/lib/activity/visitTimer";

const ENDPOINT = "/api/activity";
const FLUSH_INTERVAL_MS = 60_000;
const BATCH_SIZE = 20;
const INTERACTION_THROTTLE_MS = 1000;
const INTERACTION_EVENTS = ["pointerdown", "keydown", "scroll", "touchstart"] as const;

type Ended = { path: string; endedAt: number; durMs: number };

function sessionId(): string {
  try {
    const stored = sessionStorage.getItem("activity.sid");
    if (stored) return stored;
    const fresh = crypto.randomUUID();
    sessionStorage.setItem("activity.sid", fresh);
    return fresh;
  } catch {
    return crypto.randomUUID();
  }
}

export default function ActivityTracker() {
  const pathname = usePathname();
  const sid = useRef<string | null>(null);
  const queue = useRef<Ended[]>([]);
  const visit = useRef<{ path: string; timer: VisitTimer } | null>(null);
  const lastInteraction = useRef(0);
  const switchTo = useRef<(path: string) => void>(() => {});

  useEffect(() => {
    sid.current ??= sessionId();

    const end = () => {
      const current = visit.current;
      visit.current = null;
      if (!current) return;
      const now = Date.now();
      const durMs = current.timer.read(now);
      if (durMs > 0) queue.current.push({ path: current.path, endedAt: now, durMs });
    };

    const flush = () => {
      while (queue.current.length > 0) {
        const now = Date.now();
        const batch = queue.current.splice(0, BATCH_SIZE);
        const body = JSON.stringify({
          sid: sid.current,
          visits: batch.map((v) => ({ path: v.path, ageMs: now - v.endedAt, durMs: v.durMs })),
        });
        if (!navigator.sendBeacon?.(ENDPOINT, body)) {
          void fetch(ENDPOINT, { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(() => {});
        }
      }
    };

    const begin = (path: string) => {
      const now = Date.now();
      visit.current = { path, timer: createVisitTimer(now) };
      lastInteraction.current = now;
    };

    switchTo.current = (path) => {
      if (document.visibilityState !== "visible" || visit.current?.path === path) return;
      end();
      begin(path);
    };

    const onInteract = () => {
      const now = Date.now();
      if (!visit.current || now - lastInteraction.current < INTERACTION_THROTTLE_MS) return;
      lastInteraction.current = now;
      visit.current.timer.interact(now);
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        end();
        flush();
      } else if (!visit.current) {
        begin(window.location.pathname);
      }
    };

    const onPageHide = () => {
      end();
      flush();
    };

    if (document.visibilityState === "visible") begin(window.location.pathname);
    for (const type of INTERACTION_EVENTS) window.addEventListener(type, onInteract, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    const timer = window.setInterval(flush, FLUSH_INTERVAL_MS);

    return () => {
      end();
      flush();
      for (const type of INTERACTION_EVENTS) window.removeEventListener(type, onInteract, { capture: true });
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    switchTo.current(pathname);
  }, [pathname]);

  return null;
}
