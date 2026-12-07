# 001 — Give ListModal enter and exit motion

- **Status**: DONE
- **Commit**: ba0a847
- **Severity**: HIGH
- **Category**: Physicality / preventing a jarring change
- **Estimated scope**: 1 file (`src/components/performance/ListModal.tsx`), ~40 lines

## Problem

The Team Performance drill-down (Quality / Confluence counts) and Trends list drill-downs all render through `ListModal`. Overlay and panel mount and unmount with no transition. Backdrop click and Escape call `onClose` immediately, so the tree disappears in one frame.

```tsx
/* src/components/performance/ListModal.tsx:28-56 — current */
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-slate-900/40 p-4 backdrop-blur-sm sm:p-8"
      onClick={onClose}
    >
      <div
        className="mt-8 w-full max-w-2xl rounded-2xl bg-white shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
```

This is a dashboard, not marketing. The modal is occasional (cell click), so motion is allowed. Instant mount still feels like a teleport.

`ListModal` is also used from `src/components/performance/TeamDrillDownModal.tsx` and Trends. Fix it here once; do not fork copies.

## Target

Values from the audit catalog (do not invent others):

- Overlay enter/exit: **opacity only**, **200ms**, `cubic-bezier(0.23, 1, 0.32, 1)` which is already `--ease-out` in `src/app/globals.css`.
- Panel enter/exit: **opacity + transform**, never `scale(0)`. Start/end at `opacity: 0; transform: scale(0.97)`. Settled: `opacity: 1; transform: scale(1)`. Same **200ms** and `--ease-out`. Modal budget is 200–500ms; 200ms is the dashboard pick.
- `transform-origin: center` is correct (modals stay centered). Do not use `var(--transform-origin)`.
- Animate **opacity and transform only**. Leave `backdrop-blur-sm` **static** (do not transition `filter` or `backdrop-filter`).
- Entry without a mount flash: Tailwind `starting:` (`@starting-style`).
- Exit: the node must stay mounted for 200ms. Add an internal `exiting` flag, play the reverse classes, then call `onClose`.
- `prefers-reduced-motion`: do **not** add a local media query. `src/app/globals.css:94-113` already strips `transform` from `transition-property` and keeps `opacity`. That is the required “gentler, not zero” behavior.

```tsx
/* target — overlay */
className="... bg-slate-900/40 backdrop-blur-sm opacity-100 transition-opacity duration-200 ease-[var(--ease-out)] starting:opacity-0 data-[exiting=true]:opacity-0"

/* target — panel */
className="... opacity-100 scale-100 transition-[opacity,transform] duration-200 ease-[var(--ease-out)] starting:opacity-0 starting:scale-[0.97] data-[exiting=true]:opacity-0 data-[exiting=true]:scale-[0.97]"
```

Tailwind v4 `starting:` and `data-[exiting=true]:` are already how this repo would express this (login error banner already uses `starting:`). If you prefer a boolean class string instead of `data-exiting`, that is fine as long as the computed CSS matches the target.

## Repo conventions to follow

- Easing token: `src/app/globals.css` `:root { --ease-out: cubic-bezier(0.23, 1, 0.32, 1); }`
- `@starting-style` exemplar: `src/app/login/page.tsx:85-91` (`starting:opacity-0 starting:scale-[0.97]`, `duration-200 ease-[var(--ease-out)]`, never `scale(0)`).
- No new packages. No Framer Motion.

## Steps

1. In `src/components/performance/ListModal.tsx`, add `useState` for `exiting` (boolean, default `false`). Add a `requestClose` function: if `exiting` is already true, return; otherwise `setExiting(true)`.
2. `useEffect` that depends on `[exiting, onClose]`: when `exiting` is true, `setTimeout(onClose, 200)` and clear the timer on cleanup. **200** must match `duration-200`.
3. Wire backdrop `onClick`, the existing Escape listener, and the Close button to `requestClose`, not `onClose`.
4. Overlay: keep `fixed inset-0 z-50 … bg-slate-900/40 backdrop-blur-sm`. Add `opacity-100 transition-opacity duration-200 ease-[var(--ease-out)] starting:opacity-0` and the exiting opacity-0 class. Do not transition blur.
5. Panel: keep `mt-8 w-full max-w-2xl rounded-2xl bg-white shadow-xl`. Add `opacity-100 scale-100 transition-[opacity,transform] duration-200 ease-[var(--ease-out)] starting:opacity-0 starting:scale-[0.97]` and the exiting `opacity-0 scale-[0.97]` class.
6. Do not change `TeamDrillDownModal.tsx` or Trends callers unless a type change forces it (it should not).

## Boundaries

- Do NOT edit `TeamDashboard.tsx`, `AppHeader.tsx`, charts, or login.
- Do NOT add Framer Motion / GSAP / new dependencies.
- Do NOT animate `width`, `height`, `top`, `blur`, or `backdrop-filter`.
- Do NOT use `scale(0)` or `--ease-spring` (bounce does not belong on this modal).
- Do NOT add a page-level route transition.
- If `ListModal.tsx` no longer matches the excerpt (drift from commit `ba0a847`), STOP and report.

## Verification

- **Mechanical**: `npx vitest run` (expect pass; this file has no dedicated test). `npx tsc --noEmit` if the project uses it, or rely on `npm test` + existing lint.
- **Feel check**:
  - Open `http://localhost:3000/performance`, click a non-zero Quality Def/Bug (or Confluence) count. Overlay should fade in; panel should scale from 0.97, not grow from nothing.
  - Click backdrop: overlay and panel reverse the same path, then unmount. Spam-click backdrop: second clicks must not restart a keyframe from zero (CSS transition retargets).
  - Escape and the X control must use the same exit, not skip it.
  - DevTools Animations panel at 10%: confirm 200ms, ease-out (fast start), overlay opacity only, panel opacity+scale.
  - Rendering → `prefers-reduced-motion: reduce`: panel must not scale; overlay/panel opacity fade may remain.
- **Done when**: enter and exit are visible at 200ms on overlay + panel; blur never animates; reduced-motion drops scale; callers still just pass `onClose`.
