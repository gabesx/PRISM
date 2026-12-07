# Leave reason, search, and range bulk actions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add leave reasons (with a required Other note), person search, grouped From–Until rows, and bulk change/delete of those ranges.

**Architecture:** Keep one `person_leave_days` row per person per date. Cookie-free helpers in `leaveRanges.ts` parse reasons and group consecutive days. The settings API upserts/patches/deletes those days; the client never imports `leave.ts` (Prisma). Expected SP still uses dates only.

**Tech Stack:** Prisma, Next.js App Router, Vitest, React client editor.

**Spec:** `docs/superpowers/specs/2026-08-30-leave-reason-search-bulk-design.md`

## Global Constraints

- Reasons: `annual` | `sick` | `maternity` | `other` (labels: Annual leave, Sick leave, Maternity, Other).
- Other requires a trimmed note, max 80 characters; non-other stores empty note.
- Last save wins on overlapping dates.
- Group consecutive calendar days with the same person + reason + note.
- Formula ignores reason.
- Auth/visibility unchanged. 90-day cap unchanged.
- `leaveRanges.ts` must not import `next/headers` or `@/lib/db`.

---

### Task 1: Grouping and reason helpers

**Files:**
- Create: `src/lib/performance/leaveRanges.ts`
- Test: `src/lib/performance/leaveRanges.test.ts`

**Produces:** `LEAVE_REASONS`, `LeaveReason`, `MAX_LEAVE_NOTE`, `LEAVE_REASON_LABELS`, `parseLeaveReason`, `normalizeLeaveFields`, `groupLeaveRanges`, types `LeaveDayRow` and `LeaveRange`.

- [ ] Tests for grouping (merge consecutive, split on gap/reason/person) and Other-note rules
- [ ] Implement helpers
- [ ] `npx vitest run src/lib/performance/leaveRanges.test.ts`

### Task 2: Schema

**Files:**
- Modify: `prisma/schema.prisma` (`PersonLeaveDay`)
- Create: `prisma/migrations/20260830120000_person_leave_reason/migration.sql`

- [ ] Add `reason` default `annual`, `otherNote` mapped `other_note` default `""`
- [ ] `npx prisma generate`

### Task 3: API

**Files:**
- Modify: `src/app/api/settings/person-leave/route.ts`
- Modify: `src/app/api/settings/person-leave/route.test.ts`

**Produces:** GET includes `reason`/`otherNote`; POST upserts; PATCH updates ranges; DELETE accepts `{ ranges }`.

- [ ] Tests: POST upsert + Other validation; PATCH; range DELETE; manager 403
- [ ] Implement; keep `?id=` DELETE
- [ ] `npx vitest run src/app/api/settings/person-leave/route.test.ts`

### Task 4: Editor UI

**Files:**
- Modify: `src/components/PersonLeaveEditor.tsx`

- [ ] Combobox person search, reason + Other note, grouped table, list search, bulk change/delete
- [ ] Import only from `leaveRanges.ts`

### Task 5: Spec wording

**Files:**
- Modify: `docs/superpowers/specs/2026-08-30-leave-reason-search-bulk-design.md`

- [ ] Other note is required (not optional)
