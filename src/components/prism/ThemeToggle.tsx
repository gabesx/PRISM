"use client";

import { Moon, Sun } from "lucide-react";

/**
 * Light/dark switch, next to the notification bell. The theme is the `dark` class on <html>: the script in app/layout.tsx sets it before paint,
 * this flips it and remembers the choice. The icon follows the class through CSS (not state), so server and browser render the same markup.
 */
export default function ThemeToggle() {
  function toggle() {
    const dark = document.documentElement.classList.toggle("dark");
    try {
      localStorage.setItem("prism-theme", dark ? "dark" : "light");
    } catch {
      /* storage blocked: the choice lasts until reload */
    }
  }
  return (
    <button type="button" onClick={toggle} aria-label="Switch between light and dark mode" title="Switch between light and dark mode"
      className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500">
      <Moon size={18} aria-hidden="true" className="dark:hidden" />
      <Sun size={18} aria-hidden="true" className="hidden dark:block" />
    </button>
  );
}
