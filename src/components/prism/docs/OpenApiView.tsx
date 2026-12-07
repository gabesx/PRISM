import type { Content, OpenApiView as Model, Operation, SchemaView } from "@/lib/prism/docs/openapi";

// An OpenAPI 3 document as something a person can read: endpoints grouped by tag (each folds open), then the schemas. Plain server markup, no script.
// All text comes from the repository's file and is only ever rendered as text.

const METHOD_STYLE: Record<string, string> = {
  GET: "bg-sky-100 text-sky-800", POST: "bg-emerald-100 text-emerald-800", PUT: "bg-amber-100 text-amber-800", PATCH: "bg-orange-100 text-orange-800",
  DELETE: "bg-red-100 text-red-800", OPTIONS: "bg-slate-200 text-slate-700", HEAD: "bg-slate-200 text-slate-700", TRACE: "bg-slate-200 text-slate-700",
};
const statusStyle = (s: string) => (s.startsWith("2") ? "text-emerald-700" : s.startsWith("3") ? "text-sky-700" : s.startsWith("4") ? "text-amber-700" : s.startsWith("5") ? "text-red-700" : "text-slate-600");
const code = "rounded bg-slate-100 px-1 py-0.5 font-mono text-[0.6875rem] text-slate-700";

function Props({ schema }: { schema: SchemaView }) {
  if (!schema.properties?.length) return null;
  return (
    <div className="mt-1 overflow-x-auto rounded-lg border border-slate-200">
      <table className="min-w-full border-collapse text-xs">
        <thead className="bg-slate-50 text-left text-slate-500"><tr><th className="px-2.5 py-1.5 font-medium">Property</th><th className="px-2.5 py-1.5 font-medium">Type</th><th className="px-2.5 py-1.5 font-medium">Description</th></tr></thead>
        <tbody>
          {schema.properties.map((p) => (
            <tr key={p.name} className="border-t border-slate-100 align-top">
              <td className="px-2.5 py-1.5 font-mono font-medium text-slate-800">{p.name}{p.required && <span className="ml-1 text-red-600" title="required">*</span>}</td>
              <td className="px-2.5 py-1.5"><span className={code}>{p.label}</span></td>
              <td className="px-2.5 py-1.5 text-slate-600">{p.description ?? ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Contents({ items }: { items: Content[] }) {
  return (
    <>
      {items.map((c) => (
        <div key={c.mediaType} className="mt-1.5">
          <p className="text-xs text-slate-500"><span className={code}>{c.mediaType}</span>{c.schema && <> as <span className={code}>{c.schema.label}</span></>}</p>
          {c.schema && <Props schema={c.schema} />}
        </div>
      ))}
    </>
  );
}

function Endpoint({ op }: { op: Operation }) {
  return (
    <details className="group/op rounded-lg border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3 py-2 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
        <span className={`inline-block w-16 rounded px-1.5 py-0.5 text-center font-mono text-[0.6875rem] font-bold ${METHOD_STYLE[op.method] ?? "bg-slate-200 text-slate-700"}`}>{op.method}</span>
        <span className={`break-all font-mono text-[0.8125rem] font-medium ${op.deprecated ? "text-slate-500 line-through" : "text-slate-900"}`}>{op.path}</span>
        {op.summary && <span className="text-xs text-slate-500">{op.summary}</span>}
        {op.deprecated && <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[0.625rem] font-semibold uppercase text-slate-600">deprecated</span>}
      </summary>
      <div className="space-y-3 border-t border-slate-100 px-4 py-3 text-sm">
        {op.description && <p className="whitespace-pre-line text-slate-700">{op.description}</p>}
        {op.params.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Parameters</h4>
            <div className="mt-1 overflow-x-auto rounded-lg border border-slate-200">
              <table className="min-w-full border-collapse text-xs">
                <tbody>
                  {op.params.map((p) => (
                    <tr key={`${p.in}:${p.name}`} className="border-t border-slate-100 first:border-0 align-top">
                      <td className="px-2.5 py-1.5 font-mono font-medium text-slate-800">{p.name}{p.required && <span className="ml-1 text-red-600" title="required">*</span>}</td>
                      <td className="px-2.5 py-1.5 text-slate-500">{p.in}</td>
                      <td className="px-2.5 py-1.5"><span className={code}>{p.label}</span></td>
                      <td className="px-2.5 py-1.5 text-slate-600">{p.description ?? ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        {op.body && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Request body{op.body.required ? " (required)" : ""}</h4>
            {op.body.description && <p className="text-xs text-slate-600">{op.body.description}</p>}
            <Contents items={op.body.contents} />
          </div>
        )}
        {op.responses.length > 0 && (
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Responses</h4>
            <ul className="mt-1 space-y-2">
              {op.responses.map((r) => (
                <li key={r.status}>
                  <p className="text-xs"><span className={`font-mono font-bold ${statusStyle(r.status)}`}>{r.status}</span> <span className="text-slate-600">{r.description ?? ""}</span></p>
                  <Contents items={r.contents} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </details>
  );
}

export default function OpenApiView({ view }: { view: Model }) {
  const groups = new Map<string, Operation[]>();
  for (const t of view.tags) groups.set(t.name, []);
  for (const op of view.operations) {
    const key = op.tags[0] ?? "Other";
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(op);
  }
  const described = new Map(view.tags.map((t) => [t.name, t.description]));
  return (
    <div className="space-y-6 text-sm text-slate-800">
      <header className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-2">
          <h1 className="text-2xl font-semibold text-slate-900">{view.title}</h1>
          {view.apiVersion && <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-600">v{view.apiVersion}</span>}
          <span className="rounded-full bg-indigo-50 px-2 py-0.5 font-mono text-xs text-indigo-700">OpenAPI {view.version}</span>
        </div>
        {view.description && <p className="whitespace-pre-line text-slate-600">{view.description}</p>}
        {view.servers.length > 0 && (
          <ul className="space-y-0.5 text-xs text-slate-600">
            {view.servers.map((s) => <li key={s.url}><span className="text-slate-500">Server </span><span className={code}>{s.url}</span>{s.description && <span> {s.description}</span>}</li>)}
          </ul>
        )}
      </header>

      <section aria-label="Endpoints" className="space-y-5">
        <h2 className="text-lg font-semibold text-slate-900">Endpoints <span className="text-sm font-normal text-slate-500">{view.operations.length}</span></h2>
        {[...groups.entries()].filter(([, ops]) => ops.length > 0).map(([tag, ops]) => (
          <div key={tag} className="space-y-2">
            <h3 className="text-sm font-semibold text-slate-800">{tag}</h3>
            {described.get(tag) && <p className="text-xs text-slate-500">{described.get(tag)}</p>}
            {ops.map((op) => <Endpoint key={`${op.method} ${op.path}`} op={op} />)}
          </div>
        ))}
        {view.operations.length === 0 && <p className="text-slate-500">This API defines no endpoints.</p>}
      </section>

      {view.schemas.length > 0 && (
        <section aria-label="Schemas" className="space-y-2">
          <h2 className="text-lg font-semibold text-slate-900">Schemas <span className="text-sm font-normal text-slate-500">{view.schemas.length}</span></h2>
          {view.schemas.map((s) => (
            <details key={s.name} className="rounded-lg border border-slate-200 bg-white">
              <summary className="cursor-pointer list-none px-3 py-2 hover:bg-slate-50 [&::-webkit-details-marker]:hidden"><span className="font-mono text-[0.8125rem] font-medium">{s.name}</span> <span className={code}>{s.schema.label}</span></summary>
              <div className="border-t border-slate-100 px-4 py-3">
                {s.schema.description && <p className="mb-2 text-xs text-slate-600">{s.schema.description}</p>}
                {s.schema.properties?.length ? <Props schema={s.schema} /> : <p className="text-xs text-slate-500">No properties.</p>}
              </div>
            </details>
          ))}
        </section>
      )}
      {view.truncated && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">This API is large, so only part of it is shown. Open the file on GitHub for the rest.</p>}
    </div>
  );
}
