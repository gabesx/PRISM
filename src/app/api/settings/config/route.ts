import { NextRequest, NextResponse } from "next/server";
import { hasPermission, requirePermission } from "@/lib/auth";
import { isEncryptionConfigured } from "@/lib/secretBox";
import {
  SECRET_SETTING_KEYS,
  SETTING_DEFAULTS,
  bumpCacheVersion,
  getAllSettings,
  getSetting,
  setSetting,
} from "@/lib/settings";
import { maskGoogleChatWebhookUrl } from "@/lib/performance/digest";
import { PRIVATE_KEY_PREFIXES } from "@/lib/performance/workloadAnalysis";
import { HIDDEN_PROJECTS_SETTING_KEY } from "@/lib/performance/qaRituals";
import { ATLASSIAN_URL_MESSAGE, isAtlassianSiteUrl } from "@/lib/performance/atlassianUrl";
import { HIDDEN_FEATURES_SETTING_KEY, sanitizeHidden } from "@/lib/features";
import { prisma } from "@/lib/db";
import { CLASSIFICATION_LIST_KEYS } from "@/lib/classification/config";
import { newClassificationConflicts, type RawListSettings } from "@/lib/classification/validate";
import { executionSemanticsAudit, EXECUTION_SEMANTICS_KEYS, validateExecutionSettings } from "@/lib/quality/ingest/semantics";

/**
 * What each caller may read, as explicit key lists (an allow-list, so a new setting is
 * hidden until someone decides it should be shown):
 *  - any performance user: only the keys a page they can open actually reads. Today that is the
 *    QA Rituals "hidden projects" tabs preference;
 *  - an admin (manage_settings): every registered setting except secrets and per-person data.
 * Secret values are never returned, not even blanked: an admin learns only whether one is saved.
 */
export const PERFORMANCE_USER_SETTING_KEYS: readonly string[] = [HIDDEN_PROJECTS_SETTING_KEY];

const isPrivateKey = (key: string) => PRIVATE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));

export function readableSettingKeys(isAdmin: boolean): string[] {
  if (!isAdmin) return [...PERFORMANCE_USER_SETTING_KEYS];
  return Object.keys(SETTING_DEFAULTS).filter((key) => !SECRET_SETTING_KEYS.includes(key) && !isPrivateKey(key));
}

async function readableSettings(isAdmin: boolean) {
  const all = await getAllSettings();
  const settings: Record<string, unknown> = {};
  for (const key of readableSettingKeys(isAdmin)) {
    if (key in all) settings[key] = all[key];
  }
  const secretsSaved: Record<string, boolean> = {};
  const secretsHints: Record<string, string> = {};
  if (isAdmin) {
    // Secrets owned by lib/config/authConfig.ts are not this endpoint's to report, even as a yes/no.
    for (const key of SECRET_SETTING_KEYS.filter((k) => k in SETTING_DEFAULTS)) {
      secretsSaved[key] = Boolean(all[key]);
      if (key === "performance.digest.webhook_url" && typeof all[key] === "string") {
        const hint = maskGoogleChatWebhookUrl(all[key] as string);
        if (hint) secretsHints[key] = hint;
      }
    }
  }
  return { settings, secretsSaved, secretsHints };
}

export async function GET() {
  const user = await requirePermission("access_performance");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }
  const { settings, secretsSaved, secretsHints } = await readableSettings(hasPermission(user, "manage_settings"));
  return NextResponse.json({
    success: true,
    settings,
    secrets_saved: secretsSaved,
    secrets_hints: secretsHints,
  });
}

export async function POST(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: { settings?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  if (!body.settings || typeof body.settings !== "object") {
    return NextResponse.json(
      { success: false, message: "`settings` object is required." },
      { status: 422 }
    );
  }

  // Checked before any write so a bad URL cannot leave a half-saved batch.
  const jiraUrl = body.settings["jira.url"];
  if (typeof jiraUrl === "string" && jiraUrl.trim() && !isAtlassianSiteUrl(jiraUrl.trim())) {
    return NextResponse.json({ success: false, message: ATLASSIAN_URL_MESSAGE }, { status: 422 });
  }

  // Test Execution semantics: typed, bounded values only (checked before any write).
  const execProblem = validateExecutionSettings(body.settings);
  if (execProblem) return NextResponse.json({ success: false, message: execProblem }, { status: 422 });

  // Jira issue classification: a type may have only one identity. Refuse a change that would introduce a contradiction (before any write, so nothing is
  // half-saved). A contradiction that already exists never blocks an unrelated save.
  if (CLASSIFICATION_LIST_KEYS.some((k) => k in body.settings!)) {
    const stored: RawListSettings = {};
    const candidate: RawListSettings = {};
    for (const k of CLASSIFICATION_LIST_KEYS) {
      stored[k] = await getSetting(k);
      if (k in body.settings) candidate[k] = body.settings[k];
    }
    const introduced = newClassificationConflicts(stored, candidate);
    if (introduced.length > 0) {
      return NextResponse.json({ success: false, message: introduced.map((c) => c.message).join(" "), conflicts: introduced }, { status: 422 });
    }
  }

  // Only known keys are writable — internal keys (cache version) are not client-settable.
  const changed: string[] = [];
  const semanticsBefore: Record<string, unknown> = {};
  for (const k of EXECUTION_SEMANTICS_KEYS) if (k in body.settings) semanticsBefore[k] = await getSetting(k);
  for (const [key, value] of Object.entries(body.settings)) {
    if (!(key in SETTING_DEFAULTS)) continue;
    // secrets: an empty value means "keep the current token"
    if (SECRET_SETTING_KEYS.includes(key)) {
      if (typeof value !== "string" || value.trim() === "") continue;
      const current = await getSetting<string>(key);
      if (value === current) continue;
      // Refuse rather than silently writing a token in the clear.
      if (!isEncryptionConfigured()) {
        return NextResponse.json(
          {
            success: false,
            message:
              "SETTINGS_ENCRYPTION_KEY is not configured — API tokens cannot be saved securely.",
          },
          { status: 503 }
        );
      }
    }
    await setSetting(key, key === HIDDEN_FEATURES_SETTING_KEY ? sanitizeHidden(value) : value);
    changed.push(key);
  }

  const semantics = executionSemanticsAudit(semanticsBefore, Object.fromEntries(EXECUTION_SEMANTICS_KEYS.filter((k) => k in body.settings!).map((k) => [k, body.settings![k]])));
  const version = await bumpCacheVersion();
  await prisma.auditLog.create({
    data: {
      userId: user.id,
      action: "settings.updated",
      // never log secret values, only which keys changed
      details: JSON.stringify({ keys: changed, cacheVersion: version, ...(Object.keys(semantics).length ? { semantics } : {}) }),
    },
  });

  return NextResponse.json({ success: true, changed, cache: { version } });
}
