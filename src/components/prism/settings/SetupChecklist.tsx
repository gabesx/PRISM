import { Check, Circle } from "lucide-react";
import type { HealthSnapshot } from "@/lib/prism/installations";
import { SETTINGS_CARD_CLASS } from "../SettingsUi";
import { setupSteps } from "./setupSteps";

/** The steps from nothing to a working integration, and which are done. Once all are, only that is said and the list can be unfolded. */
export default function SetupChecklist({ health }: { health: HealthSnapshot }) {
  const steps = setupSteps(health);
  const done = steps.filter((s) => s.done).length;
  const list = (
    <ol className="mt-3 space-y-2 text-sm">
      {steps.map((s) => (
        <li key={s.id} className="flex items-start gap-2.5">
          {s.done ? <Check size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-emerald-700" /> : <Circle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-slate-500" />}
          <span>
            <span className="sr-only">{s.done ? "Done: " : "To do: "}</span>
            {s.done ? <span className="text-slate-600">{s.label}</span> : <><a href={s.href} className="font-medium text-indigo-700 underline">{s.label}</a><span className="block text-slate-600">{s.todo}</span></>}
          </span>
        </li>
      ))}
    </ol>
  );
  return (
    <section className={SETTINGS_CARD_CLASS} aria-labelledby="prism-setup">
      <h2 id="prism-setup" className="text-sm font-semibold text-slate-800">Setup checklist</h2>
      {done === steps.length ? (
        <details className="mt-1 text-sm text-slate-600">
          <summary className="cursor-pointer">Setup is complete: all {steps.length} steps are done.</summary>
          {list}
        </details>
      ) : (
        <>
          <p className="mt-1 text-sm text-slate-600">{done} of {steps.length} steps done.</p>
          {list}
        </>
      )}
    </section>
  );
}
