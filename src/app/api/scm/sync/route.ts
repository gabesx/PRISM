import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { bumpCacheVersion, getSetting, setSetting } from "@/lib/settings";
import {
  buildGithubTokenCandidates,
  fetchGithubActivityEvents,
  getGithubCreds,
  getSavedGithubTokens,
  isGithubUnauthorized,
  summarizeGithubEvents,
} from "@/lib/scm/github";
import { persistScmEvents } from "@/lib/scm/store";
import { reapStaleScmSyncRuns, scmSyncWindow } from "@/lib/scm/scheduler";

// A first-ever pull walks every repo plus per-PR review enrichment — same long
// function budget as the sibling sync/backfill routes.
export const maxDuration = 300;

function todayIso(): string {
  return new Date().toISOString();
}

function daysAgoIso(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString();
}

const PRISMA_REGEN_HINT =
  "SCM Prisma models are unavailable at runtime. Run `npx prisma generate`, then restart the dev server.";

export async function POST(req: NextRequest) {
  try {
    const user = await requirePermission("manage_settings");
    if (!user) {
      return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
    }

    let body: { start_date?: string; end_date?: string } = {};
    try {
      body = await req.json();
    } catch {
      // use defaults
    }

    // No dates given at all ("just sync") → default to the scheduler's own
    // incremental window (since scm.last_sync_at, minus overlap, capped at 45
    // days) instead of a flat 14 days, so a manual trigger right after a sync
    // doesn't re-pull days that were already just synced. An explicit partial
    // override (one date given, not the other) keeps the simple fixed
    // defaults below — there's no clean "incremental" reading of that case.
    const noDatesGiven = !body.start_date && !body.end_date;
    const defaultWindow = noDatesGiven ? scmSyncWindow(await getSetting<string>("scm.last_sync_at")) : null;
    const startIso = body.start_date
      ? new Date(body.start_date).toISOString()
      : (defaultWindow?.startIso ?? daysAgoIso(14));
    const endIso = body.end_date
      ? new Date(body.end_date).toISOString()
      : (defaultWindow?.endIso ?? todayIso());
    if (Number.isNaN(new Date(startIso).getTime()) || Number.isNaN(new Date(endIso).getTime()) || startIso > endIso) {
      return NextResponse.json(
        { success: false, message: "`start_date` and `end_date` must be valid ISO dates." },
        { status: 422 }
      );
    }

    const collect = {
      prs: Boolean(await getSetting<boolean>("scm.collect_prs")),
      commits: Boolean(await getSetting<boolean>("scm.collect_commits")),
      issues: Boolean(await getSetting<boolean>("scm.collect_issues")),
      comments: Boolean(await getSetting<boolean>("scm.collect_comments")),
    };
    const prismaAny = prisma as unknown as Record<string, unknown>;
    const hasScmRepository = typeof (prismaAny.scmRepository as { upsert?: unknown } | undefined)?.upsert === "function";
    const hasScmActivity = typeof (prismaAny.scmActivity as { upsert?: unknown } | undefined)?.upsert === "function";
    const canLogScmRuns =
      typeof (prismaAny.scmSyncRun as { create?: unknown } | undefined)?.create === "function" &&
      typeof (prismaAny.scmSyncRun as { update?: unknown } | undefined)?.update === "function";

    if (!hasScmRepository || !hasScmActivity) {
      return NextResponse.json({ success: false, message: PRISMA_REGEN_HINT }, { status: 500 });
    }

    const summary = {
      github: null as null | {
        repos: number;
        prs: number;
        commits: number;
        issues: number;
        comments: number;
        events_persisted: number;
      },
    };
    const warnings: string[] = [];

    const githubCreds = await getGithubCreds();
    if (githubCreds) {
      let runId: number | null = null;
      // The partial unique index on scm_sync_runs(status) WHERE
      // status='running' (migration 20260825000002) rejects this insert if
      // cron or another manual trigger already has a sync in flight.
      if (canLogScmRuns) {
        try {
          await reapStaleScmSyncRuns();
          const run = await prisma.scmSyncRun.create({
            data: {
              provider: "github",
              scope: `manual:${githubCreds.org}`,
              status: "running",
              startedAt: new Date(),
            },
            select: { id: true },
          });
          runId = run.id;
        } catch {
          return NextResponse.json(
            { success: false, message: "An SCM sync is already running — try again shortly." },
            { status: 409 }
          );
        }
      }
      try {
        const savedGithub = await getSavedGithubTokens();
        const githubTokens = buildGithubTokenCandidates(savedGithub.authMode, {}, savedGithub);
        const tokenAttempts = githubTokens.length > 0 ? githubTokens : [githubCreds.token];
        // One pass only: the summary is derived from the same events, so a second
        // full crawl would double the API cost against the same token.
        let result: Awaited<ReturnType<typeof fetchGithubActivityEvents>> | null = null;
        let lastGithubError: unknown = null;

        for (const token of tokenAttempts) {
          try {
            result = await fetchGithubActivityEvents({ ...githubCreds, token }, startIso, endIso, collect);
            break;
          } catch (error) {
            lastGithubError = error;
            if (!isGithubUnauthorized(error)) break;
          }
        }

        if (!result) throw (lastGithubError ?? new Error("GitHub sync failed"));
        const events = result.events;
        const github = summarizeGithubEvents(events);
        if (result.enrichmentFailures > 0) {
          warnings.push(
            `GitHub first-review enrichment failed for ${result.enrichmentFailures} merged PR(s); those cycle-time stages are incomplete.`
          );
        }
        const eventsPersisted = await persistScmEvents(events);
        summary.github = {
          repos: github.repos,
          prs: github.prs,
          commits: github.commits,
          issues: github.issues,
          comments: github.comments,
          events_persisted: eventsPersisted,
        };
        if (runId != null) {
          await prisma.scmSyncRun.update({
            where: { id: runId },
            data: {
              status: "success",
              finishedAt: new Date(),
              summary: JSON.stringify(summary.github),
            },
          });
        }
      } catch (error) {
        const msg = `GitHub sync warning: ${(error as Error).message}`;
        warnings.push(msg);
        if (runId != null) {
          await prisma.scmSyncRun.update({
            where: { id: runId },
            data: { status: "failed", finishedAt: new Date(), error: msg },
          });
        }
      }
    }

    if (!summary.github) {
      const githubEnabled = Boolean(await getSetting<boolean>("github.enabled"));
      const githubOrg = String((await getSetting<string>("github.org")) ?? "").trim();
      const githubAuthMode = String((await getSetting<string>("github.auth_mode")) ?? "pat").trim().toLowerCase();
      const githubPat = String((await getSetting<string>("github.api_token")) ?? "").trim();
      const githubOauth = String((await getSetting<string>("github.oauth_access_token")) ?? "").trim();

      return NextResponse.json(
        {
          success: false,
          message:
            warnings.length > 0 ? warnings.join(" | ") : "No source-control integration is enabled or configured.",
          debug: {
            github: {
              enabled: githubEnabled,
              org_set: Boolean(githubOrg),
              auth_mode: githubAuthMode,
              pat_saved: Boolean(githubPat),
              oauth_saved: Boolean(githubOauth),
            },
          },
        },
        { status: 422 }
      );
    }

    const syncedAt = new Date().toISOString();
    await setSetting("scm.last_sync_at", syncedAt);
    const version = await bumpCacheVersion();
    await prisma.auditLog.create({
      data: {
        userId: user.id,
        action: "scm.sync",
        details: JSON.stringify({ startIso, endIso, summary, warnings, cacheVersion: version }),
      },
    });

    return NextResponse.json({
      success: true,
      message: warnings.length ? "Sync completed with warnings." : "Sync completed.",
      period: { start_date: startIso, end_date: endIso },
      summary,
      warnings,
      synced_at: syncedAt,
      cache: { version },
    });
  } catch (error) {
    return NextResponse.json(
      { success: false, message: `Sync failed: ${(error as Error).message}` },
      { status: 500 }
    );
  }
}
