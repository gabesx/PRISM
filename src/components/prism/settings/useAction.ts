"use client";

import { useState } from "react";
import type { ApiResult } from "../api";

/** Runs one change at a time: `busy` while it runs, then `notice` says how it went. `after` runs whether or not it worked, so the page shows what the server has. */
export function useAction(after: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState(0); // how many changes have finished
  const [notice, setNotice] = useState<string | null>(null);
  async function run(work: () => Promise<string>, doing: string | null = null) {
    setBusy(true);
    setNotice(doing);
    setNotice(await work());
    await after();
    setVersion((v) => v + 1);
    setBusy(false);
  }
  const act = (change: () => Promise<ApiResult<object>>, done: string) => run(async () => { const r = await change(); return r.ok ? done : r.message; });
  return { busy, notice, version, run, act };
}
export type Act = ReturnType<typeof useAction>["act"];
export type Run = ReturnType<typeof useAction>["run"];
