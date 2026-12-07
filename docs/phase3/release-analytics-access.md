# Release Analytics: access policy (F-3 and fail-closed behaviour)

The existing Test Completion Report system is open to every role with `access_performance` and does not read the visibility scope. That is
unchanged. Release Analytics does **not** inherit it.

## What Release Analytics does
| Data | Who gets it |
|---|---|
| Jira issues in a version (keys, summaries, severities, status) | Only issues assigned to people the viewer may see (applied in SQL). Unassigned issues only to unrestricted viewers. |
| Counts, severity breakdown, comparison, scope-change figures | Computed only from the issues above. |
| Whether the release is only partly visible | A yes/no (the verdict becomes Unknown). Never a count or a key of what is hidden. |
| Test Completion Report content (sign-off names, test types, exit criteria, report release name) | Only viewers with unrestricted visibility (admins, or managers whose scope is everyone). Nothing from the report is read for anyone else. |
| Version-to-report links (list, create, change, remove) | Admin only (`manage_settings`), audited. The link id is not returned to restricted viewers. |
| A version with no visible issue | 404, identical to a version that does not exist. |
If the viewer's scope cannot be resolved the request fails; it never falls back to "everyone".

## F-3: the decision needed (nothing here changes existing report permissions)

**The finding.** The Test Completion Report system is open to every account with `access_performance`. Its defect loaders
(`defect-issues`, `defect-trend`, the report page, PDF and CSV exports) filter by the report's epics or project and never by who is asking,
so an account whose visibility is limited can read keys, summaries, severities and statuses of defects outside its squads. That follows from
the earlier decision that "reports are open to every role" and may be intended. **This PR does not change it.**

**What Release Analytics does meanwhile.** It never uses those loaders. It reads Jira issues only through the viewer's assignee scope,
reads report content only for unrestricted viewers, and shows a partly visible release as Unknown. So Release Analytics adds no new
exposure, whichever option is chosen below.

| Option | What changes | Security effect | Cost and risk |
|---|---|---|---|
| **A. Keep open, document** | Nothing in code. The policy is written down: reports are organisation-wide by design. | Limited-visibility accounts keep seeing every defect under any report's epics or project. Consistent with today. | None. The residual exposure is accepted explicitly instead of by omission. |
| **B. Scope Jira-derived report content by assignee visibility, fail closed** | The defect loaders and the exports apply the same scope as Release Analytics: unrestricted viewers unchanged, others see only defects assigned to people they may see, and a partly visible report is marked incomplete. If the scope cannot be resolved, nothing is returned. | Closes the exposure for defect data. Epic enumeration (F-2) and scope-draft (F-1) remain separate. | Changes what some managers see in existing reports and PDFs: totals can differ between two viewers of the same report, which can confuse a shared document. Needs a communication step and a log-only first release. |
| **C. Restrict whole reports by an explicit roster squad** | Each report gets a squad; viewing needs membership of it. Needs a squad picker, an admin setting, a migration, default off. | The strongest model: access is a property of the document, not recomputed from assignees. | Largest change: schema, UI, admin workflow, and a decision on legacy reports with no squad. |

**Recommendation: A now, B next.** Accept and document A today so the exposure is a recorded decision. Then implement B as its own PR,
log-only first (record what would have been hidden, change nothing), then enforce, because B reuses the scope already proven in Release
Analytics and does not need a migration. Choose C only if reports must be confidential per squad rather than merely scoped by assignee.
Do not combine this with F-1 and F-2, which have different fixes.

**Approval boundary.** Choosing A needs only this document to be accepted. Choosing B or C changes existing report permissions and must be
approved explicitly before any code for it is written. No such change is included in this PR.
