# 002 — Add press scale to Team Performance primary actions

- **Status**: DONE
- **Commit**: ba0a847
- **Severity**: MEDIUM
- **Category**: Physicality
- **Estimated scope**: 1 file (`src/components/performance/TeamDashboard.tsx`), 3 buttons

## Problem

On `/performance`, the actions that commit work have hover/disabled color but no press. Login already scales to `0.97` in 160ms. These three do not:

```tsx
/* src/components/performance/TeamDashboard.tsx:376-383 — Export CSV (current) */
              <button
                type="button"
                onClick={() => void exportCsv()}
                disabled={loading || exporting}
                className="inline-flex items-center gap-1 rounded-full border border-slate-300 px-3 py-1 text-sm text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
```

```tsx
/* src/components/performance/TeamDashboard.tsx:517-523 — Backfill (current) */
                <button
                  onClick={runBackfill}
                  disabled={backfilling}
                  className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-4 py-1.5 text-sm font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-50"
                >
```

```tsx
/* src/components/performance/TeamDashboard.tsx:600-608 — Apply filters (current) */
            <button
              onClick={applyFilters}
              disabled={loading}
              className={`rounded-lg px-5 py-2 text-sm font-semibold text-white transition-colors disabled:opacity-60 ${
                filtersDirty ? "bg-indigo-600 hover:bg-indigo-700" : "bg-slate-400"
              }`}
            >
              Apply filters
            </button>
```

Frequency is occasional (not table-row hover). Press feedback is in budget.

## Target

Exact press recipe (audit catalog + login):

- `:active { transform: scale(0.97) }` — use Tailwind `active:scale-[0.97]`
- `transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1)` plus whatever color was already transitioning
- Tailwind: `transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)]` (Export/Backfill also need `border-color` if hover changes border; they currently only hover `background`. Keep `hover:bg-*` as today.)
- While `disabled`: `disabled:active:scale-100` so a blocked Apply/Export/Backfill does not shrink
- Keep existing hover colors and disabled opacity
- `prefers-reduced-motion`: do not add a local query; `src/app/globals.css:94-113` already drops `transform` from `transition-property` and keeps color

Do **not** use `active:scale-95` (dashboard toolbar uses that on tiny pills; these are larger controls — stay at **0.97** like login).

## Repo conventions to follow

- Token: `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` in `src/app/globals.css`
- Exemplar: `src/app/login/page.tsx:93-97`

```
transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)] hover:bg-emerald-700 active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-60 disabled:active:scale-100
```

Copy that motion fragment; do not copy emerald colors onto Team buttons.

## Steps

1. Export CSV button (`TeamDashboard.tsx` ~376): append `transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)] active:scale-[0.97] disabled:active:scale-100`. Keep `hover:bg-slate-50 disabled:opacity-50`.
2. Backfill button (~517): same motion fragment. Keep amber hover/disabled classes.
3. Apply filters (~600): replace `transition-colors` with `transition-[background-color,transform] duration-[160ms] ease-[var(--ease-out)]` and add `active:scale-[0.97] disabled:active:scale-100` on the same `className` template string (both the dirty indigo and idle slate variants).

## Boundaries

- Do NOT change Refresh (`TeamDashboard.tsx:370-375`), semester/month/30-days pills, health chips, people/squads/tribes switch, or AttentionStrip person pills.
- Do NOT change `ListModal.tsx` (plan 001) or `DrillNumber` (plan 003).
- Do NOT add hover `translateY` / lift (that is tens-per-day decoration on this page).
- Do NOT add dependencies.
- If the three `className` strings no longer match commit `ba0a847`, STOP and report.

## Verification

- **Mechanical**: `npx vitest run` (no new tests required). Confirm the three class strings contain `active:scale-[0.97]`, `duration-[160ms]`, `ease-[var(--ease-out)]`, `disabled:active:scale-100`.
- **Feel check**:
  - `/performance`: press Apply filters — it shrinks slightly and springs back on release in ~160ms. Fast start (ease-out), not a delayed `ease-in`.
  - Press Export CSV the same way.
  - If `ALLOW_WEB_MIGRATE=true` and you are admin, press Backfill the same way. Do not need to wait for the backfill to finish to judge press.
  - While Apply is `disabled` (`loading`), mousedown must **not** scale.
  - Animations panel at 10%: transform only (plus background-color). No width/layout.
  - `prefers-reduced-motion: reduce`: no scale; hover color may remain.
- **Done when**: those three buttons match login’s 160ms / 0.97 press; no other controls on the page were restyled.
