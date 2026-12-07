# Jira issue classification and metric eligibility

One classification for the whole Performance Dashboard. It answers three separate questions, and keeps them separate so that no module can mistake a label for proof.

| Layer | Question | Authority | Where |
|---|---|---|---|
| **Identity** | What kind of Jira issue is this? | Organisation settings | Settings → General (Atlassian tab) |
| **Role** | What purpose does it serve in one analysis? | Derived from identity (and project policy for requirements) | `classification/resolve.ts` `rolesOf` |
| **Eligibility** | May it count in this metric's numerator or denominator? | Explicit decision with a reason | `classification/resolve.ts` `decide` |

A classification never proves a metric by itself. Evidence is checked separately: a test execution type does not prove a test passed, a defect type does not prove production impact, and a requirement type does not prove coverage.

**Status of this work: foundation only.** The resolver is not wired into any live metric. Every published number is unchanged (pinned by `classification/compat.test.ts`, and guarded by `classification/consumers.test.ts`). Switching a metric to the new eligibility is a separate, approved activation (see section 10).

## 1. Identity (organisation settings are authoritative)

| Identity | Source setting (authoritative) | Notes |
|---|---|---|
| Defect | `performance.defect_issue_type_names` + `performance.bug_issue_type_names` | Existing settings, unchanged |
| Test (case / execution) | `performance.digest.project.test_issue_types`, refined by the Phase 6 role | The organisation list says "this is a test type"; Quality Sources assigns case versus execution |
| Container | `performance.digest.project.container_issue_types` | Epic, Test Plan, Test Set, Release Tracker, Idea in production |
| Work item | `performance.jira_classification.work_item_types` (new, default Story, Task, Sub-task, Subtask) | Had no setting before |
| Other | `performance.jira_classification.other_types` (new, default empty) | Deliberately not analysed |
| Unknown | nothing lists the type | Never guessed from a name; ineligible everywhere |

Rules: a type may have **one** identity. A type that appears in two lists is **Unknown and ineligible** until fixed, shown as a conflict, and a settings save that would introduce such an overlap is rejected (422) with the reason. An overlap that already exists never blocks an unrelated save. An organisation test type with no Phase 6 role stays `test_type`: **evidence eligibility unresolved**, with a warning (this is the Sub Test Execution case: production samples include development subtasks under it).

## 2. Roles

An issue can hold several roles; they are not exclusive.

| Identity | Roles |
|---|---|
| Work item | Delivery work (child work for Sub-task); **plus Requirement** where eligible in its project |
| Defect | Defect evidence |
| Test case / execution | Test design evidence / Test execution evidence |
| Container | Initiative (Epic), Test planning (Test Plan), Test grouping (Test Set), Release tracking (Release Tracker), Discovery (Idea), otherwise Planning container |

Container sub-roles use the standard Jira names as built-in defaults (source `default`) and an administrator's Release Tracker role from Quality Sources.

## 3. Requirement eligibility and project-specific Task

- **Story**: a requirement candidate by the organisation default (`performance.jira_classification.requirement_default_types`, default Story).
- **Task**: delivery work. **Not** a requirement unless a Jira project opts in explicitly. Default **OFF**.
- Defect, test and container types can **never** be requirements (rejected on save, ignored if found).

Precedence: (1) the project's policy, (2) the organisation default, (3) excluded or Unknown. Effective requirement types for a project = (organisation default + project `include`) − project `exclude`, work items only; **exclude wins**.

Project identity: a policy stores the stable Jira project id **and** the project key. It matches by id when both sides have one (so a key rename does not break it, and a reused key with a different id is a different project), otherwise by exact project key, and says which it used. **In production today `jira_projects.jira_project_id` is empty for all 36 projects**, so policies will match by key until the synchronisation captures ids; Settings shows "Key only" and warns. This is not changed here.

Storage: one internal setting row (`performance.jira_classification.project_policies`) that is deliberately **not** registered in `SETTING_DEFAULTS`, so the generic settings endpoint cannot write it. Only `POST /api/settings/jira-classification` (administrators) writes it: server-side validation, a transaction-scoped advisory lock (no lost updates), and an audit row with before and after in the same transaction. A no-op save writes and audits nothing.

Example. Project A: Story requirement, Task delivery work, Task requirement OFF. Project B: same, Task requirement ON (policy `include: ["Task"]`). The same Task issue is a requirement candidate in B and not in A.

## 4. Metric eligibility registry

`decide(metric, issue, config, context)` returns `{ eligible, classification, analyticalRole, metric, source, reason, policyVersion, warnings }`. Proposed semantics (nothing live reads them):

| Metric | Eligible |
|---|---|
| Requirement coverage denominator | Work item that is a requirement type in its project |
| Requirement coverage numerator | The above **and** qualifying test evidence supplied by the caller |
| Sprint delivery scope, release scope, release quality, workload, capacity demand | Work items and defects |
| Defect metrics | Defect identity |
| Test design evidence | Test case |
| Test execution evidence | Test execution (never an unassigned test type, never a container) |
| Automation coverage | Never: no evidence source exists |

## 5. Counting units (documented, not changed)

| Metric | Counts |
|---|---|
| Requirement coverage | Unique requirement issues (not parents, not children, no double counting of a test per requirement) |
| Test coverage evidence | Evidence associations, de-duplicated per (test, requirement) |
| Sprint / release scope | Unique issues in scope |
| Workload, capacity | Unique active issues, each once, by assignee |
| Defect metrics | Unique defects |

Parent and children: a parent container carries no work of its own; its children are the work items. A parent that is itself a work item (Story with Sub-tasks) is counted as the requirement, and its Sub-tasks as child work.

## 6. Jira links

A link contributes coverage evidence only when **all** hold (`linkEvidence`): the link type is verified (an administrator mapped it as "tests"); exactly one end is a test (organisation identity plus Phase 6 role); the other end is requirement-eligible **in its own project**; the pair is not already counted. Direction does not matter. Production's `Test` link ("tests / is tested by") is a strong candidate, but Task→Story (71) and Task→Task (33) occurrences fail the "one end is a test" rule and do not count. `Defect` ("created") and `Problem/Incident` ("causes") have ambiguous semantics and stay excluded from defect discovery and production escapes.

## 7. Conflicts and authorization

- Identity conflicts and Phase 6 mappings that contradict the organisation settings are **not applied**, are listed explicitly, and conflicting writes are rejected. Stored data and historical evidence are never rewritten.
- Settings (classification overview, project policies, preview): administrators only (`manage_settings`), organisation-wide by design, like the settings they explain. All writes are validated server-side and audited.
- Quality Sources shows a read-only classification view to **unrestricted** viewers only; a restricted viewer gets none of the organisation lists, project names, policies or conflicts (a restricted viewer cannot infer hidden projects).
- Responses are `private, no-store`. No role gains a permission.

## 8. Performance

The resolver is pure: build the configuration **once** (`loadClassificationConfig`, which reads the shared 15-second settings snapshot) and resolve any number of issues against the resulting object. It never reads settings or the database per issue. Overview and preview use one grouped query each.

## 9. Historical compatibility

`classification/compat.test.ts` pins current outputs for Sprint Analytics, Release readiness, requirement coverage, Workload distribution and Capacity. The Phase 5 delivery and Phase 3 sprint/release scope apply no issue-type rule at all. The read-only comparison below shows what each metric would count today versus under the proposal; applying it would change scope, so it needs its own approval.

Production comparison (read-only, 32,848 issues, 36 projects):

| Metric | Current | Proposed | Difference | Largest changes |
|---|---|---|---|---|
| Requirement coverage denominator | 0 (no requirement type mapped) | 2,533 (Story) | +2,533 | Story 0 → 2,533. If Story were mapped today: no change. Illustrative: Task ON in three large projects would make it 8,764 (+6,231) |
| Sprint / release / workload scope, capacity demand | 32,848 (no type filter) | 26,842 | −6,006 | Test Execution 2,963, Test 1,443, Release Tracker 568, Epic 559 and other containers/tests drop out |
| Defect metrics | 2,819 | 2,819 | 0 | none |

Release Analytics decides "defect" with the regular expression `/\b(bug|defect)\b/i`, not with the organisation lists; that is the one live place the two can disagree.

## 10. Activation strategy

1. **Configure** (this PR): identities, project policies. Changes no number.
2. **Preview** (this PR): Settings shows the per-project denominator and the organisation-wide comparison. Coverage is shown as Unavailable until test evidence is materialised.
3. **Activate** (not in this PR): moving a metric onto `decide` changes its denominator or scope and needs a separate approval per metric, with the comparison attached.

## 11. Migration and rollback

No schema migration. New settings have defaults equal to today's behaviour and nothing reads them for a live metric. Rollback: remove or ignore the new settings and policy row; no data or evidence is affected. Saved policies are audited and can be removed from Settings.

## 12. Consumer migration matrix

Generated from `classification/consumers.ts`, checked against the source tree by `consumers.test.ts`.

| Phase | Module | Status |
|---|---|---|
| 3 | Sprint Analytics | Not migrated (no type filter today) |
| 3 | Release Analytics | Not migrated (name regular expression for defects) |
| 4 | Capacity Intelligence | No type logic |
| 4 | Workload Distribution | Not migrated (own WIP-excluded list) |
| 4 | Forecasting | No type logic |
| 5 | Delivery Intelligence | No type logic |
| 6 | Quality: mappings and identity | **Integrated** (same setting keys, identity consistency rules) |
| 6 | Quality: requirement coverage | Shadow: previewed read-only; live loader unchanged |
| 6 | Quality: defects and release quality | Reads the same settings |
| 1-2 | Team performance, trends, person pages, reported detail, QA tracker | Reads the same settings |
| QA | Test Completion Reports; Project status digest | Read the same settings |
| QA | QA Rituals | Not migrated (hardcoded `"epic"`) |
| all | Risk evaluation, KPI Alerts | Not migrated (consume metric outputs) |
| all | Jira synchronisation | No type logic |

## 13. Known limitations

- Jira project ids are not captured (all null in production): policies match by project key and are flagged.
- The Sub Test Execution inconsistency (dev subtasks under a test type) is surfaced as a warning; it cannot be resolved from configuration alone.
- Per-test results and automation evidence do not exist, so those metrics stay Unavailable.
- Preview counts are issue totals before the live metric's own exclusions (deleted, cancelled).
