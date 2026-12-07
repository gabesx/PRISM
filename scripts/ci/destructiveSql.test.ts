import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The guard docker/deploy.sh runs over pending migrations before it lets a deploy continue.
const dir = mkdtempSync(join(tmpdir(), "destructive-sql-"));
let n = 0;

function hits(sql: string, file?: string): string[] {
  const path = file ?? join(dir, `m${n++}.sql`);
  if (!file) writeFileSync(path, sql);
  const run = spawnSync("bash", ["-c", 'source docker/lib/destructive-sql.sh && destructive_sql_hits "$1"', "_", path], { encoding: "utf8" });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.split("\n").filter(Boolean);
}

describe("destructive SQL guard — flags", () => {
  it.each([
    ["DROP TABLE", 'DROP TABLE "users";'],
    ["DROP COLUMN", 'ALTER TABLE "users" DROP COLUMN "email";'],
    ["TRUNCATE", 'TRUNCATE "settings";'],
    ["DELETE FROM", 'DELETE FROM "users";'],
    ["a column retype", 'ALTER TABLE "t" ALTER COLUMN "c" SET DATA TYPE INTEGER USING "c"::integer;'],
    ["a column retype (short form)", 'ALTER TABLE "t" ALTER COLUMN "c" TYPE text;'],
    ["lower case", 'drop table "users";'],
    ["a statement without a final semicolon", 'DELETE FROM "users"'],
  ])("%s", (_name, sql) => {
    expect(hits(sql)).toHaveLength(1);
  });

  it("keywords split across lines and indentation", () => {
    expect(hits('DROP\n    TABLE\n  "users";')).toHaveLength(1);
    expect(hits('ALTER TABLE "users"\n  DROP\n  COLUMN "email";')).toHaveLength(1);
    expect(hits('ALTER TABLE "t"\n  ALTER COLUMN "c"\n  SET DATA\n  TYPE bigint;')).toHaveLength(1);
    expect(hits('DELETE\nFROM "users";')).toHaveLength(1);
    expect(hits("TRUNCATE\t\t\"settings\";")).toHaveLength(1);
  });

  it("several statements on one line, flagging only the destructive one", () => {
    const found = hits('CREATE INDEX "i" ON "t"("c"); DROP TABLE "old"; ALTER TABLE "t" ADD COLUMN "x" INTEGER;');
    expect(found).toEqual(['DROP TABLE "old";']);
  });

  it("destructive SQL embedded in a DO block, a function body, dynamic SQL and a trigger body", () => {
    expect(hits('DO $$ BEGIN DELETE FROM "users" WHERE id > 0; END $$;')).not.toHaveLength(0);
    expect(hits("DO $$\nBEGIN\n  EXECUTE 'DROP TABLE \"users\"';\nEND\n$$;")).not.toHaveLength(0);
    expect(hits("CREATE FUNCTION f() RETURNS trigger AS $$\nBEGIN\n  TRUNCATE audit_logs;\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;")).not.toHaveLength(0);
    expect(hits("CREATE FUNCTION g() RETURNS trigger AS $$\nBEGIN\n  IF TG_OP = 'DELETE' THEN DELETE FROM users; END IF;\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;")).not.toHaveLength(0);
  });

  it("a destructive statement after a comment, or after a harmless trigger/FK on the same file", () => {
    expect(hits('-- cleanup\nDROP TABLE "x";')).toHaveLength(1);
    expect(hits('/* tidy */ DELETE FROM "x";')).toHaveLength(1);
    expect(hits('ALTER TABLE "a" ADD CONSTRAINT "f" FOREIGN KEY ("b") REFERENCES "c"("id") ON DELETE CASCADE;\nDELETE FROM "a";')).toHaveLength(1);
    expect(hits("CREATE TRIGGER t BEFORE INSERT OR UPDATE OR\n  DELETE ON x FOR EACH ROW EXECUTE FUNCTION f();\nDROP TABLE y;")).toHaveLength(1);
  });

  it("a '--' inside a string literal does not hide what follows on the same line", () => {
    expect(hits("INSERT INTO t VALUES ('a--b'); DROP TABLE \"x\";")).toHaveLength(1);
  });
});

describe("destructive SQL guard — does not flag", () => {
  it.each([
    ["ordinary DDL", 'CREATE TABLE "t" ("id" SERIAL NOT NULL, CONSTRAINT "t_pkey" PRIMARY KEY ("id"));\nALTER TABLE "t" ADD COLUMN "c" TEXT;'],
    ["a foreign key action", 'ALTER TABLE "a" ADD CONSTRAINT "f" FOREIGN KEY ("b") REFERENCES "c"("id") ON DELETE SET NULL ON UPDATE CASCADE;'],
    ["a trigger defined on delete", 'CREATE TRIGGER t BEFORE INSERT OR UPDATE OR DELETE ON "x" FOR EACH ROW EXECUTE FUNCTION f();'],
    ["a trigger that only branches on the event", "CREATE FUNCTION f() RETURNS trigger AS $$\nBEGIN\n  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;"],
    ["relaxing a constraint", 'ALTER TABLE "users" ALTER COLUMN "password_hash" DROP NOT NULL;'],
    ["a column called deleted_at or a *_type column", 'ALTER TABLE "users" ADD COLUMN "deleted_at" TIMESTAMP(3), ADD COLUMN "resource_type" TEXT;'],
    ["destructive words only in comments", '-- DROP TABLE users;\n/* DELETE FROM users; TRUNCATE x; */\nCREATE INDEX "i" ON "t"("c");'],
  ])("%s", (_name, sql) => {
    expect(hits(sql)).toEqual([]);
  });
});

describe("destructive SQL guard — the real migrations", () => {
  const root = "prisma/migrations";
  const names = readdirSync(root).filter((d) => /^\d{14}_/.test(d));

  it("passes the auth foundation migration (triggers, FKs and DROP NOT NULL are not data loss)", () => {
    expect(hits("", join(root, "20261105000000_auth_foundation", "migration.sql"))).toEqual([]);
  });

  it("passes the sessions and throttle migration (new tables, an INSERT of a setting, a CASCADE foreign key)", () => {
    expect(hits("", join(root, "20261106000000_auth_sessions_throttle", "migration.sql"))).toEqual([]);
  });

  it("passes the quality foundation migration (append-only snapshot triggers are not data loss)", () => {
    expect(hits("", join(root, "20261210000000_quality_foundation", "migration.sql"))).toEqual([]);
  });

  it("flags every migration the previous line-by-line guard flagged for a real reason (nothing was weakened)", () => {
    // The previous guard, verbatim: sed (ON DELETE only) | grep -i -E <pattern>. Its only false positive in this
    // history is the substring match on "deleted_at" columns, which the new guard rightly ignores.
    const OLD = "DROP[[:space:]]+TABLE|DROP[[:space:]]+COLUMN|TRUNCATE|DELETE|ALTER[[:space:]]+COLUMN.*TYPE";
    const flaggedForARealReason: string[] = [];
    for (const name of names) {
      if (name === "20261105000000_auth_foundation") continue; // its hits were trigger syntax and comments, asserted above
      if (name === "20261210000000_quality_foundation") continue; // its hits are the BEFORE UPDATE OR DELETE trigger events, asserted above
      const file = join(root, name, "migration.sql");
      const old = spawnSync("bash", ["-c", `sed -E 's/ON[[:space:]]+DELETE//I' "$1" | grep -i -E '${OLD}'`, "_", file], { encoding: "utf8" });
      const realOldHits = old.stdout.split("\n").filter((l) => l && !/deleted_at/i.test(l));
      if (realOldHits.length > 0) {
        flaggedForARealReason.push(name);
        expect(hits("", file).length, `${name} was flagged before and must still be`).toBeGreaterThan(0);
      }
    }
    expect(flaggedForARealReason).toContain("20260825000003_jira_sync_run"); // DROP TABLE "jira_sync_lock"
    expect(hits("", join(root, "20260709000000_init", "migration.sql"))).toEqual([]); // deleted_at columns are not deletions
  });
});
