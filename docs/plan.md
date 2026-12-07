# Performance Dashboard — Feature Roadmap

Phase-by-phase plan for dashboard features. Each phase was independently shippable.
Ordered so earlier phases build primitives the later ones reuse.

## Where we are (2026-08)

| Phase | Status | Notes |
| --- | --- | --- |
| **0 — Vitest + CI** | **Shipped** | `npm test`, GitHub Actions lint/tsc/test |
| **1 — Charts** | **Shipped** | Inline SVG charts + rollups on Team Performance |
| **2 — Trends** | **Shipped** | Dedicated `/performance/trends` (Jira / GitHub / Confluence); access = eng leadership roles |
| **3 — Leaderboard** | **Shipped** | `/leaderboard`; access = admin + manager (not admin-only as originally drafted) |
| **4 — Export** | **Shipped** | Team CSV + per-user issue export |

Also shipped outside this original roadmap: SCM Dashboard, GitHub roster mapping, Confluence
columns, People directory + personal page, drill-down modals, stale-PR panels, Workload,
Events, and the weekly leadership digest (Google Chat, see "What's next" B/C below and
`docs/superpowers/specs/2026-08-17-weekly-digest-design.md`).

Architecture map: `graphify-out/GRAPH_REPORT.md`.

## Ground rules (still apply)
- **No new runtime dependencies** for charts/CSV unless explicitly approved.
- **Reuse the cached filtered row set** where the shape fits.
- **Keep §2.3 field visibility consistent** for evaluative fields.
- **Respect visibility scope** on every new read path.
- Effort key: **S** ≈ half a day, **M** ≈ 1–2 days, **L** ≈ 3+ days.

---

## What's next

Items A–D below are shipped; kept here (not deleted) as the record of what changed and why.

### A — Unify personal surfaces · **Shipped**
Both personal pages default to `defaultStartDate` (semester), not last-7-days. Page B
(`/users/{id}/performance`) and People (`/performance/people/[id]`) now cross-link to each
other ("Full issue list" / "Rhythm & quality"), carrying the current `start_date`/`end_date`
across so the two never disagree about which window they're both looking at. Kept as two
surfaces on purpose — see "Dual personal surfaces" in the README — not merged into one.

### B — Finish or hide Workload / Events · **Shipped**
Both are real, tested pages, not stubs: Workload (`/performance/workload`, see
[`plan-workload.md`](./plan-workload.md) — a Jira squad × project capacity board with AND
locks) and Events (`/performance/events` — per-person GitHub activity with drill-down),
both roster-scoped per §2.4 like every other read path.

### C — Personal page depth · **Shipped**
People now has dedicated Confluence created/updated cards (no extra Confluence API cost —
the page list was already being fetched for the activity heatmap and discarded), squad-median
peer context (reuses `buildTeamRows`, scoped to the viewer's own visibility), and personal
CSV/share (the existing per-user CSV export route, plus a copy-link button). The
GitHub-mapping-optional Jira rhythm/quality view predates this list.

### D — Open decision · **Closed — intended**
**`done_status_reference_ids` / "Waiting for deployment" (ref `10049`):** counts as *done*
across all read modes, deliberately — Allofresh treats work awaiting a deploy as delivered.
Rationale is commented at `settings.ts` (canonical default), `config.ts`, and pinned by a
test in `issues.test.ts`. Lever is still a Settings add/remove of `10049` if the semantic
ever changes.

---

## Historical phase briefs (Phases 0–4)

<details>
<summary>Original Phase 0–4 text (for archaeology)</summary>

### Phase 0 — Foundations · S
Vitest + pure-logic tests + GitHub Actions. **Done.**

### Phase 1 — Charts on the dashboard · S–M
Inline SVG charts over `summary` / `rollups` / `health_counts`. **Done.**

### Phase 2 — Trends over time · M–L
`GET /api/performance/trends` + UI. Shipped as a dedicated page with split Jira/GitHub/Confluence
APIs; access widened to engineering leadership (not strictly admin-only).

### Phase 3 — Leaderboard / Quality · M
`/leaderboard` + bug budget. Access = admin + manager.

### Phase 4 — Export · S
CSV export on team + detail routes. **Done.**

</details>
