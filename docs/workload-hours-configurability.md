# Workload Analysis hour rules: future configurability (not implemented)

Status: **documentation only.** The rules below stay hard-coded constants in `src/lib/performance/workloadAnalysis.ts` (owner decision, 2026-11-19: "accept temporarily").
Nothing in the capacity and effort panel changed them; it reuses them (see `docs/workload-capacity-effort.md`).

| Constant | Value | Used by | If it became a setting |
|---|---|---|---|
| `WORK_HOURS_PER_DAY` | 8 | Work Hours Total, Meetings, capacity (8 − meetings), man hours rows | Per-organisation template setting; would change every form's totals and every exported sheet |
| `MEETING_HOURS_PER_DAY` | 3 | Available for project works (Expected), Meetings, the new capacity (5 h/day) | Same; the capacity panel would follow automatically (it calls `projectCapacityHours`) |
| `EXPECTED_LEAVE_DAYS_PER_YEAR` | 16 | Expected working days, Expected leave, planned capacity | Same; affects the plan columns only (the new capacity uses real, recorded leave) |
| `WORK_HOURS_PER_MONTH` | 176 | Template default, the sheet's printed divisor | Already overridable per template (`workHoursPerMonth`); the constant is only the default |

Considerations before making them configurable:

1. **Versioning.** Changing a rule rewrites past forms and exports. A setting would need effective-dated values (like the story-point eras, `storyPointEras`) or a per-year snapshot, so a 2025 form keeps its 2025 rules.
2. **Per person or role.** The rules today are the same for everyone; a per-role or per-squad override would need the Team Roster as its source and a clear precedence order.
3. **One definition of capacity.** The form's "Available for project works" Expected and the new capacity must keep sharing the constants, so the checklist and the panel never disagree. `projectCapacityHours` is the single place.
4. **Validation and audit.** Bounds (e.g. meetings < work hours per day), audit-logged changes, and a visible note on the checklist when a non-default rule is in force.
5. **Tests.** The existing pinned checklist test would need to run against both the defaults and an overridden configuration.
