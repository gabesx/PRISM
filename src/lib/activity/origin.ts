function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

export function requestOriginAllowed(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (origin === null) {
    const site = headers.get("sec-fetch-site");
    return site === null || site === "same-origin";
  }
  const originHost = hostOf(origin);
  if (!originHost) return false;
  const host = headers.get("host");
  if (host && originHost === host) return true;
  const forwardedHost = headers.get("x-forwarded-host")?.split(",").at(-1)?.trim();
  return Boolean(forwardedHost) && originHost === forwardedHost;
}
