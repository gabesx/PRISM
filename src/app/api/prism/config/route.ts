import { NextRequest } from "next/server";
import { recordSecurityEvent } from "@/lib/audit/security";
import { isEncryptionConfigured } from "@/lib/secretBox";
import { getSetting, setSetting } from "@/lib/settings";
import { APP_ID_KEY, PRIVATE_KEY_KEY, WEBHOOK_SECRET_KEY } from "@/lib/prism/appConfig";
import { APP_ID_PATTERN, normalisePrivateKey, WEBHOOK_SECRET_MIN } from "@/lib/prism/config";
import { PRISM_ACCOUNT_KEY, PRISM_ENABLED_KEY, PRISM_SYNC_ENABLED_KEY } from "@/lib/prism/constants";
import { cleanHidden, HIDEABLE_SIDEBAR_IDS, SIDEBAR_HIDDEN_KEY } from "@/lib/prism/sidebar";
import { GITHUB_LOGIN } from "@/lib/prism/flags";
import { json, prismGate, readJson } from "@/lib/prism/gate";

// PRISM settings: the on/off switch, the one GitHub account whose installation is trusted, the GitHub App itself (App id, private key, webhook secret)
// and its OAuth client for GitHub Docs (id, secret, per-person link switch). The private key, webhook secret and client secret are write-only (an empty
// value keeps the saved one), encrypted at rest, and never returned or audited: the audit log only records that they changed. Needs prism_manage; works while PRISM is off (that is how it is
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
  if ("sidebarHidden" in body) {
    const v = body.sidebarHidden;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && HIDEABLE_SIDEBAR_IDS.includes(x))) return json({ message: `sidebarHidden must be a list of: ${HIDEABLE_SIDEBAR_IDS.join(", ")}.` }, 422);
    changes[SIDEBAR_HIDDEN_KEY] = cleanHidden(v);
  }
  if ("docsClientId" in body) {
    if (typeof body.docsClientId !== "string" || body.docsClientId.length > 200) return json({ message: "docsClientId must be text." }, 422);
    changes[DOCS_CLIENT_ID_KEY] = body.docsClientId.trim();
  }
  if ("docsUserLinkEnabled" in body) {
    if (typeof body.docsUserLinkEnabled !== "boolean") return json({ message: "docsUserLinkEnabled must be true or false." }, 422);
    changes[DOCS_USER_LINK_KEY] = body.docsUserLinkEnabled;
  }
  if ("appId" in body) {
    const v = typeof body.appId === "string" ? body.appId.trim() : null;
    if (v === null || (v !== "" && !APP_ID_PATTERN.test(v))) return json({ message: "appId must be the number shown on the GitHub App's page." }, 422);
    changes[APP_ID_KEY] = v;
  }
  // Write-only secrets: validated here, saved below. An empty value keeps what is saved.
  const secretWrites: { key: string; value: string; label: string }[] = [];
  if ("privateKey" in body && typeof body.privateKey !== "string") return json({ message: "privateKey must be text." }, 422);
  if (typeof body.privateKey === "string" && body.privateKey.trim()) {
    const b64 = normalisePrivateKey(body.privateKey);
    if (!b64) {
      const t = body.privateKey;
      const hint = /-----BEGIN (PUBLIC KEY|CERTIFICATE)/.test(t)
        ? "That is a public key or certificate; the App needs the private key (.pem) from its page under \"Private keys\"."
        : !/-----BEGIN (RSA )?PRIVATE KEY-----/.test(t) && /\s/.test(t.trim()) === false && t.trim().length < 80
          ? "That looks like a short token or secret, not a key. The private key is the .pem file (about 25 lines) you download from the App's page under \"Private keys\"."
          : "The key could not be read. Paste the whole .pem file, from -----BEGIN RSA PRIVATE KEY----- to -----END RSA PRIVATE KEY-----, without cutting anything off.";
      return json({ message: hint }, 422);
    }
    secretWrites.push({ key: PRIVATE_KEY_KEY, value: b64, label: "private key" });
  }
  if ("webhookSecret" in body && typeof body.webhookSecret !== "string") return json({ message: "webhookSecret must be text." }, 422);
  if (typeof body.webhookSecret === "string" && body.webhookSecret.trim()) {
    if (body.webhookSecret.trim().length < WEBHOOK_SECRET_MIN) return json({ message: `The webhook secret must be at least ${WEBHOOK_SECRET_MIN} characters.` }, 422);
    secretWrites.push({ key: WEBHOOK_SECRET_KEY, value: body.webhookSecret.trim(), label: "webhook secret" });
  }
  if (secretWrites.length > 0 && !isEncryptionConfigured()) return json({ message: "SETTINGS_ENCRYPTION_KEY is not configured: secrets cannot be saved securely." }, 503);
  const secret = typeof body.docsClientSecret === "string" ? body.docsClientSecret.trim() : "";
  if ("docsClientSecret" in body && typeof body.docsClientSecret !== "string") return json({ message: "docsClientSecret must be text." }, 422);
  if (secret) {
    if (!isEncryptionConfigured()) return json({ message: "SETTINGS_ENCRYPTION_KEY is not configured: secrets cannot be saved securely." }, 503);
    await setSetting(DOCS_CLIENT_SECRET_KEY, secret);
  }
  for (const w of secretWrites) await setSetting(w.key, w.value);
  if (Object.keys(changes).length === 0 && !secret && secretWrites.length === 0) return json({ message: "Nothing to change." }, 422);

  const before: Record<string, unknown> = {};
  for (const k of Object.keys(changes)) before[k] = await getSetting<unknown>(k);
  for (const [k, v] of Object.entries(changes)) await setSetting(k, v);
  await recordSecurityEvent({ actorId: gate.user.id, action: "prism.config_changed", resourceType: "prism_config", before, after: { ...changes, ...(secret ? { "client secret": "changed" } : {}), ...Object.fromEntries(secretWrites.map((w) => [w.label, "changed"])) } });
  return json({});
}
