// Date formatting shared by the screen and the PDF, so a date reads the same everywhere. No server or PDF imports.

/** "Nov 01, 2026" from a Y-m-d date. Blank stays blank. */
export const formatYmd = (ymd: string): string =>
  ymd ? new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" }) : "";

/** "Nov 01, 2026, 10:24 AM" from a timestamp, in the application's time zone. */
export const formatDateTime = (iso: string | Date, timeZone: string): string =>
  new Date(iso).toLocaleString("en-US", { month: "short", day: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit", timeZone });
