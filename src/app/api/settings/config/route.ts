import { NextRequest, NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth";
import { isEncryptionConfigured } from "@/lib/secretBox";
import { SECRET_SETTING_KEYS, bumpCacheVersion, getSetting, setSetting } from "@/lib/settings";
import { prisma } from "@/lib/db";
import { GENERAL_SETTING_KEYS as WRITABLE_KEYS } from "@/lib/settingsKeys";


export async function POST(req: NextRequest) {
  const user = await requirePermission("manage_settings");
  if (!user) return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });

  let body: { settings?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ success: false, message: "Invalid request." }, { status: 400 });
  }
  if (!body.settings || typeof body.settings !== "object") {
    return NextResponse.json({ success: false, message: "`settings` object is required." }, { status: 422 });
  }

  const changed: string[] = [];
  for (const key of WRITABLE_KEYS) {
    if (!(key in body.settings)) continue;
    const value = body.settings[key];
    if (SECRET_SETTING_KEYS.includes(key)) {
      // an empty secret means "keep the current one"
      if (typeof value !== "string" || value.trim() === "") continue;
      if (value === (await getSetting<string>(key))) continue;
      if (!isEncryptionConfigured()) {
        return NextResponse.json({ success: false, message: "SETTINGS_ENCRYPTION_KEY is not configured — secrets cannot be saved securely." }, { status: 503 });
      }
    }
    await setSetting(key, value);
    changed.push(key);
  }

  const version = await bumpCacheVersion();
  await prisma.auditLog.create({
    // never log secret values, only which keys changed
    data: { userId: user.id, action: "settings.updated", details: JSON.stringify({ keys: changed, cacheVersion: version }) },
  });
  return NextResponse.json({ success: true, changed, cache: { version } });
}
