"use client";

import { useState } from "react";

/**
 * One download at a time. The file is fetched rather than opened as a link, so a failure shows a message on the page instead
 * of replacing it with an error, and anything the server wants the user to know about the file (characters it could not draw,
 * Jira data it could not read) is shown after the download.
 */
export function useDownload() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const run = async (url: string, fallbackName: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(url);
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        throw new Error(json?.message ?? `Download failed (${res.status}).`);
      }
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
      const note = res.headers.get("x-download-notice");
      if (note) setNotice(note);
      else if (res.headers.get("x-export-capped") === "true") setNotice("The export stopped at 10,000 reports. Narrow the filters to get the rest.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Download failed.");
    } finally {
      setBusy(false);
    }
  };

  return { busy, error, notice, run, clear: () => (setError(null), setNotice(null)) };
}

export type Download = ReturnType<typeof useDownload>;

export const pdfUrl = (id: number) => `/api/qa/test-report-completion/pdf?id=${id}`;
export const csvUrl = (id: number) => `/api/qa/test-report-completion/export?id=${id}`;
