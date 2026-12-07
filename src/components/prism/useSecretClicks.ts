"use client";

import { useRef } from "react";
import { useRouter } from "next/navigation";

const CLICKS = 7;
const MAX_GAP_MS = 2000;

/**
 * Easter egg: the only way into /settings. Seven quick clicks on an element send the person there. Nothing about the element may look clickable
 * (no link, no pointer cursor, no button role), and a pause longer than MAX_GAP_MS starts the count over.
 */
export function useSecretClicks(href: string) {
  const router = useRouter();
  const state = useRef({ count: 0, last: 0 });
  return () => {
    const now = Date.now();
    const s = state.current;
    s.count = now - s.last > MAX_GAP_MS ? 1 : s.count + 1;
    s.last = now;
    if (s.count >= CLICKS) {
      s.count = 0;
      router.push(href);
    }
  };
}
