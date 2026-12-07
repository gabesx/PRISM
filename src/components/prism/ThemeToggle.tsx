"use client";

import { useSyncExternalStore } from "react";
import { Monitor, Moon, Sun } from "lucide-react";

/**
 * Theme control, next to the notification bell: System (follow the OS), Light, Dark. One button that cycles through the three, because the sidebar
 * has room for one icon. The theme is the `dark` class on <html>: the script in app/layout.tsx sets it before paint from `prism-theme` in localStorage
 * ("light" or "dark"; anything else, or nothing, means System). Choosing System removes the saved value. While System is chosen the page follows the OS
 * live. Server and first client render show the System icon; the saved choice replaces it right after hydration.
 */
export type ThemePref = "system" | "light" | "dark";
const KEY = "prism-theme";
const ORDER: ThemePref[] = ["system", "light", "dark"];
const NAMES: Record<ThemePref, string> = { system: "System", light: "Light", dark: "Dark" };
const OS_DARK = "(prefers-color-scheme: dark)";

export function readPref(): ThemePref {
  try {
    const t = localStorage.getItem(KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

export function applyPref(p: ThemePref) {
  const dark = p === "dark" || (p === "system" && matchMedia(OS_DARK).matches);
  document.documentElement.classList.toggle("dark", dark);
}

const listeners = new Set<() => void>();
function subscribe(cb: () => void) {
  listeners.add(cb);
  const mq = matchMedia(OS_DARK);
  const onOs = () => readPref() === "system" && applyPref("system"); // follow the OS only while System is chosen
  const onStorage = (e: StorageEvent) => { if (e.key === KEY || e.key === null) { applyPref(readPref()); cb(); } }; // another tab changed it
  mq.addEventListener("change", onOs);
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(cb); mq.removeEventListener("change", onOs); window.removeEventListener("storage", onStorage); };
}

export default function ThemeToggle() {
  const pref = useSyncExternalStore(subscribe, readPref, () => "system" as ThemePref);
  const next = ORDER[(ORDER.indexOf(pref) + 1) % ORDER.length];
  function choose() {
    try {
      if (next === "system") localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      /* storage blocked: the choice lasts until reload */
    }
    applyPref(next);
    listeners.forEach((l) => l());
  }
  const label = `Theme: ${NAMES[pref]}. Switch to ${NAMES[next]}`;
  const Icon = pref === "system" ? Monitor : pref === "light" ? Sun : Moon;
  return (
    <button type="button" onClick={choose} aria-label={label} title={label}
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}
