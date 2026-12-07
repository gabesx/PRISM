import { describe, expect, it } from "vitest";
import { parseCreateTables } from "./sqlTables";

describe("parseCreateTables", () => {
  it("reads columns, types and PK / FK / UK from a CREATE TABLE", () => {
    const [t] = parseCreateTables(`CREATE TABLE events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      owner_user_id UUID NOT NULL REFERENCES users(id),
      code VARCHAR(6) UNIQUE NOT NULL, -- short code
      slug VARCHAR(120) UNIQUE NOT NULL,
      title TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT now()
    );`);
    expect(t.name).toBe("events");
    expect(t.columns.map((c) => [c.name, c.type, c.keys.join()])).toEqual([
      ["id", "UUID", "PK"], ["owner_user_id", "UUID", "FK"], ["code", "VARCHAR(6)", "UK"], ["slug", "VARCHAR(120)", "UK"], ["title", "TEXT", ""], ["created_at", "TIMESTAMPTZ", ""],
    ]);
  });
  it("applies table-level PRIMARY KEY, FOREIGN KEY and UNIQUE, and skips other constraints", () => {
    const [t] = parseCreateTables(`create table if not exists public."rsvp" (a int, b int, c numeric(10, 2), CONSTRAINT pk PRIMARY KEY (a, b), FOREIGN KEY (c) REFERENCES x(id), UNIQUE (b), CHECK (a > 0));`);
    expect(t.name).toBe("rsvp");
    expect(t.columns.map((c) => `${c.name}:${c.type}:${c.keys.join("+")}`)).toEqual(["a:int:PK", "b:int:PK+UK", "c:numeric(10,2):FK"]);
  });
  it("finds several tables, and returns nothing for SQL without CREATE TABLE", () => {
    expect(parseCreateTables("CREATE TABLE a (x int);\nCREATE TABLE b (y text);").map((t) => t.name)).toEqual(["a", "b"]);
    expect(parseCreateTables("SELECT * FROM events;")).toEqual([]);
    expect(parseCreateTables("CREATE TABLE broken (x int")).toEqual([]);
  });
});

import { erDiagram } from "./sqlTables";
describe("references and erDiagram", () => {
  it("reads inline REFERENCES, table-level FOREIGN KEY and ALTER TABLE ... ADD FOREIGN KEY", () => {
    const t = parseCreateTables(`
      CREATE TABLE users (id UUID PRIMARY KEY);
      CREATE TABLE events (id UUID PRIMARY KEY, owner UUID REFERENCES public.users(id), org_id INT, host INT, FOREIGN KEY (org_id) REFERENCES orgs (id) ON DELETE CASCADE);
      ALTER TABLE ONLY events ADD CONSTRAINT fk_host FOREIGN KEY (host) REFERENCES users(id);`);
    const events = t.find((x) => x.name === "events")!;
    expect(events.columns.map((c) => [c.name, c.references?.table, c.references?.column ?? null])).toEqual([["id", undefined, null], ["owner", "users", "id"], ["org_id", "orgs", "id"], ["host", "users", "id"]]);
    expect(events.columns.find((c) => c.name === "host")!.keys).toContain("FK");
  });
  it("draws only relations between tables of the block, one-to-one when the key is unique, and returns null when there are none", () => {
    const t = parseCreateTables(`CREATE TABLE users (id UUID PRIMARY KEY);
      CREATE TABLE events (id UUID PRIMARY KEY, owner UUID NOT NULL REFERENCES users(id), org INT REFERENCES orgs(id));
      CREATE TABLE profiles (user_id UUID UNIQUE REFERENCES users(id));`);
    const d = erDiagram(t)!;
    expect(d.startsWith("erDiagram")).toBe(true);
    expect(d).toContain('users ||--o{ events : "owner"');
    expect(d).toContain('users ||--o| profiles : "user_id"');
    expect(d).not.toContain("orgs");
    expect(d).toContain("UUID id PK");
    expect(erDiagram(parseCreateTables("CREATE TABLE a (x int); CREATE TABLE b (y int);"))).toBeNull();
  });
});
