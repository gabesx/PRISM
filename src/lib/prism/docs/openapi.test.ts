import { describe, expect, it } from "vitest";
import { parseStructured, readOpenApi } from "./openapi";

const SPEC = `
openapi: 3.0.3
info: { title: Pets, version: "1.2.0", description: A pet store }
servers: [{ url: "https://api.example.com/v1", description: prod }]
tags: [{ name: pets, description: All about pets }]
paths:
  /pets:
    parameters:
      - { name: trace, in: header, schema: { type: string } }
    get:
      tags: [pets]
      summary: List pets
      parameters:
        - { name: limit, in: query, required: true, description: How many, schema: { type: integer, format: int32 } }
      responses:
        "200":
          description: A list
          content: { application/json: { schema: { type: array, items: { $ref: "#/components/schemas/Pet" } } } }
        default: { $ref: "#/components/responses/Err" }
    post:
      summary: Add a pet
      deprecated: true
      requestBody: { required: true, content: { application/json: { schema: { $ref: "#/components/schemas/Pet" } } } }
      responses: { "201": { description: Created } }
components:
  responses:
    Err: { description: Something failed, content: { application/json: { schema: { $ref: "#/components/schemas/Error" } } } }
  schemas:
    Pet:
      type: object
      required: [name]
      description: A pet
      properties:
        name: { type: string, description: Its name }
        kind: { type: string, enum: [cat, dog] }
        owner: { $ref: "#/components/schemas/Owner" }
    Owner: { type: object, properties: { id: { type: string, format: uuid } } }
    Error: { type: object, properties: { message: { type: string } } }
    Loop: { $ref: "#/components/schemas/Loop" }
`;

describe("readOpenApi", () => {
  const v = readOpenApi(SPEC, "yaml")!;
  it("reads the title, servers, tags, operations and their shared and own parameters", () => {
    expect(v).toMatchObject({ title: "Pets", apiVersion: "1.2.0", version: "3.0.3", servers: [{ url: "https://api.example.com/v1", description: "prod" }], tags: [{ name: "pets" }] });
    expect(v.operations.map((o) => `${o.method} ${o.path}`)).toEqual(["GET /pets", "POST /pets"]);
    const get = v.operations[0];
    expect(get.params.map((p) => [p.name, p.in, p.required, p.label])).toEqual([["trace", "header", false, "string"], ["limit", "query", true, "integer (int32)"]]);
    expect(v.operations[1].deprecated).toBe(true);
  });
  it("follows local $refs for responses, request bodies and schema properties", () => {
    const get = v.operations[0];
    expect(get.responses[0].contents[0]).toMatchObject({ mediaType: "application/json", schema: { label: "array<Pet>" } });
    expect(get.responses[0].contents[0].schema!.properties?.map((p) => p.name)).toEqual(["name", "kind", "owner"]); // an array shows its item's properties
    expect(get.responses[1]).toMatchObject({ status: "default", description: "Something failed" });
    expect(v.operations[1].body).toMatchObject({ required: true, contents: [{ schema: { label: "Pet" } }] });
  });
  it("lists component schemas with required flags, enums and referenced types, and survives a $ref loop", () => {
    const pet = v.schemas.find((s) => s.name === "Pet")!.schema;
    expect(pet.properties).toEqual([
      { name: "name", label: "string", required: true, description: "Its name" },
      { name: "kind", label: "enum(cat | dog)", required: false },
      { name: "owner", label: "Owner", required: false },
    ]);
    expect(v.schemas.map((s) => s.name)).toContain("Loop");
  });
  it("is null for anything that is not OpenAPI 3, for broken input, and for an alias bomb", () => {
    expect(readOpenApi("swagger: '2.0'\npaths: {}", "yaml")).toBeNull();
    expect(readOpenApi("a: [", "yaml")).toBeNull();
    expect(readOpenApi("[1,2]", "json")).toBeNull();
    expect(parseStructured(`a: &a [x]\n${Array.from({ length: 300 }, (_, i) => `k${i}: *a`).join("\n")}`, "yaml")).toBeNull();
    expect(parseStructured("x".repeat(1_000_001), "json")).toBeNull();
  });
  it("does not mistake bold words for aliases", () => {
    expect(readOpenApi(`openapi: 3.0.0\ninfo: { title: T, version: "1", description: "${"**Note** *see* ".repeat(300)}" }\npaths: {}`, "yaml")?.title).toBe("T");
  });
  it("does not multiply nested aliases into text (a few hundred bytes must not stall the server)", () => {
    let s = "openapi: 3.0.0\nx0: &a0 [z,z,z,z,z,z,z,z,z,z]\n";
    for (let i = 1; i <= 9; i++) s += `x${i}: &a${i} [${Array(10).fill(`*a${i - 1}`).join(",")}]\n`;
    const v = readOpenApi(`${s}components: { schemas: { A: { enum: [*a9, b] } } }\n`, "yaml")!;
    expect(v.schemas[0].schema.label).toBe("enum(object | b)");
  });
  it("a merge key copies nothing while loading (if js-yaml ever changes that, merges need a limit of their own)", () => {
    expect(parseStructured("a: &a { x: 1 }\nb: { <<: *a }", "yaml")).toEqual({ a: { x: 1 }, b: { "<<": { x: 1 } } });
    expect(parseStructured("a: &a { x: 1 }\nb: { !!merge x: *a }", "yaml")).toBeNull();
  });
  it("reads JSON too, and never follows a remote reference", () => {
    const j = readOpenApi(JSON.stringify({ openapi: "3.1.0", info: { title: "J", version: "1" }, paths: { "/x": { get: { responses: { "200": { description: "ok", content: { "text/plain": { schema: { $ref: "https://evil.example/s.json" } } } } } } } } }), "json")!;
    expect(j.operations[0].responses[0].contents[0].schema!.label).toBe("any");
  });
});
