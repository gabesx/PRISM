# 003 — Add press scale to Team Quality/Confluence drill counts

- **Status**: DONE
- **Commit**: ba0a847
- **Severity**: MEDIUM
- **Category**: Physicality
- **Estimated scope**: 1 file (`src/components/performance/TeamDashboard.tsx`), `DrillNumber` only

## Problem

Non-zero Def/Bug/Confluence counts are `<button>`s that open `ListModal`. They hover to a darker blue and have a focus ring. They do not scale on press, so the first frame of the modal (plan 001) is the only feedback.

```tsx
/* src/components/performance/TeamDashboard.tsx:127-138 — current */
function DrillNumber({ value, onClick }: { value: number; onClick: () => void }) {
  if (value <= 0) return <>{value}</>;
  return (
    <button
      type="button"
      onClick={onClick}
      className="tabular-nums font-medium text-blue-600 underline decoration-blue-300 decoration-dotted underline-offset-2 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
    >
      {value}
    </button>
  );
}
```

Zero values stay plain text (`<>{value}</>`). Do not wrap zeros in a button.

## Target

Same press recipe as login, not the smaller `scale-95` toolbar pills:

- `active:scale-[0.97]`
- `transition-[color,transform] duration-[160ms] ease-[var(--ease-out)]` (this control hovers **color**, not background)
- Keep `hover:text-blue-700` and the existing focus ring
- Do **not** add hover translate or underline animation
- `prefers-reduced-motion`: rely on `src/app/globals.css:94-113` (transform stripped, color kept)

```tsx
/* target className */
"tabular-nums font-medium text-blue-600 underline decoration-blue-300 decoration-dotted underline-offset-2 transition-[color,transform] duration-[160ms] ease-[var(--ease-out)] hover:text-blue-700 active:scale-[0.97] focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 rounded"
```

## Repo conventions to follow

- Token: `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)` in `src/app/globals.css`
- Exemplar: `src/app/login/page.tsx:93-97` (`active:scale-[0.97]`, `duration-[160ms]`, `ease-[var(--ease-out)]`)
- `DrillNumber` is only defined in `TeamDashboard.tsx`. Do not extract a new file.

## Steps

1. Replace the `className` on the `DrillNumber` `<button>` with the target string above. Leave the `value <= 0` early return unchanged.
2. Do not change call sites (`setDrill({…})`).

## Boundaries

- Do NOT restyle table row hover (`hover:bg-slate-50/60`).
- Do NOT restyle Apply / Export / Backfill (plan 002) or `ListModal` (plan 001).
- Do NOT add press to the Quality header `th` that toggles AC columns (`TeamDashboard.tsx` ~718-725) — that is a layout change, not a button press.
- Do NOT add dependencies.
- If `DrillNumber` has moved or the className no longer matches commit `ba0a847`, STOP and report.

## Verification

- **Mechanical**: `npx vitest run`. Grep `function DrillNumber` and confirm `active:scale-[0.97]` and `duration-[160ms]`.
- **Feel check**:
  - `/performance` people table: press a blue underlined count (not `0`). The glyph shrinks ~3% for 160ms, then the modal opens (modal motion is plan 001; this plan is done even if 001 is not executed yet).
  - Hover only: color to `blue-700`, **no** movement.
  - Zeros remain unclickable text.
  - Animations panel at 10%: `color` + `transform` only.
  - `prefers-reduced-motion: reduce`: no scale; hover color may remain.
- **Done when**: only `DrillNumber` gained press scale; zeros unchanged; no table-wide motion.
