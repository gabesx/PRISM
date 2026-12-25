import { load } from "js-yaml";

// Turns an OpenAPI 3.x document (YAML or JSON) into a plain view model the page can draw: endpoints grouped by tag, their parameters, request bodies
// and responses, and the component schemas. Read-only and bounded. Only local "#/..." references are followed (never a URL or a file), to a small
// depth, and a reference loop is cut. Anything unexpected is skipped rather than failing the whole page.

export type SchemaView = { label: string; description?: string; properties?: { name: string; label: string; required: boolean; description?: string }[] };
export type Content = { mediaType: string; schema: SchemaView | null };
export type Param = { name: string; in: string; required: boolean; label: string; description?: string };
export type Operation = {
  method: string;
  path: string;
  summary?: string;
  description?: string;
  tags: string[];
  deprecated: boolean;
  params: Param[];
  body: { required: boolean; description?: string; contents: Content[] } | null;
  responses: { status: string; description?: string; contents: Content[] }[];
};
export type OpenApiView = {
  version: string;
  title: string;
  apiVersion: string;
  description?: string;
  servers: { url: string; description?: string }[];
  tags: { name: string; description?: string }[];
  operations: Operation[];
  schemas: { name: string; schema: SchemaView }[];
  truncated: boolean;
};

const MAX_TEXT = 1_000_000;
const MAX_ALIASES = 200;
const MAX_OPERATIONS = 500;
const MAX_SCHEMAS = 300;
const MAX_ITEMS = 100;
const MAX_REF_DEPTH = 5;
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 2000): string | undefined => (typeof v === "string" && v.trim() ? v.slice(0, max) : undefined);

/** An alias is an object or list reached a second time. Every object is visited once, however often it is shared, so this cannot itself blow up. */
function tooManyAliases(doc: unknown): boolean {
  const seen = new Set<object>();
  const todo = [doc];
  let aliases = 0;
  while (todo.length) {
    const v = todo.pop();
    if (typeof v !== "object" || v === null) continue;
    if (seen.has(v)) {
      if (++aliases > MAX_ALIASES) return true;
      continue;
    }
    seen.add(v);
    for (const child of Object.values(v)) todo.push(child);
  }
  return false;
}

/** Parse text as YAML or JSON. Null when it is not parseable, too large, or looks like an alias bomb. */
export function parseStructured(text: string, kind: "yaml" | "json"): unknown {
  if (text.length > MAX_TEXT) return null;
  try {
    if (kind === "json") return JSON.parse(text);
    const doc = load(text); // the default schema has no merge ("<<"), so an alias only ever shares an object: counting them after loading is enough
    return tooManyAliases(doc) ? null : doc;
  } catch {
    return null;
  }
}

function pointer(root: Obj, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined; // local references only
  let cur: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObj(cur) && !Array.isArray(cur)) return undefined;
    cur = (cur as Obj)[key];
  }
  return cur;
}

/** Follow a local $ref (a few levels). Returns the target and the name it was referenced by, if any. */
function deref(root: Obj, node: unknown, seen: Set<string> = new Set()): { value: unknown; name?: string } {
  let name: string | undefined;
  let cur = node;
  for (let i = 0; i < MAX_REF_DEPTH && isObj(cur) && typeof cur.$ref === "string"; i++) {
    const ref = cur.$ref;
    if (seen.has(ref)) return { value: undefined, name };
    seen.add(ref);
    name = ref.slice(ref.lastIndexOf("/") + 1).replace(/~1/g, "/");
    cur = pointer(root, ref);
  }
  return { value: cur, name };
}

/** Never String() a list or object: nested aliases would multiply into a text of any length. */
const enumValue = (v: unknown) => (typeof v === "object" && v !== null ? "object" : String(v).slice(0, 30));

function labelOf(root: Obj, schema: unknown, depth = 0): string {
  if (isObj(schema) && typeof schema.$ref === "string" && !schema.$ref.startsWith("#/")) return "any"; // a URL or file reference: never followed
  const { value, name } = deref(root, schema);
  if (name && isObj(schema) && typeof schema.$ref === "string") return name;
  if (!isObj(value)) return "any";
  if (Array.isArray(value.enum)) return `enum(${value.enum.slice(0, 8).map(enumValue).join(" | ")}${value.enum.length > 8 ? " | …" : ""})`;
  for (const k of ["oneOf", "anyOf", "allOf"] as const) {
    const parts = value[k];
    if (Array.isArray(parts) && depth < 3) return `${k}<${parts.slice(0, 5).map((p) => labelOf(root, p, depth + 1)).join(", ")}>`;
  }
  const t = str(value.type, 30) ?? (isObj(value.properties) ? "object" : "any");
  if (t === "array") return depth < 3 ? `array<${labelOf(root, value.items, depth + 1)}>` : "array";
  const fmt = str(value.format, 30);
  return fmt ? `${t} (${fmt})` : t;
}

function schemaView(root: Obj, schema: unknown): SchemaView | null {
  if (schema === undefined) return null;
  const { value } = deref(root, schema);
  const view: SchemaView = { label: labelOf(root, schema) };
  if (isObj(value)) {
    const description = str(value.description);
    if (description) view.description = description;
    // An array of objects shows the item's properties; allOf merges its parts' properties.
    let target: Obj = value;
    if (str(value.type) === "array") {
      const items = deref(root, value.items).value;
      if (isObj(items)) target = items;
    }
    const props: Obj = {};
    const required = new Set<string>();
    const collect = (o: Obj, d: number) => {
      if (isObj(o.properties)) Object.assign(props, o.properties);
      if (Array.isArray(o.required)) for (const r of o.required) if (typeof r === "string") required.add(r);
      if (Array.isArray(o.allOf) && d < 3) for (const part of o.allOf) { const p = deref(root, part).value; if (isObj(p)) collect(p, d + 1); }
    };
    collect(target, 0);
    const names = Object.keys(props);
    if (names.length) {
      view.properties = names.slice(0, MAX_ITEMS).map((name) => {
        const p = deref(root, props[name]).value;
        return { name, label: labelOf(root, props[name]), required: required.has(name), ...(isObj(p) && str(p.description) ? { description: str(p.description, 300) } : {}) };
      });
    }
  }
  return view;
}

function contents(root: Obj, node: unknown): Content[] {
  const c = deref(root, node).value;
  if (!isObj(c) || !isObj(c.content)) return [];
  return Object.entries(c.content).slice(0, 10).map(([mediaType, v]) => ({ mediaType: mediaType.slice(0, 100), schema: isObj(v) ? schemaView(root, v.schema) : null }));
}

export function openApiView(doc: unknown): OpenApiView | null {
  if (!isObj(doc) || typeof doc.openapi !== "string" || !doc.openapi.startsWith("3.")) return null;
  const info = isObj(doc.info) ? doc.info : {};
  const view: OpenApiView = {
    version: doc.openapi.slice(0, 10),
    title: str(info.title, 200) ?? "API",
    apiVersion: str(info.version, 50) ?? "",
    ...(str(info.description, 5000) ? { description: str(info.description, 5000) } : {}),
    servers: (Array.isArray(doc.servers) ? doc.servers : []).filter(isObj).slice(0, 10).map((s) => ({ url: str(s.url, 300) ?? "", ...(str(s.description, 200) ? { description: str(s.description, 200) } : {}) })).filter((s) => s.url),
    tags: (Array.isArray(doc.tags) ? doc.tags : []).filter(isObj).slice(0, MAX_ITEMS).map((t) => ({ name: str(t.name, 100) ?? "", ...(str(t.description, 500) ? { description: str(t.description, 500) } : {}) })).filter((t) => t.name),
    operations: [],
    schemas: [],
    truncated: false,
  };
  const paths = isObj(doc.paths) ? doc.paths : {};
  for (const [path, rawItem] of Object.entries(paths)) {
    const item = deref(doc, rawItem).value;
    if (!isObj(item)) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = item[method];
      if (!isObj(op)) continue;
      if (view.operations.length >= MAX_OPERATIONS) { view.truncated = true; break; }
      const params: Param[] = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])].slice(0, MAX_ITEMS).flatMap((raw) => {
        const p = deref(doc, raw).value;
        if (!isObj(p) || !str(p.name, 100)) return [];
        return [{ name: str(p.name, 100)!, in: str(p.in, 20) ?? "query", required: p.required === true, label: labelOf(doc, p.schema), ...(str(p.description, 500) ? { description: str(p.description, 500) } : {}) }];
      });
      const bodyNode = deref(doc, op.requestBody).value;
      const responses = isObj(op.responses) ? Object.entries(op.responses).slice(0, 30).map(([status, raw]) => {
        const r = deref(doc, raw).value;
        return { status: status.slice(0, 10), ...(isObj(r) && str(r.description, 500) ? { description: str(r.description, 500) } : {}), contents: contents(doc, r) };
      }) : [];
      view.operations.push({
        method: method.toUpperCase(),
        path: path.slice(0, 300),
        ...(str(op.summary, 300) ? { summary: str(op.summary, 300) } : {}),
        ...(str(op.description, 3000) ? { description: str(op.description, 3000) } : {}),
        tags: (Array.isArray(op.tags) ? op.tags : []).filter((t): t is string => typeof t === "string").slice(0, 5).map((t) => t.slice(0, 100)),
        deprecated: op.deprecated === true,
        params,
        body: isObj(bodyNode) ? { required: bodyNode.required === true, ...(str(bodyNode.description, 500) ? { description: str(bodyNode.description, 500) } : {}), contents: contents(doc, bodyNode) } : null,
        responses,
      });
    }
  }
  const components = isObj(doc.components) && isObj(doc.components.schemas) ? doc.components.schemas : {};
  const names = Object.keys(components);
  if (names.length > MAX_SCHEMAS) view.truncated = true;
  for (const name of names.slice(0, MAX_SCHEMAS)) {
    const s = schemaView(doc, components[name]);
    if (s) view.schemas.push({ name: name.slice(0, 100), schema: s });
  }
  return view;
}

/** Text -> view, or null when the file is not an OpenAPI 3 document. */
export function readOpenApi(text: string, kind: "yaml" | "json"): OpenApiView | null {
  return openApiView(parseStructured(text, kind));
}
