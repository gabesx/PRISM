import { erDiagram, parseCreateTables, type SqlTable } from "@/lib/prism/docs/sqlTables";
import MermaidDiagram from "./MermaidDiagram";

// CREATE TABLE statements as table cards, with a diagram of how they reference each other. The cards are dark in both themes, so they use only colours the
// dark theme does not re-point (globals.css): slate and the lighter ambers would change under them.

const KEY_STYLE = { PK: "bg-amber-400/20 text-amber-300", FK: "bg-sky-400/20 text-sky-200", UK: "bg-violet-400/20 text-violet-200" } as const;

/** A CREATE TABLE as a table card: type, column, key badges. */
function TableCard({ table }: { table: SqlTable }) {
  return (
    <table className="w-full min-w-[18rem] max-w-md border-collapse overflow-hidden rounded-lg border border-blue-700/70 bg-zinc-950 text-[0.8125rem] text-zinc-100">
      <caption className="border-b border-blue-700/70 bg-zinc-950 px-3 py-2 text-center text-sm font-semibold uppercase tracking-wide text-white">{table.name}</caption>
      <tbody>
        {table.columns.map((c, i) => (
          <tr key={c.name} className={i % 2 ? "bg-zinc-900" : "bg-zinc-800"}>
            <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs text-sky-200">{c.type}</td>
            <td className="px-3 py-1.5 font-mono text-xs font-medium">{c.name}</td>
            <td className="w-24 whitespace-nowrap px-3 py-1.5 text-right">
              {c.keys.map((k) => <span key={k} className={`ml-1 rounded px-1.5 py-0.5 font-mono text-[0.625rem] font-semibold ${KEY_STYLE[k]}`}>{k}</span>)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The cards for a block of SQL, with the original one click away, or null when it creates no table (the caller shows the code). */
export function sqlTables(sql: string) {
  const tables = parseCreateTables(sql);
  if (tables.length === 0) return null;
  const er = erDiagram(tables);
  return (
    <figure className="my-4 space-y-3">
      <div className="flex flex-wrap gap-4">{tables.map((t, i) => <TableCard key={`${t.name}-${i}`} table={t} />)}</div>
      {er && <MermaidDiagram source={er} />}
      <details className="text-xs text-slate-500"><summary className="cursor-pointer">Show SQL</summary><pre className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[0.85em] text-slate-800">{sql}</pre></details>
    </figure>
  );
}
