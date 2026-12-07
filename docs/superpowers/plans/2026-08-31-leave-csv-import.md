# Leave CSV Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let On leave (`/settings/squad?tab=leave`) upsert leave from a CSV (`Person,From,Until,Reason,Notes`) and keep a short note on every reason, shown in the list.

**Architecture:** Cookie-free parsers in `leaveCsv.ts` turn text + Jira names into upsert rows or per-row errors. `POST /api/settings/person-leave/import` applies valid rows with the same day upserts, visibility, and 90-day cap as existing POST. `normalizeLeaveFields` keeps notes for annual/sick/maternity. The editor always shows Notes and an Upload CSV control.

**Tech Stack:** Next.js App Router route handler, Vitest, existing Prisma `personLeaveDay` upsert, React `PersonLeaveEditor`. No new CSV npm package.

**Spec:** `docs/superpowers/specs/2026-08-31-leave-csv-import-design.md`

## Global Constraints

- Upsert only: leave not named in the file is not deleted.
- Skip invalid rows; apply valid ones. Do not roll back successful upserts.
- Dates: `YYYY-MM-DD` only (`isValidDateStr`). Inclusive range, `MAX_LEAVE_RANGE_DAYS` (90).
- Person: unique case-insensitive substring match on Jira `name`. 0 or 2+ matches → that row errors.
- Reason map (trim, case-insensitive): `annual` / `annual leave` / `on leave` → `annual`; `sick` / `sick leave` → `sick`; `maternity` → `maternity`; `other` / `others` → `other`. Else row error.
- Notes: trim, max `MAX_LEAVE_NOTE` (80), stored for every reason. `other` still requires a non-empty note.
- Last valid row in the file wins on overlapping person+dates.
- Auth: `canManagePersonLeave`. Managers: `jiraUserInLeaveScope`. Supervisors cannot open On leave.
- One `bumpCacheVersion` after at least one saved day. One audit `performance.person_leave_updated` with `op: "csv_import"`. No bump if every data row errors.
- `leaveCsv.ts` and `leaveRanges.ts` must not import `next/headers` or `@/lib/db`.
- Max CSV 1 MB UTF-8. Cap returned `errors` at 50; `errorCount` is the full total.
- Header row required (order-insensitive): Person, From, Until, Reason, Notes. Comma or tab. Extra columns ignored. UTF-8 BOM stripped.
- Do not loop per-row POSTs from the browser.
- Do not add English long dates or Excel serials.
- Commit only if the user explicitly asked for git commits; otherwise skip every Commit step.

---

### Task 1: Keep notes on every leave reason

**Files:**
- Modify: `src/lib/performance/leaveRanges.ts` (`normalizeLeaveFields`)
- Modify: `src/lib/performance/leaveRanges.test.ts`
- Modify: `src/app/api/settings/person-leave/route.test.ts` (POST/PATCH persist note on sick)

**Interfaces:**
- Consumes: existing `normalizeLeaveFields(reason, otherNote)`
- Produces: same signature; non-`other` reasons return the trimmed note instead of `""`

- [ ] **Step 1: Write the failing tests**

In `leaveRanges.test.ts`, change the “clears the note for non-other reasons” example and add:

```typescript
  it("keeps a trimmed note for sick leave", () => {
    expect(normalizeLeaveFields("sick", "  flu  ")).toEqual({ otherNote: "flu" });
  });

  it("allows an empty note for annual leave", () => {
    expect(normalizeLeaveFields("annual", "   ")).toEqual({ otherNote: "" });
  });
```

Replace the old test that expected `{ otherNote: "" }` for `normalizeLeaveFields("sick", "ignored")`.

In `route.test.ts`, add under POST:

```typescript
  it("persists a note on sick leave", async () => {
    db.on("jiraUser.findUnique", { id: 7 });
    db.on("personLeaveDay.upsert", {});
    db.on("auditLog.create", {});
    const res = await post({
      jiraUserId: 7,
      onDate: "2026-09-01",
      reason: "sick",
      otherNote: "flu",
    });
    expect(res.status).toBe(200);
    const write = db.calls.find((c) => c.key === "personLeaveDay.upsert")?.args[0] as {
      create: { reason: string; otherNote: string };
    };
    expect(write.create).toMatchObject({ reason: "sick", otherNote: "flu" });
  });
```

Under PATCH, add a case that `otherNote: "flu"` with `reason: "sick"` is written to `updateMany.data`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/leaveRanges.test.ts src/app/api/settings/person-leave/route.test.ts`

Expected: FAIL — sick note still cleared to `""`.

- [ ] **Step 3: Minimal implementation**

In `normalizeLeaveFields`, after the length check and the `other` required-note branch, `return { otherNote: note };` for all other reasons (do not force `""`).

No API route change if POST/PATCH already pass `resolved.otherNote` into Prisma.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/leaveRanges.test.ts src/app/api/settings/person-leave/route.test.ts`

Expected: PASS

- [ ] **Step 5: Commit** (only if the user asked)

```bash
git add src/lib/performance/leaveRanges.ts src/lib/performance/leaveRanges.test.ts src/app/api/settings/person-leave/route.test.ts
git commit -m "$(cat <<'EOF'
Keep leave notes for every reason, not only Other.

EOF
)"
```

---

### Task 2: CSV parse, reason map, and person match

**Files:**
- Create: `src/lib/performance/leaveCsv.ts`
- Create: `src/lib/performance/leaveCsv.test.ts`

**Interfaces:**
- Consumes: `isValidDateStr`, `enumerateInclusiveYmd`, `MAX_LEAVE_RANGE_DAYS` from `dates.ts`; `LeaveReason`, `MAX_LEAVE_NOTE`, `normalizeLeaveFields` from `leaveRanges.ts`
- Produces:

```typescript
export const LEAVE_CSV_MAX_BYTES = 1_000_000;
export const LEAVE_CSV_ERROR_CAP = 50;

export type LeaveCsvPerson = { id: number; name: string };

export type LeaveCsvRowError = { row: number; message: string };

export type LeaveCsvValidRow = {
  row: number;
  jiraUserId: number;
  startDate: string;
  endDate: string;
  reason: LeaveReason;
  otherNote: string;
};

export type LeaveCsvParseOk = {
  kind: "ok";
  rows: LeaveCsvValidRow[];
  errors: LeaveCsvRowError[];
};

export type LeaveCsvParseHeader = { kind: "header"; message: string };

export function mapCsvLeaveReason(raw: string): LeaveReason | null;

export function matchLeaveCsvPerson(
  query: string,
  people: LeaveCsvPerson[]
): { kind: "ok"; id: number } | { kind: "none" } | { kind: "ambiguous"; names: string[] };

export function parseLeaveCsv(text: string, people: LeaveCsvPerson[]): LeaveCsvParseOk | LeaveCsvParseHeader;
```

`row` is 1-based file line (header is 1). `parseLeaveCsv` must not apply DB or auth.

- [ ] **Step 1: Write the failing tests** in `leaveCsv.test.ts`

Cover at least:

1. `mapCsvLeaveReason`: `On leave`, `ON LEAVE`, `Annual leave`, `annual`, `Sick leave`, `others` → expected codes; `January` / empty → `null`.
2. `matchLeaveCsvPerson`: `TITIS` uniquely matches `TITIS SITI SUHARTINAH`; `ti` matching two people → `ambiguous` with both names; empty → `none`; exact unique include.
3. `parseLeaveCsv` comma header `Person,From,Until,Reason,Notes` + example row ISO dates `On leave` / `cuti` → one valid row `annual` + note `cuti`.
4. Tab-separated header works.
5. Column order `Notes,Reason,Until,From,Person` still maps.
6. Extra column ignored.
7. `From` `January 6, 2026` → row error (ISO only).
8. Until before From → row error.
9. Range of 91 days → row error (use `MAX_LEAVE_RANGE_DAYS`).
10. Unknown reason → row error; other rows in the same file still valid.
11. `other` without notes → row error.
12. Empty Person → row error.
13. UTF-8 BOM on header still parses.
14. Quoted field with a comma in Notes.
15. Missing header columns → `{ kind: "header", message }` matching `/Person|From|Until|Reason|Notes/i`.
16. Empty data lines skipped (no error).
17. Two valid rows for the same person/dates both appear in `rows` (apply order is the route’s job).

People fixture:

```typescript
const people = [
  { id: 1, name: "TITIS SITI SUHARTINAH" },
  { id: 2, name: "Tika Putri" },
];
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/lib/performance/leaveCsv.test.ts`

Expected: FAIL — module missing.

- [ ] **Step 3: Minimal implementation** in `leaveCsv.ts`

Strip a leading `\uFEFF`. Detect delimiter: if the first non-empty line includes `\t` and fewer commas than tabs in the header, use tab; else comma.

Split records with a small quoted-field parser (RFC 4180-style `"` escape as `""`). Do not add a CSV dependency.

Header: normalize names `trim().toLowerCase()`. Require keys `person`, `from`, `until`, `reason`, `notes`. Missing any → `{ kind: "header", message: "CSV header must include Person, From, Until, Reason, Notes." }`.

`mapCsvLeaveReason`: `raw.trim().toLowerCase()` then switch/map the spec aliases.

`matchLeaveCsvPerson`: `q = query.trim().toLowerCase()`; if `!q` return `none`; `people.filter(p => p.name.toLowerCase().includes(q))`; 1 → `ok`, 0 → `none`, else `ambiguous` with names (cap listed names at 5).

For each data row: skip if every cell empty. Else resolve person, ISO dates, `end >= start`, `enumerateInclusiveYmd` length ≤ 90, reason, `normalizeLeaveFields`. Push `{ row, message }` or a `LeaveCsvValidRow`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/lib/performance/leaveCsv.test.ts`

Expected: PASS

- [ ] **Step 5: Commit** (only if the user asked)

```bash
git add src/lib/performance/leaveCsv.ts src/lib/performance/leaveCsv.test.ts
git commit -m "$(cat <<'EOF'
Parse leave CSVs into upsert rows with per-row errors.

EOF
)"
```

---

### Task 3: Import API route

**Files:**
- Create: `src/app/api/settings/person-leave/import/route.ts`
- Create: `src/app/api/settings/person-leave/import/route.test.ts`

**Interfaces:**
- Consumes: `parseLeaveCsv`, `LEAVE_CSV_MAX_BYTES`, `LEAVE_CSV_ERROR_CAP` from `leaveCsv.ts`; same auth/scope/upsert semantics as `src/app/api/settings/person-leave/route.ts` (`requireLeaveActor`, `leaveScopeFor`, `jiraUserInLeaveScope`, `utcDate`, `leaveDays`, `bumpCacheVersion`)
- Produces: `POST` JSON

```typescript
{
  success: true;
  savedRanges: number;
  savedDays: number;
  errorCount: number;
  errors: { row: number; message: string }[];
  cache?: { version: number };
}
```

`savedRanges` = number of valid parsed rows that were applied. `savedDays` = total calendar days upserted. `errors` = first `LEAVE_CSV_ERROR_CAP` parse errors (and scope errors). `errorCount` = all such errors.

- [ ] **Step 1: Write the failing tests** in `import/route.test.ts`

Mirror `person-leave/route.test.ts` mocks (`createPrismaMock`, `getCurrentUser`, `loadActorContext`, `bumpCacheVersion`).

Helper:

```typescript
function postJson(body: unknown) {
  return POST(
    new NextRequest("http://localhost/api/settings/person-leave/import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
}
```

Cases:

1. Supervisor → 403, no upsert.
2. Manager, CSV person in scope, `jiraUser.findMany` returns `{ id: 7, name: "Alice" }`, csv `Alice,2026-01-06,2026-01-06,On leave,cuti` → 200, `personLeaveDay.upsert` with `reason: "annual"`, `otherNote: "cuti"`, audit `op: "csv_import"`, `bumpCacheVersion` called.
3. Manager, person only outside visibility (findMany returns scoped empty or Alice not in list) → valid parse but treat as person not found **or** if findMany is scoped, zero match → row error, **no** upsert, **no** cache bump.
4. One good row + one `January 6, 2026` row → upsert once, `errorCount: 1`, `savedRanges: 1`.
5. Missing header → 422, no upsert.
6. `{ csv: "" }` / missing csv → 400.
7. JSON body whose UTF-8 byte length is `LEAVE_CSV_MAX_BYTES + 1` → 413.
8. All rows invalid → 200 `{ success: true, savedRanges: 0, savedDays: 0, errorCount: n }`, `bumpCacheVersion` not called.
9. `jiraUser.findMany` where for manager includes `id: { in: scope }`.

Register `jiraUser.findMany`, `personLeaveDay.upsert`, `auditLog.create` as needed.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npx vitest run src/app/api/settings/person-leave/import/route.test.ts`

Expected: FAIL — route missing.

- [ ] **Step 3: Implement `import/route.ts`**

Read body:

- If `content-type` includes `multipart/form-data`, `const form = await req.formData();` then `file` field as `File` / `Blob`, `await file.text()`.
- Else parse JSON `{ csv?: unknown }`. If `csv` is not a string → 400 `"CSV text is required."`.

If `Buffer.byteLength(text, "utf8") > LEAVE_CSV_MAX_BYTES` → 413 `"CSV is at most 1 MB."`.

Reuse actor/scope helpers. **Do not duplicate** `utcDate` / `leaveScopeFor` / `requireLeaveActor` / `leaveDays` by copy-paste if you can import from a tiny shared module. Preferred: add `src/lib/performance/leaveWrite.ts` **only if** both routes would otherwise duplicate >30 lines. Otherwise copy the four small helpers into the import route (YAGNI extract). Matching `person-leave/route.ts` behavior matters more than a shared file.

Load people:

```typescript
await prisma.jiraUser.findMany({
  where: {
    deletedAt: null,
    isActive: true,
    ...(scope === null ? {} : { id: { in: scope } }),
  },
  select: { id: true, name: true },
});
```

`parseLeaveCsv`. If `kind === "header"` → 422 `{ success: false, message }`.

For each valid row, `jiraUserInLeaveScope` (defense in depth). Out of scope → push error `"Forbidden for this person."`, skip upsert.

Upsert each YMD like existing POST (`reason`, `otherNote`).

If `savedDays > 0`: `bumpCacheVersion`, `auditLog.create` with details `{ op: "csv_import", savedRanges, savedDays, errorCount, cacheVersion }` (no CSV body).

Return 200 with sliced `errors`.

Stale Prisma / P2021: same messages as person-leave route.

- [ ] **Step 4: Run tests to verify they pass**

Run: `npx vitest run src/app/api/settings/person-leave/import/route.test.ts src/app/api/settings/person-leave/route.test.ts src/lib/performance/leaveCsv.test.ts`

Expected: PASS

- [ ] **Step 5: Commit** (only if the user asked)

```bash
git add src/app/api/settings/person-leave/import/route.ts src/app/api/settings/person-leave/import/route.test.ts
git commit -m "$(cat <<'EOF'
Add person-leave CSV import API with upsert and per-row errors.

EOF
)"
```

---

### Task 4: On leave UI — notes column and CSV upload

**Files:**
- Modify: `src/components/PersonLeaveEditor.tsx`

**Interfaces:**
- Consumes: `POST /api/settings/person-leave/import` (JSON `{ csv }` or `FormData` with `file`); existing GET/POST/PATCH
- Produces: Notes always visible on record + bulk; table Notes column; Upload CSV + optional template download

There are no existing `PersonLeaveEditor` component tests. Do not add a new component test file. Prove parser/API with Vitest; then drive the page locally.

- [ ] **Step 1: Record leave + bulk notes**

Always show a **Notes** input (`maxLength={MAX_LEAVE_NOTE}`). Placeholder: `Optional, except for Other`.

`handleAdd` / `handleBulkReason` send `otherNote` for every reason (trimmed), not only when `reason === "other"`.

Disable Save / Apply when `reason === "other" && !otherNote.trim()` (unchanged).

Remove `reasonLabel` stuffing `Other — note`. Reason cell: `LEAVE_REASON_LABELS[r.reason]` only.

- [ ] **Step 2: Table Notes column**

After Reason, add `<th>Notes</th>`. Cell: `r.otherNote` or `—` if empty.

- [ ] **Step 3: Upload CSV**

On the Record leave card, add:

- Hidden `<input type="file" accept=".csv,text/csv" />` + button **Upload CSV**
- Hint: `Headers: Person, From, Until, Reason, Notes. Dates YYYY-MM-DD. Rows in the file add or overwrite those days; other leave is kept.`
- **Download template** (`<a download="leave-template.csv" href={...}>`) whose blob/text is exactly:

```
Person,From,Until,Reason,Notes
```

On file chosen: `const text = await file.text();` then `fetch("/api/settings/person-leave/import", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ csv: text }) })`. (JSON is enough; multipart is optional extra.)

Busy + disable while importing. On success: `setStatus` with `Saved ${savedRanges} range(s) (${savedDays} days).` and if `errorCount` then ` ${errorCount} row(s) skipped.` If `errors.length`, append a `<ul>` of `Row ${row}: ${message}` under the status (not only a one-line toast). `await load()`. Reset the file input value so the same file can be re-selected.

On 413/422/403: show `data.message`.

- [ ] **Step 4: Typecheck**

Run: `npx tsc --noEmit`

Expected: no errors.

- [ ] **Step 5: Manual check on localhost**

App is already `npm run dev` at port 3000. Open `/settings/squad?tab=leave` as an admin.

1. Save sick leave with a note; list shows Reason Sick leave and Notes.
2. Upload:

```
Person,From,Until,Reason,Notes
TITIS,2026-01-06,2026-01-06,On leave,cuti
```

(use a real unique substring from the roster). Confirm annual + note, list refresh.
3. Upload a file with one bad date row and one good row; good saves, error listed.
4. Confirm leave for people not in the file remains.

Do not run `verify-performance` against a shared DB in a way that writes production leave. This tab mutates leave; local/dev only.

- [ ] **Step 6: Commit** (only if the user asked)

```bash
git add src/components/PersonLeaveEditor.tsx
git commit -m "$(cat <<'EOF'
Add leave CSV upload and show notes for every reason.

EOF
)"
```

---

## Self-review (spec coverage)

| Spec item | Task |
| --- | --- |
| Upsert only | Task 3 (no deletes) |
| Skip bad rows | Tasks 2–3 |
| ISO dates only | Task 2 |
| Unique substring person | Task 2–3 |
| Reason aliases + On leave → annual | Task 2 |
| Notes every reason + list column | Tasks 1, 4 |
| 90-day cap | Task 2 |
| 1 MB / error cap 50 | Tasks 2–3 |
| Comma or tab, BOM, quotes | Task 2 |
| Header 422 | Task 3 |
| Cache bump + audit csv_import | Task 3 |
| Manager visibility | Task 3 |
| UI upload + template | Task 4 |
| No per-row browser POST loop | Task 4 uses one import URL |
| English dates out of scope | Task 2 rejects them |
