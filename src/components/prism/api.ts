// The one way PRISM's client components call PRISM's own API: JSON in, JSON out, and a sentence to show when it did not work.
export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; message: string };

/** `status` is 0 when no answer came at all. `fallback` is shown when the server gave no message of its own. */
export async function requestJson<T = object>(url: string, { method = "GET", body, fallback = "That did not work.", keepalive }: { method?: string; body?: object; fallback?: string; keepalive?: boolean } = {}): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, { method, cache: "no-store", keepalive, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  } catch {
    return { ok: false, status: 0, message: "The request did not reach PRISM. Check your connection and try again." };
  }
  const data = (await res.json().catch(() => null)) as (T & { message?: unknown }) | null;
  if (res.ok && data !== null) return { ok: true, data };
  // An answer that is not JSON (a sign-in page from the catalogue, say) is not a success, whatever its status.
  return { ok: false, status: res.status, message: typeof data?.message === "string" ? data.message : fallback };
}
