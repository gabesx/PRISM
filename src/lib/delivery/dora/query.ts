import type { NextResponse } from "next/server";
import { json, rangeFrom } from "@/lib/delivery/gate";
import type { Bucket } from "./engine";
import { UNMAPPED, type DoraQuery } from "./load";

// Query-string parsing shared by both DORA routes. Anything malformed is a 422; nothing is silently defaulted except the bucket.

const BUCKETS: readonly Bucket[] = ["day", "week", "month"];
const clean = (s: string | null, max: number): string | null | false => {
  const t = (s ?? "").trim();
  if (!t) return null;
  return t.length <= max && !/[\u0000-\u001f<>]/.test(t) ? t : false;
};

export function parseDoraQuery(q: URLSearchParams): DoraQuery | NextResponse {
  const period = rangeFrom(q);
  if ("status" in period) return period;
  const bucket = (q.get("bucket") ?? "week") as Bucket;
  if (!BUCKETS.includes(bucket)) return json({ message: "bucket must be day, week or month." }, 422);
  const repoRaw = q.get("repository");
  let repositoryId: number | null = null;
  if (repoRaw) {
    if (!/^\d{1,9}$/.test(repoRaw)) return json({ message: "repository is not valid." }, 422);
    repositoryId = Number(repoRaw);
  }
  const squad = clean(q.get("squad"), 100);
  const service = clean(q.get("service"), 120);
  if (squad === false || service === false) return json({ message: "A filter value is not valid." }, 422);
  return { period, bucket, repositoryId, squad: squad === "unmapped" ? UNMAPPED : squad, service };
}

export function parsePage(q: URLSearchParams): { page: number; pageSize: number } | NextResponse {
  const p = q.get("page") ?? "1", s = q.get("pageSize") ?? "50";
  if (!/^\d{1,6}$/.test(p) || !/^\d{1,3}$/.test(s)) return json({ message: "page and pageSize must be positive integers." }, 422);
  const page = Number(p), pageSize = Number(s);
  if (page < 1 || pageSize < 1 || pageSize > 100) return json({ message: "page must be at least 1 and pageSize between 1 and 100." }, 422);
  return { page, pageSize };
}
