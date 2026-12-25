"use client";

import { useEffect } from "react";
import PageError from "@/components/prism/PageError";
import { applyPref, readPref } from "@/components/prism/ThemeToggle";
import "./globals.css";

/** The root layout itself failed: this replaces the whole document, so it brings the styles and applies the saved theme on its own. */
export default function GlobalError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => applyPref(readPref()), []);
  return (
    <html lang="en">
      <body className="app-bg min-h-screen">
        <title>Something went wrong · PRISM</title>
        <main className="mx-auto max-w-xl px-4 py-16"><PageError title="PRISM could not be loaded." retry={retry} /></main>
      </body>
    </html>
  );
}
