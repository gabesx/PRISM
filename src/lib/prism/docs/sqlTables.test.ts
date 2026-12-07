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
