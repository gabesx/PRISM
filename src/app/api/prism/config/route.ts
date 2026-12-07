import { NextRequest } from "next/server";
import { recordSecurityEvent } from "@/lib/audit/security";
import { isEncryptionConfigured } from "@/lib/secretBox";
import { getSetting, setSetting } from "@/lib/settings";
import { PRISM_ACCOUNT_KEY, PRISM_ENABLED_KEY, PRISM_SYNC_ENABLED_KEY } from "@/lib/prism/constants";
import { GITHUB_LOGIN } from "@/lib/prism/flags";
import { json, prismGate, readJson } from "@/lib/prism/gate";

// PRISM settings: the on/off switch, the one GitHub account whose installation is trusted, and the GitHub Docs OAuth client (id, secret, per-person
// link switch). The App id, private key and webhook secret are deployment environment values and are not readable or writable here. The client
// secret is write-only (an empty value keeps the saved one) and is never audited. Needs prism_manage; works while PRISM is off (that is how it is
// switched on).

const DOCS_CLIENT_ID_KEY = "prism.docs.client_id";
const DOCS_USER_LINK_KEY = "prism.docs.user_link_enabled";
const DOCS_CLIENT_SECRET_KEY = "prism.docs.client_secret";

export async function PUT(req: NextRequest) {
  const gate = await prismGate("prism_manage", { requireEnabled: false });
  if (!gate.ok) return gate.response;
  const body = await readJson(req);
  if (!body) return json({ message: "Send a JSON object." }, 400);

  const changes: Record<string, unknown> = {};
  if ("enabled" in body) {
    if (typeof body.enabled !== "boolean") return json({ message: "enabled must be true or false." }, 422);
    changes[PRISM_ENABLED_KEY] = body.enabled;
  }
  if ("syncEnabled" in body) {
    if (typeof body.syncEnabled !== "boolean") return json({ message: "syncEnabled must be true or false." }, 422);
    changes[PRISM_SYNC_ENABLED_KEY] = body.syncEnabled;
  }
  if ("accountLogin" in body) {
    const v = typeof body.accountLogin === "string" ? body.accountLogin.trim() : null;
    if (v === null || (v !== "" && !GITHUB_LOGIN.test(v))) return json({ message: "accountLogin must be a GitHub organisation or user name." }, 422);
    changes[PRISM_ACCOUNT_KEY] = v;
  }
  if ("docsClientId" in body) {
    if (typeof body.docsClientId !== "string" || body.docsClientId.length > 200) return json({ message: "docsClientId must be text." }, 422);
    changes[DOCS_CLIENT_ID_KEY] = body.docsClientId.trim();
  }
  if ("docsUserLinkEnabled" in body) {
    if (typeof body.docsUserLinkEnabled !== "boolean") return json({ message: "docsUserLinkEnabled must be true or false." }, 422);
    changes[DOCS_USER_LINK_KEY] = body.docsUserLinkEnabled;
  }
  const secret = typeof body.docsClientSecret === "string" ? body.docsClientSecret.trim() : "";
  if ("docsClientSecret" in body && typeof body.docsClientSecret !== "string") return json({ message: "docsClientSecret must be text." }, 422);
  if (secret) {
    if (!isEncryptionConfigured()) return json({ message: "SETTINGS_ENCRYPTION_KEY is not configured: secrets cannot be saved securely." }, 503);
    await setSetting(DOCS_CLIENT_SECRET_KEY, secret);
  }
  if (Object.keys(changes).length === 0 && !secret) return json({ message: "Nothing to change." }, 422);

  const before: Record<string, unknown> = {};
  for (const k of Object.keys(changes)) before[k] = await getSetting<unknown>(k);
  for (const [k, v] of Object.entries(changes)) await setSetting(k, v);
  await recordSecurityEvent({ actorId: gate.user.id, action: "prism.config_changed", resourceType: "prism_config", before, after: changes });
  return json({});
}
