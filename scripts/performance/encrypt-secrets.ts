/**
 * One-off: encrypt the API tokens already sitting in the settings table.
 *
 * Safe to run repeatedly — values already carrying the `enc:v1:` marker are
 * skipped. Decryption passes plaintext through unchanged, so the app keeps
 * working whether or not this has been run; this just closes the window.
 *
 *   SETTINGS_ENCRYPTION_KEY=… npx tsx scripts/performance/encrypt-secrets.ts
 */
import { PrismaClient } from "@prisma/client";
import { encryptSecret, isEncrypted, isEncryptionConfigured } from "../../src/lib/secretBox";
import { SECRET_SETTING_KEYS } from "../../src/lib/settings";

const prisma = new PrismaClient();

async function main() {
  if (!isEncryptionConfigured()) {
    console.error("SETTINGS_ENCRYPTION_KEY is not set (min 16 chars). Aborting.");
    process.exit(1);
  }

  const rows = await prisma.setting.findMany({ where: { key: { in: SECRET_SETTING_KEYS } } });
  let encrypted = 0;
  let skipped = 0;

  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      console.warn(`  ${row.key}: unparseable value, leaving alone`);
      skipped++;
      continue;
    }
    if (typeof parsed !== "string" || parsed === "") {
      skipped++;
      continue;
    }
    if (isEncrypted(parsed)) {
      console.log(`  ${row.key}: already encrypted`);
      skipped++;
      continue;
    }
    await prisma.setting.update({
      where: { key: row.key },
      data: { value: JSON.stringify(encryptSecret(parsed)) },
    });
    console.log(`  ${row.key}: encrypted`);
    encrypted++;
  }

  console.log(`\nDone — ${encrypted} encrypted, ${skipped} skipped.`);
  if (encrypted > 0) {
    console.log("Restart the app (or wait 15s) so cached settings pick up the new values.");
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
