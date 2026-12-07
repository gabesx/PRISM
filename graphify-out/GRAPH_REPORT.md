# Graph Report - .  (2026-08-14)

## Corpus Check
- 195 files · ~117,924 words
- Verdict: corpus is large enough that graph structure adds value.

## Summary
- 897 nodes · 2460 edges · 49 communities (42 shown, 7 thin omitted)
- Extraction: 96% EXTRACTED · 4% INFERRED · 0% AMBIGUOUS · INFERRED: 109 edges (avg confidence: 0.8)
- Token cost: 51,248 input · 1,484 output

## Community Hubs (Navigation)
- [[_COMMUNITY_Core Auth & Issues|Core Auth & Issues]]
- [[_COMMUNITY_Settings & SCM Creds|Settings & SCM Creds]]
- [[_COMMUNITY_Performance Metrics Engine|Performance Metrics Engine]]
- [[_COMMUNITY_Package Dependencies|Package Dependencies]]
- [[_COMMUNITY_SCM Dashboard Backend|SCM Dashboard Backend]]
- [[_COMMUNITY_Team Dashboard UI|Team Dashboard UI]]
- [[_COMMUNITY_Personal Performance Page|Personal Performance Page]]
- [[_COMMUNITY_GitHub Roster Mapping|GitHub Roster Mapping]]
- [[_COMMUNITY_GitHub Dashboard UI|GitHub Dashboard UI]]
- [[_COMMUNITY_Confluence & Person Trends|Confluence & Person Trends]]
- [[_COMMUNITY_Jira Live API Client|Jira Live API Client]]
- [[_COMMUNITY_Dashboard Metric Cards|Dashboard Metric Cards]]
- [[_COMMUNITY_Trends Page UI|Trends Page UI]]
- [[_COMMUNITY_Classic User Detail|Classic User Detail]]
- [[_COMMUNITY_TypeScript Config|TypeScript Config]]
- [[_COMMUNITY_Auth Login Routes|Auth Login Routes]]
- [[_COMMUNITY_Backfill Pipeline|Backfill Pipeline]]
- [[_COMMUNITY_Activity Heatmap UI|Activity Heatmap UI]]
- [[_COMMUNITY_Visibility & Squad Pages|Visibility & Squad Pages]]
- [[_COMMUNITY_Jira Sync Pipeline|Jira Sync Pipeline]]
- [[_COMMUNITY_People Directory Nav|People Directory Nav]]
- [[_COMMUNITY_Audit & Data Integrity|Audit & Data Integrity]]
- [[_COMMUNITY_App Navigation Shell|App Navigation Shell]]
- [[_COMMUNITY_Squad Roster Editor|Squad Roster Editor]]
- [[_COMMUNITY_Semester Date Defaults|Semester Date Defaults]]
- [[_COMMUNITY_Sync Scheduler Cron|Sync Scheduler Cron]]
- [[_COMMUNITY_KPI Sparkline Widgets|KPI Sparkline Widgets]]
- [[_COMMUNITY_Users Admin API|Users Admin API]]
- [[_COMMUNITY_Reported Detail Modal|Reported Detail Modal]]
- [[_COMMUNITY_General Settings Form|General Settings Form]]
- [[_COMMUNITY_Users Manager UI|Users Manager UI]]
- [[_COMMUNITY_Jira Status Sync|Jira Status Sync]]
- [[_COMMUNITY_Leaderboard UI|Leaderboard UI]]
- [[_COMMUNITY_Root Layout Fonts|Root Layout Fonts]]
- [[_COMMUNITY_Auth Proxy Middleware|Auth Proxy Middleware]]
- [[_COMMUNITY_Account Password Page|Account Password Page]]
- [[_COMMUNITY_Vercel Cron Config|Vercel Cron Config]]
- [[_COMMUNITY_Clean Mock Script|Clean Mock Script]]
- [[_COMMUNITY_Database Seed Script|Database Seed Script]]
- [[_COMMUNITY_ESLint Config|ESLint Config]]
- [[_COMMUNITY_Next.js Config|Next.js Config]]
- [[_COMMUNITY_PostCSS Config|PostCSS Config]]
- [[_COMMUNITY_CI Workflow|CI Workflow]]

## God Nodes (most connected - your core abstractions)
1. `getCurrentUser()` - 83 edges
2. `hasPermission()` - 57 edges
3. `requirePermission()` - 41 edges
4. `getPerfConfig()` - 40 edges
5. `loadJiraUsers()` - 36 edges
6. `repairStaleIdsScope()` - 34 edges
7. `resolveVisibleIds()` - 34 edges
8. `isValidDateStr()` - 33 edges
9. `loadRosterContext()` - 33 edges
10. `applyRosterProfile()` - 33 edges

## Surprising Connections (you probably didn't know these)
- `main()` --calls--> `auditDataIntegrity()`  [EXTRACTED]
  scripts/performance/audit.ts → src/lib/performance/audit.ts
- `main()` --calls--> `runBackfillFromHistory()`  [EXTRACTED]
  scripts/performance/backfill.ts → src/lib/backfill.ts
- `main()` --calls--> `getJiraCreds()`  [EXTRACTED]
  scripts/performance/sync-statuses.ts → src/lib/performance/jira.ts
- `main()` --calls--> `testJiraConnection()`  [EXTRACTED]
  scripts/performance/sync-statuses.ts → src/lib/performance/jira.ts
- `main()` --calls--> `syncJiraStatuses()`  [EXTRACTED]
  scripts/performance/sync-statuses.ts → src/lib/performance/sync.ts

## Import Cycles
- 1-file cycle: `scripts/performance/audit.ts -> scripts/performance/audit.ts`
- 2-file cycle: `src/lib/performance/issues.ts -> src/lib/performance/jira.ts -> src/lib/performance/issues.ts`

## Communities (49 total, 7 thin omitted)

### Community 0 - "Core Auth & Issues"
Cohesion: 0.10
Nodes (85): AuthenticatedLayout(), GET(), GET(), prevStartStr(), ADMIN_SORTS, HEALTH, ISSUE_COLUMNS, NOT_FOUND (+77 more)

### Community 1 - "Settings & SCM Creds"
Cohesion: 0.05
Nodes (83): GET(), requiredEnv(), GET(), POST(), redactedSettings(), POST(), DELETE(), GET() (+75 more)

### Community 2 - "Performance Metrics Engine"
Cohesion: 0.08
Nodes (50): PerfConfig, formatDuration(), round2(), round4(), classifyEstimation(), classifyStatus(), effectiveSP(), LoadMode (+42 more)

### Community 3 - "Package Dependencies"
Cohesion: 0.04
Nodes (45): dependencies, bcryptjs, jose, lucide-react, next, @prisma/client, react, react-dom (+37 more)

### Community 4 - "SCM Dashboard Backend"
Cohesion: 0.10
Nodes (36): GET(), loadCommitDaily(), parseDateParam(), buildCard(), buildLoginMap(), buildScmDashboardPayload(), bumpDaily(), computePeriodMetrics() (+28 more)

### Community 5 - "Team Dashboard UI"
Cohesion: 0.07
Nodes (22): Performance API Route, buildDonutArcs(), buildStackedRects(), DonutChart(), EstimationBreakdown, HealthCounts, Segment, StackedBarChart() (+14 more)

### Community 6 - "Personal Performance Page"
Cohesion: 0.06
Nodes (20): combineMetrics(), CycleTime, DashboardPayload, JiraIssue, normLevel(), PagingControls, PER_PAGE_OPTIONS, PerPage (+12 more)

### Community 7 - "GitHub Roster Mapping"
Cohesion: 0.11
Nodes (24): Conflict, GithubIdentity, LinkedMember, MappingPayload, Status, Suggestion, getGithubCreds(), githubGraphqlFetch() (+16 more)

### Community 8 - "GitHub Dashboard UI"
Cohesion: 0.10
Nodes (24): ActivityHeatmap(), ageBadgeClass(), RepositoryDistribution(), ReviewLoad(), SOURCE_COLORS, StalePrRow(), StalePrs(), TopContributors() (+16 more)

### Community 9 - "Confluence & Person Trends"
Cohesion: 0.12
Nodes (28): aggregateConfluenceCounts(), AtlassianSiteCreds, attachConfluenceCounts(), buildConfluenceCql(), bump(), ConfluenceActivityResult, ConfluenceCountsByAccount, confluenceNextPath() (+20 more)

### Community 10 - "Jira Live API Client"
Cohesion: 0.15
Nodes (20): isExcludedStatus(), AtlassianTeam, AtlassianTeamMember, ChangelogResolution, fetchAtlassianTeamMembers(), fetchAtlassianTeams(), fetchChangelogDurations(), fetchLiveIssues() (+12 more)

### Community 11 - "Dashboard Metric Cards"
Cohesion: 0.13
Nodes (14): fmtHours(), PrCycleTimeCard(), StageRow(), ReviewHealthCard(), TaskSummaryTable(), PrCycleTime, ReviewHealth, TaskRow (+6 more)

### Community 12 - "Trends Page UI"
Cohesion: 0.11
Nodes (12): InfoTip(), DeltaPill(), Bucket, Granularity, ModalState, QualityItem, PersonMetric, PersonPageLink (+4 more)

### Community 13 - "Classic User Detail"
Cohesion: 0.11
Nodes (15): ApiResponse, CLASSIFICATION_LABEL, ColDef, DEFAULT_WIDTHS, GroupId, GROUPS, Issue, ISSUE_COLUMNS (+7 more)

### Community 14 - "TypeScript Config"
Cohesion: 0.10
Nodes (19): compilerOptions, allowJs, esModuleInterop, incremental, isolatedModules, jsx, lib, module (+11 more)

### Community 15 - "Auth Login Routes"
Cohesion: 0.20
Nodes (11): Home(), POST(), createSession(), destroySession(), getSessionUserId(), ROLE_PERMISSIONS, secretKey(), verifyPassword() (+3 more)

### Community 16 - "Backfill Pipeline"
Cohesion: 0.18
Nodes (12): POST(), archiveOrphans(), BackfillResult, IssueData, issueUnchanged(), parseInProgressSeconds(), Person, runBackfillFromHistory() (+4 more)

### Community 17 - "Activity Heatmap UI"
Cohesion: 0.14
Nodes (15): ActivitySeries, Breakdown, bucketKeyOf(), DayGrid(), DaySeries, Gran, GRANS, isoDate() (+7 more)

### Community 18 - "Visibility & Squad Pages"
Cohesion: 0.15
Nodes (9): AccountRow, Draft, JiraUserOption, Mode, Props, Team, getJiraCreds(), PerformanceVisibilityPage() (+1 more)

### Community 19 - "Jira Sync Pipeline"
Cohesion: 0.24
Nodes (14): JiraCreds, LiveJiraIssue, HistoryRow, ingestIssues(), latestFingerprints(), personBlob(), pruneHistory(), requireCreds() (+6 more)

### Community 20 - "People Directory Nav"
Cohesion: 0.20
Nodes (7): PerformanceEventsPage(), canViewEngineeringSections(), GET(), PerformancePeoplePage(), EngineeringSectionPage(), Person, PerformanceWorkloadPage()

### Community 21 - "Audit & Data Integrity"
Cohesion: 0.18
Nodes (8): GET(), Props, auditDataIntegrity(), IntegrityReport, main(), PERSON_FIELDS, PersonField, parsePerson()

### Community 22 - "App Navigation Shell"
Cohesion: 0.27
Nodes (7): AppHeader(), GROUP_ICONS, LogoutButton(), buildNav(), NavGroup, NavItem, resolveActiveGroup()

### Community 23 - "Squad Roster Editor"
Cohesion: 0.17
Nodes (9): BulkPatch, Draft, EMPTY, EMPTY_BULK, JiraGroup, JiraUserOption, Member, Props (+1 more)

### Community 24 - "Semester Date Defaults"
Cohesion: 0.40
Nodes (7): PerformanceDashboardPage(), LeaderboardPage(), canViewLeaderboard(), defaultStartDate(), localDateStr(), PerformancePage(), PerformanceTrendsPage()

### Community 25 - "Sync Scheduler Cron"
Cohesion: 0.25
Nodes (8): globalFlags, runScheduledSyncIfDue(), ScheduledSyncOutcome, startSyncScheduler(), tick(), SyncResult, register(), GET()

### Community 26 - "KPI Sparkline Widgets"
Cohesion: 0.27
Nodes (7): AnimatedNumber(), absDelta(), ICONS, KpiCard(), KpiCardSkeleton(), Sparkline(), MetricCard

### Community 27 - "Users Admin API"
Cohesion: 0.38
Nodes (9): hashPassword(), permissionsFor(), extraPermissionsJson(), GET(), otherActiveAdminExists(), PATCH(), POST(), ROLES (+1 more)

### Community 28 - "Reported Detail Modal"
Cohesion: 0.22
Nodes (5): DateTimeCell(), fmtDateTime(), HEADERS, ReportedDetailItem, StatusLogEntry

### Community 29 - "General Settings Form"
Cohesion: 0.32
Nodes (5): GROUPS, Props, canViewGeneralSettings(), getCacheVersion(), SettingsPage()

### Community 30 - "Users Manager UI"
Cohesion: 0.25
Nodes (6): AppUser, Draft, EMPTY_CREATE, Props, ROLE_BADGE, ROLES

### Community 31 - "Jira Status Sync"
Cohesion: 0.43
Nodes (5): fetchJiraStatuses(), testJiraConnection(), main(), syncJiraStatuses(), POST()

### Community 32 - "Leaderboard UI"
Cohesion: 0.33
Nodes (3): ApiResponse, Entry, SquadBudget

### Community 33 - "Root Layout Fonts"
Cohesion: 0.40
Nodes (3): geistMono, geistSans, metadata

### Community 34 - "Auth Proxy Middleware"
Cohesion: 0.50
Nodes (4): config, isAuthenticated(), proxy(), PUBLIC_PATHS

### Community 36 - "Vercel Cron Config"
Cohesion: 0.50
Nodes (3): crons, regions, $schema

## Knowledge Gaps
- **251 isolated node(s):** `eslintConfig`, `nextConfig`, `name`, `version`, `private` (+246 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **7 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `getCurrentUser()` connect `Core Auth & Issues` to `Settings & SCM Creds`, `Account Password Page`, `SCM Dashboard Backend`, `Auth Login Routes`, `Backfill Pipeline`, `Visibility & Squad Pages`, `Jira Sync Pipeline`, `People Directory Nav`, `Audit & Data Integrity`, `Semester Date Defaults`, `General Settings Form`?**
  _High betweenness centrality (0.098) - this node is a cross-community bridge._
- **Why does `requirePermission()` connect `Settings & SCM Creds` to `Core Auth & Issues`, `Jira Live API Client`, `Auth Login Routes`, `Users Admin API`, `Jira Status Sync`?**
  _High betweenness centrality (0.027) - this node is a cross-community bridge._
- **Why does `hasPermission()` connect `Core Auth & Issues` to `Settings & SCM Creds`, `SCM Dashboard Backend`, `Auth Login Routes`, `Backfill Pipeline`, `Visibility & Squad Pages`, `Jira Sync Pipeline`, `People Directory Nav`, `Audit & Data Integrity`, `Users Admin API`, `General Settings Form`?**
  _High betweenness centrality (0.027) - this node is a cross-community bridge._
- **Are the 7 inferred relationships involving `getCurrentUser()` (e.g. with `PerformancePage()` and `UserPerformancePage()`) actually correct?**
  _`getCurrentUser()` has 7 INFERRED edges - model-reasoned connections that need verification._
- **Are the 5 inferred relationships involving `hasPermission()` (e.g. with `GET()` and `GET()`) actually correct?**
  _`hasPermission()` has 5 INFERRED edges - model-reasoned connections that need verification._
- **Are the 5 inferred relationships involving `requirePermission()` (e.g. with `POST()` and `POST()`) actually correct?**
  _`requirePermission()` has 5 INFERRED edges - model-reasoned connections that need verification._
- **Are the 6 inferred relationships involving `getPerfConfig()` (e.g. with `PerformancePage()` and `UserPerformancePage()`) actually correct?**
  _`getPerfConfig()` has 6 INFERRED edges - model-reasoned connections that need verification._