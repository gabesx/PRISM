import { describe, expect, it } from "vitest";
import {
  buildProjectStatusMessages,
  buildProjectStatusPayload,
  dailySendSkipReason,
  digestWindow,
  jqlLink,
  mondayToMonday,
  projectDigestDue,
  projectDigestPeriodId,
  type ProjectDigestScheduleConfig,
} from "@/lib/performance/projectDigest";
import {
  PROJECT_STATUS_DEFAULTS,
  bucketOf,
  type ProjectStatus,
  type ProjectStatusReport,
  type StatusIssue,
} from "@/lib/performance/projectStatus";

const cfg = PROJECT_STATUS_DEFAULTS;

function statusIssue(over: Partial<StatusIssue> & { key: string }): StatusIssue {
  return {
    summary: null,
    status: null,
    type: null,
    assignee: null,
    epicKey: null,
    epicSummary: null,
    projectKey: "OPK",
    updatedAt: null,
    resolvedAt: null,
    inProgressSeconds: null,
    inProgressDays: null,
    ...over,
  };
}

function project(over: Partial<ProjectStatus> = {}): ProjectStatus {
  return {
    projectKey: "OPK",
    changed: 20,
    shipped: 8,
    inProgress: 5,
    testing: 2,
    acceptance: 3,
    todo: 7,
    epics: [
      { key: "OPK-1", summary: "Driver availability", changed: 12, shipped: 6, inProgress: 3, testing: 1, acceptance: 2, todo: 4, stuck: 1 },
      { key: "OPK-2", summary: "Post live improvement", changed: 8, shipped: 2, inProgress: 2, testing: 1, acceptance: 1, todo: 3, stuck: 0 },
    ],
    stuck: [
      { key: "OPK-99", summary: "Stuck one", assignee: "Ada", status: "In Progress", age: "9d in progress", hours: 216 },
    ],
    awaitingTest: [
      { key: "OPK-50", summary: "Ready for QA", status: "Waiting for test", type: "Task", assignee: "Budi",
        epicKey: "OPK-1", epicSummary: "Driver availability", projectKey: "OPK", updatedAt: null, resolvedAt: null,
        inProgressSeconds: null, inProgressDays: null },
    ],
    pendingTestExecutions: 4,
    pendingTestExecutionIssues: Array.from({ length: 4 }, (_, i) => statusIssue({ key: `OPK-${400 + i}` })),
    inProgressTestExecutions: 1,
    inProgressTestExecutionIssues: [statusIssue({ key: "OPK-500" })],
    testingTestExecutions: 1,
    testingTestExecutionIssues: [statusIssue({ key: "OPK-600" })],
    inProgressIssues: Array.from({ length: 5 }, (_, i) => statusIssue({ key: `OPK-${100 + i}` })),
    acceptanceIssues: Array.from({ length: 3 }, (_, i) => statusIssue({ key: `OPK-${200 + i}` })),
    todoIssues: Array.from({ length: 7 }, (_, i) => statusIssue({ key: `OPK-${300 + i}` })),
    ...over,
  };
}

function report(over: Partial<ProjectStatusReport> = {}): ProjectStatusReport {
  return {
    since: new Date("2026-08-09T17:00:00Z"), // Mon 10 Aug 00:00 WIB
    until: new Date("2026-08-16T17:00:00Z"), // Mon 17 Aug 00:00 WIB
    projects: [project()],
    usedCalendarFallback: false,
    ...over,
  };
}

const payload = (over: Partial<Parameters<typeof buildProjectStatusPayload>[0]> = {}) =>
  buildProjectStatusPayload({
    report: report(),
    jiraUrl: "https://jira.example.com",
    epicsPerProject: 5,
    origin: "https://perf.example.com",
    lastSyncAt: "2026-08-17T01:04:00.000Z",
    threadNonce: "test",
    ...over,
  });

type LooseCard = { cardId: string; card: { header: { title: string; subtitle: string }; sections: LooseSection[] } };
type LooseSection = { header?: string; widgets: Record<string, { text: string }>[] };
const cards = (p: ReturnType<typeof payload>) => p.cardsV2 as unknown as LooseCard[];
const sectionText = (c: LooseCard, header: string) =>
  JSON.stringify(c.card.sections.find((s) => s.header === header) ?? null);

describe("mondayToMonday", () => {
  it("covers the week that closed, when run on a Monday", () => {
    // Monday 17 Aug 08:00 WIB
    const { since, until } = mondayToMonday(new Date("2026-08-17T01:00:00Z"));
    expect(since.toISOString()).toBe("2026-08-09T17:00:00.000Z"); // Mon 10 Aug 00:00 WIB
    expect(until.toISOString()).toBe("2026-08-16T17:00:00.000Z"); // Mon 17 Aug 00:00 WIB
  });

  it("reports the last full week when run mid-week", () => {
    // Thursday 20 Aug
    const { since, until } = mondayToMonday(new Date("2026-08-20T05:00:00Z"));
    expect(since.toISOString()).toBe("2026-08-09T17:00:00.000Z");
    expect(until.toISOString()).toBe("2026-08-16T17:00:00.000Z");
  });
});

describe("bucketOf", () => {
  it("maps this instance's statuses to buckets", () => {
    expect(bucketOf("Done", cfg)).toBe("shipped");
    expect(bucketOf("Waiting for deployment", cfg)).toBe("shipped");
    expect(bucketOf("Waiting for test", cfg)).toBe("testing");
    expect(bucketOf("Waiting for acceptance", cfg)).toBe("acceptance");
    expect(bucketOf("In review", cfg)).toBe("in_progress");
    expect(bucketOf("On Progress", cfg)).toBe("in_progress");
    expect(bucketOf("Cancelled/Dropped", cfg)).toBe("dropped");
    expect(bucketOf("BACKLOG", cfg)).toBe("todo");
    expect(bucketOf("Something new", cfg)).toBe("other");
  });

  it("matches case-insensitively and ignores padding", () => {
    expect(bucketOf("  done ", cfg)).toBe("shipped");
  });
});

describe("buildProjectStatusPayload", () => {
  it("leads the Chat notification with delayed and waiting for QA", () => {
    const p = payload();
    expect(p.text).toBe(
      "Weekly project status · 1 delayed · 6 waiting for QA · 1 project · 10–16 Aug"
    );
    expect(p.text).not.toContain("\n");
    expect(p.text.indexOf("delayed")).toBeLessThan(p.text.indexOf("waiting for QA"));
    expect(JSON.stringify(cards(p)[0])).toContain("1 delayed");
    expect(JSON.stringify(cards(p)[0])).toContain("6 waiting for QA");
  });

  it("leads with an overview card, then one card per project", () => {
    const c = cards(payload({ report: report({ projects: [project(), project({ projectKey: "CSE" })] }) }));
    expect(c).toHaveLength(3);
    expect(c[0].card.header.title).toBe("Weekly project status");
    expect(c[1].card.header.title).toBe("OPK");
    expect(c[2].card.header.title).toBe("CSE");
    expect(c[1].cardId).toBe("project-status-2026-08-17-OPK");
  });

  it("puts delayed and waiting-for-QA ahead of status narrative on each project card", () => {
    const [, opk] = cards(payload());
    const headers = opk.card.sections.map((s) => s.header);
    expect(headers).toEqual(["Delayed", "Waiting for QA", "What changed", "Epics", "In progress", undefined]);
    expect(sectionText(opk, "What changed")).toContain("20 issues changed");
    expect(sectionText(opk, "In progress")).toContain("awaiting acceptance");
  });

  it("links each In progress count to a Jira search for exactly those issues", () => {
    const [, opk] = cards(payload());
    const text = sectionText(opk, "In progress");
    expect(text).toContain('<a href=\\"https://jira.example.com/issues/?jql=');
    expect(decodeURIComponent(text)).toContain("key in (OPK-100, OPK-101");
    expect(decodeURIComponent(text)).toContain("key in (OPK-200, OPK-201, OPK-202)");
    expect(decodeURIComponent(text)).toContain("key in (OPK-300, OPK-301");
    expect(text).toMatch(/>5<\/a> in progress/);
    expect(text).toMatch(/>3<\/a> awaiting acceptance/);
    expect(text).toMatch(/>7<\/a> not started/);
  });

  it("shows a plain count, no link, when a bucket has no issues or no Jira URL is configured", () => {
    const empty = project({ inProgressIssues: [], acceptanceIssues: [], todoIssues: [] });
    const [, withNoIssues] = cards(payload({ report: report({ projects: [empty] }) }));
    expect(sectionText(withNoIssues, "In progress")).not.toContain("<a href");

    const [, withNoUrl] = cards(payload({ jiraUrl: "" }));
    expect(sectionText(withNoUrl, "In progress")).not.toContain("<a href");
    expect(sectionText(withNoUrl, "In progress")).toContain("5 in progress");
  });

  it("names stuck issues with their age and owner, and links them to Jira", () => {
    const [, opk] = cards(payload());
    const attention = sectionText(opk, "Delayed");
    expect(attention).toContain("1 stuck in progress");
    expect(attention).toContain("https://jira.example.com/browse/OPK-99");
    expect(attention).toContain("9d in progress");
    expect(attention).toContain("Ada");
  });

  it("counts waiting-for-test, testing/in-progress/to-run test executions", () => {
    const testing = sectionText(cards(payload())[1], "Waiting for QA");
    expect(testing).toMatch(/>2<\/a> waiting for test/);
    expect(testing).toMatch(/>1<\/a> test executions waiting for test/);
    expect(testing).toMatch(/>1<\/a> test executions in progress/);
    expect(testing).toMatch(/>4<\/a> test executions to run/);
    expect(testing).toContain("OPK-50");
  });

  it("omits the attention and testing sections when there is nothing to say", () => {
    const quiet = project({
      stuck: [],
      testing: 0,
      awaitingTest: [],
      pendingTestExecutions: 0,
      pendingTestExecutionIssues: [],
      inProgressTestExecutions: 0,
      inProgressTestExecutionIssues: [],
      testingTestExecutions: 0,
      testingTestExecutionIssues: [],
    });
    const [, card] = cards(payload({ report: report({ projects: [quiet] }) }));
    const headers = card.card.sections.map((s) => s.header);
    expect(headers).not.toContain("Delayed");
    expect(headers).not.toContain("Waiting for QA");
  });

  it("caps the epic list per project and counts the rest", () => {
    const many = project({
      epics: Array.from({ length: 9 }, (_, i) => ({
        key: `OPK-${i}`, summary: `Epic ${i}`, changed: 9 - i,
        shipped: 0, inProgress: 0, testing: 0, acceptance: 0, todo: 0, stuck: 0,
      })),
    });
    const epics = cards(payload({ report: report({ projects: [many] }), epicsPerProject: 3 }))[1]
      .card.sections.find((s) => s.header === "Epics")!;
    expect(epics.widgets).toHaveLength(4); // 3 epics + the remainder line
    const more = JSON.stringify(epics.widgets.at(-1));
    expect(more).toContain("and 6 more epics");
    expect(more).toContain("<a href=");
    expect(decodeURIComponent(more)).toContain("key in (OPK-3, OPK-4, OPK-5, OPK-6, OPK-7, OPK-8)");
  });

  it("leaves the remainder as plain text when no Jira URL is configured", () => {
    const many = project({
      epics: Array.from({ length: 4 }, (_, i) => ({
        key: `OPK-${i}`, summary: `Epic ${i}`, changed: 1,
        shipped: 0, inProgress: 0, testing: 0, acceptance: 0, todo: 0, stuck: 0,
      })),
    });
    const more = JSON.stringify(
      cards(payload({ report: report({ projects: [many] }), epicsPerProject: 3, jiraUrl: "" }))[1]
        .card.sections.find((s) => s.header === "Epics")!.widgets.at(-1)
    );
    expect(more).toContain("and 1 more epic");
    expect(more).not.toContain("<a href");
  });

  it("says so on the card when the stuck rule fell back to calendar days", () => {
    const overview = cards(payload({ report: report({ usedCalendarFallback: true }) }))[0];
    expect(JSON.stringify(overview)).toContain("calendar days in progress");
  });

  it("escapes summaries so a stray angle bracket cannot break the card", () => {
    const risky = project({
      epics: [{ key: "OPK-1", summary: "<b>bold</b> & co", changed: 1, shipped: 0, inProgress: 0, testing: 0, acceptance: 0, todo: 0, stuck: 0 }],
    });
    const epics = sectionText(cards(payload({ report: report({ projects: [risky] }) }))[1], "Epics");
    expect(epics).toContain("&lt;b&gt;bold&lt;/b&gt; &amp; co");
  });

  it("falls back to plain issue keys when no Jira URL is configured", () => {
    const attention = sectionText(cards(payload({ jiraUrl: "" }))[1], "Delayed");
    expect(attention).toContain("OPK-99");
    expect(attention).not.toContain("<a href");
  });

  it("drops the Performance link when no public origin is known, keeping the Jira ones", () => {
    const [, opk] = cards(payload({ origin: null }));
    expect(JSON.stringify(opk)).not.toContain("Open Performance");
    expect(JSON.stringify(opk)).toContain("All 1 stuck in Jira");
  });

  it("has no CTA links at all with neither origin nor Jira URL", () => {
    const [, opk] = cards(payload({ origin: null, jiraUrl: "" }));
    expect(JSON.stringify(opk)).not.toContain("buttonList");
    expect(JSON.stringify(opk)).not.toContain("|All ");
    expect(JSON.stringify(opk)).not.toContain("Open Performance");
  });

  it("attaches a thread key for Chat threading", () => {
    expect(payload({ threadNonce: "test" }).thread).toEqual({
      threadKey: "project-status-weekly-2026-08-17-test",
    });
  });
});

describe("buildProjectStatusMessages", () => {
  it("splits the overview from per-project payloads that share one thread key", () => {
    const messages = buildProjectStatusMessages({
      report: report({ projects: [project(), project({ projectKey: "CSE" })] }),
      jiraUrl: "https://jira.example.com",
      epicsPerProject: 5,
      origin: "https://perf.example.com",
      lastSyncAt: null,
      threadNonce: "fixed",
    });
    expect(messages.threadKey).toBe("project-status-weekly-2026-08-17-fixed");
    expect(messages.parent.cardsV2).toHaveLength(1);
    expect(messages.parent.thread?.threadKey).toBe(messages.threadKey);
    expect(messages.projects).toHaveLength(2);
    expect(messages.projects.map((p) => (p.cardsV2[0] as LooseCard).card.header.title)).toEqual([
      "OPK",
      "CSE",
    ]);
    for (const p of messages.projects) {
      expect(p.thread?.threadKey).toBe(messages.threadKey);
      expect(p.cardsV2).toHaveLength(1);
    }
  });
});

describe("project allowlist", () => {
  it("keeps every project when nothing is ticked", () => {
    expect(PROJECT_STATUS_DEFAULTS.includeProjects).toEqual([]);
    const p = payload({
      report: report({ projects: [project(), project({ projectKey: "CSE" })] }),
    });
    expect(cards(p).map((c) => c.card.header.title)).toEqual([
      "Weekly project status",
      "OPK",
      "CSE",
    ]);
  });

  it("reports nothing but the overview when the allowlist matches no activity", () => {
    const p = payload({ report: report({ projects: [] }) });
    expect(cards(p)).toHaveLength(1);
    expect(p.text).toBe("Weekly project status · 0 delayed · 0 waiting for QA · 0 projects · 10–16 Aug");
  });
});

describe("daily cadence", () => {
  // 2026-08-17 is a Monday; treat 2026-08-18 as a public holiday in these tests.
  const workdays = { useIndonesianHolidays: true, indonesianHolidays: ["2026-08-18"] };
  const noHolidays = { useIndonesianHolidays: false, indonesianHolidays: [] };

  it("covers yesterday only, excluding today", () => {
    // Tuesday 18 Aug 08:00 WIB — yesterday (Mon 17th) was a working day.
    const { since, until } = digestWindow(new Date("2026-08-18T01:00:00Z"), "daily", noHolidays);
    expect(since.toISOString()).toBe("2026-08-16T17:00:00.000Z"); // Mon 17 Aug 00:00 WIB
    expect(until.toISOString()).toBe("2026-08-17T17:00:00.000Z"); // Tue 18 Aug 00:00 WIB
  });

  it("recaps the whole closed week on Monday, not just the Friday-weekend gap", () => {
    // Monday 17 Aug 08:00 WIB — yesterdayToToday would only reach Friday the
    // 14th, leaving Mon–Thu of the closed week unreported; Monday instead
    // gets the same full-week window the weekly cadence uses.
    const { since, until } = digestWindow(new Date("2026-08-17T01:00:00Z"), "daily", noHolidays);
    expect(since.toISOString()).toBe("2026-08-09T17:00:00.000Z"); // Mon 10 Aug 00:00 WIB
    expect(until.toISOString()).toBe("2026-08-16T17:00:00.000Z"); // Mon 17 Aug 00:00 WIB
    expect(digestWindow(new Date("2026-08-17T01:00:00Z"), "daily", noHolidays)).toEqual(
      mondayToMonday(new Date("2026-08-17T01:00:00Z"))
    );
  });

  it("skips back over a public holiday too", () => {
    // Wednesday 19 Aug, with Tuesday 18th a holiday → window opens Monday 17th.
    const { since } = digestWindow(new Date("2026-08-19T01:00:00Z"), "daily", workdays);
    expect(since.toISOString()).toBe("2026-08-16T17:00:00.000Z"); // Mon 17 Aug 00:00 WIB
  });

  it("still resolves the weekly window when cadence is weekly", () => {
    const weekly = digestWindow(new Date("2026-08-18T01:00:00Z"), "weekly", noHolidays);
    expect(weekly).toEqual(mondayToMonday(new Date("2026-08-18T01:00:00Z")));
  });

  it("labels a single-day window without repeating the date", () => {
    const day = report({
      since: new Date("2026-08-16T17:00:00Z"),
      until: new Date("2026-08-17T17:00:00Z"),
    });
    const p = payload({ report: day, cadence: "daily" });
    expect(p.text).toBe("Daily project status · 1 delayed · 6 waiting for QA · 1 project · 17 Aug");
    const [overview, opk] = cards(p);
    expect(overview.card.header.title).toBe("Daily project status");
    expect(overview.card.header.subtitle).toBe("17 Aug · previous day");
    expect(opk.card.header.subtitle).toBe("17 Aug · daily status");
  });

  it("relabels the change section as yesterday for a one-day window", () => {
    const oneDay = report({
      since: new Date("2026-08-16T17:00:00Z"),
      until: new Date("2026-08-17T17:00:00Z"),
    });
    expect(sectionText(cards(payload({ report: oneDay, cadence: "daily" }))[1], "What changed")).toContain(
      "Yesterday"
    );
    expect(sectionText(cards(payload())[1], "What changed")).toContain("This week");
  });

  it("says how far back it reached when Monday covers the weekend", () => {
    const longWeekend = report({
      since: new Date("2026-08-13T17:00:00Z"), // Fri 14 Aug 00:00 WIB
      until: new Date("2026-08-17T17:00:00Z"), // Tue 18 Aug 00:00 WIB
    });
    const p = payload({ report: longWeekend, cadence: "daily" });
    expect(p.text).toContain("14–17 Aug");
    expect(sectionText(cards(p)[1], "What changed")).toContain("Since 14");
  });

  it("keeps the weekly wording by default", () => {
    expect(payload().text.startsWith("Weekly project status")).toBe(true);
  });
});

describe("dailySendSkipReason", () => {
  const workdays = { useIndonesianHolidays: true, indonesianHolidays: ["2026-08-18"] };
  const noHolidays = { useIndonesianHolidays: false, indonesianHolidays: [] };

  it("posts on a working day", () => {
    expect(dailySendSkipReason(new Date("2026-08-17T01:00:00Z"), "daily", noHolidays)).toBeNull();
  });

  it("stays quiet at the weekend", () => {
    // Saturday 15 Aug
    expect(dailySendSkipReason(new Date("2026-08-15T01:00:00Z"), "daily", noHolidays)).toContain(
      "weekend"
    );
    // Sunday 16 Aug
    expect(dailySendSkipReason(new Date("2026-08-16T01:00:00Z"), "daily", noHolidays)).toContain(
      "weekend"
    );
  });

  it("stays quiet on an Indonesian public holiday", () => {
    const reason = dailySendSkipReason(new Date("2026-08-18T01:00:00Z"), "daily", workdays);
    expect(reason).toContain("public holiday");
  });

  it("honours the holidays-disabled setting", () => {
    expect(dailySendSkipReason(new Date("2026-08-18T01:00:00Z"), "daily", noHolidays)).toBeNull();
  });

  it("never gates the weekly cadence", () => {
    expect(dailySendSkipReason(new Date("2026-08-16T01:00:00Z"), "weekly", noHolidays)).toBeNull();
  });
});

describe("jqlLink", () => {
  it("builds an issue-navigator search for the exact keys", () => {
    const url = jqlLink("https://jira.example.com", ["OPK-1", "OPK-2"]);
    expect(url).toBe(
      "https://jira.example.com/issues/?jql=" +
        encodeURIComponent("key in (OPK-1, OPK-2) ORDER BY updated ASC")
    );
  });

  it("is null without a Jira URL or without keys", () => {
    expect(jqlLink("", ["OPK-1"])).toBeNull();
    expect(jqlLink("https://jira.example.com", [])).toBeNull();
  });

  it("caps the key list so the URL stays sane", () => {
    const keys = Array.from({ length: 80 }, (_, i) => `OPK-${i}`);
    const url = jqlLink("https://jira.example.com", keys)!;
    expect(decodeURIComponent(url)).toContain("OPK-49");
    expect(decodeURIComponent(url)).not.toContain("OPK-50");
  });
});

describe("follow-up links", () => {
  const ctaText = (c: ReturnType<typeof cards>[number]) => {
    const section = c.card.sections.at(-1);
    return JSON.stringify(section);
  };

  it("offers a search for every stuck issue, not just the listed five", () => {
    const many = project({
      stuck: Array.from({ length: 12 }, (_, i) => ({
        key: `OPK-${i}`, summary: `Stuck ${i}`, assignee: null, status: "In Progress",
        age: "9d in progress", hours: 216,
      })),
    });
    const [, card] = cards(payload({ report: report({ projects: [many] }) }));
    const cta = ctaText(card);
    expect(cta).toContain("All 12 stuck in Jira");
    expect(cta).toContain("buttonList");
    expect(cta).toContain("<https://jira.example.com");
    expect(decodeURIComponent(cta)).toContain("key in (OPK-0, OPK-1");
    expect(sectionText(card, "Delayed")).toContain("+7 more — see the button below");
  });

  it("respects a configured detail cap instead of the hardcoded default", () => {
    const many = project({
      stuck: Array.from({ length: 12 }, (_, i) => ({
        key: `OPK-${i}`, summary: `Stuck ${i}`, assignee: null, status: "In Progress",
        age: "9d in progress", hours: 216,
      })),
    });
    const [, card] = cards(payload({ report: report({ projects: [many] }), detailCap: 3 }));
    expect(sectionText(card, "Delayed")).toContain("+9 more — see the button below");
    expect(sectionText(card, "Delayed")).not.toContain("Stuck 3<br>");
  });

  it("offers a search for the waiting-for-test queue", () => {
    const [, card] = cards(payload());
    const cta = ctaText(card);
    expect(cta).toContain("All 1 to test");
    expect(decodeURIComponent(cta)).toContain("key in (OPK-50)");
  });

  it("offers a search for test executions waiting for test, in progress, and to run", () => {
    const [, card] = cards(payload());
    const cta = ctaText(card);
    expect(cta).toContain("All 1 test executions waiting for test");
    expect(cta).toContain("All 1 test executions in progress");
    expect(cta).toContain("All 4 test executions to run");
    expect(decodeURIComponent(cta)).toContain("key in (OPK-600)");
    expect(decodeURIComponent(cta)).toContain("key in (OPK-500)");
    expect(decodeURIComponent(cta)).toContain("key in (OPK-400, OPK-401, OPK-402, OPK-403)");
  });

  it("omits the test-execution buttons when neither bucket has any issues", () => {
    const quiet = project({
      testing: 0,
      awaitingTest: [],
      pendingTestExecutions: 0,
      pendingTestExecutionIssues: [],
      inProgressTestExecutions: 0,
      inProgressTestExecutionIssues: [],
      testingTestExecutions: 0,
      testingTestExecutionIssues: [],
    });
    const [, card] = cards(payload({ report: report({ projects: [quiet] }) }));
    const cta = ctaText(card);
    expect(cta).not.toContain("test executions");
  });

  it("names what is stuck, not only its key", () => {
    expect(sectionText(cards(payload())[1], "Delayed")).toContain("Stuck one");
  });

  it("marks an unowned stuck issue as unassigned", () => {
    const orphan = project({
      stuck: [{ key: "OPK-7", summary: "No owner", assignee: null, status: "In Progress", age: "8d in progress", hours: 192 }],
    });
    expect(sectionText(cards(payload({ report: report({ projects: [orphan] }) }))[1], "Delayed")).toContain(
      "unassigned"
    );
  });

  it("drops the Jira links entirely when no Jira URL is configured", () => {
    const [, card] = cards(payload({ jiraUrl: "" }));
    const cta = ctaText(card);
    expect(cta).toContain("Open Performance");
    expect(cta).not.toContain("stuck in Jira");
    expect(cta).not.toContain("to test");
  });
});

describe("container issue types", () => {
  it("defaults to excluding epics and other holders of work", () => {
    expect(PROJECT_STATUS_DEFAULTS.containerIssueTypes).toContain("Epic");
    expect(PROJECT_STATUS_DEFAULTS.containerIssueTypes).toContain("Release Tracker");
  });
});

describe("issue type exclusion", () => {
  it("excludes nothing by default", () => {
    expect(PROJECT_STATUS_DEFAULTS.excludeIssueTypes).toEqual([]);
  });

  it("keeps the two type lists separate in meaning", () => {
    // Containers are still counted; excluded types are not counted at all.
    expect(PROJECT_STATUS_DEFAULTS.containerIssueTypes).toContain("Epic");
    expect(PROJECT_STATUS_DEFAULTS.excludeIssueTypes).not.toContain("Epic");
  });
});

describe("projectDigestPeriodId", () => {
  const monday = new Date("2026-08-17T01:00:00Z"); // Mon 17 Aug 08:00 WIB

  it("keys a daily send to the Jakarta calendar day", () => {
    expect(projectDigestPeriodId(monday, "daily")).toBe("2026-08-17");
  });

  it("keys a weekly send to the Jakarta ISO week", () => {
    expect(projectDigestPeriodId(monday, "weekly")).toBe("2026-W34");
  });
});

describe("projectDigestDue", () => {
  const MONDAY_08_WIB = new Date("2026-08-17T01:00:00Z");
  const THURSDAY_08_WIB = new Date("2026-08-27T01:00:00Z");
  const webhook = "https://chat.googleapis.com/v1/spaces/x?key=k";
  const base = (over: Partial<ProjectDigestScheduleConfig> = {}): ProjectDigestScheduleConfig => ({
    enabled: true,
    webhookUrl: webhook,
    cadence: "weekly",
    weekday: 1,
    hour: 8,
    lastSentPeriod: "",
    ...over,
  });

  it("sends daily on any Jakarta weekday, not only the configured one", () => {
    expect(projectDigestDue(THURSDAY_08_WIB, base({ cadence: "daily", weekday: 1 }))).toEqual({
      due: true,
    });
  });

  it("still waits for the weekly weekday", () => {
    expect(projectDigestDue(THURSDAY_08_WIB, base({ cadence: "weekly", weekday: 1 }))).toEqual({
      due: false,
      reason: "wrong_day",
    });
  });

  it("skips a second daily send on the same Jakarta day", () => {
    expect(
      projectDigestDue(MONDAY_08_WIB, base({ cadence: "daily", lastSentPeriod: "2026-08-17" }))
    ).toEqual({ due: false, reason: "already_sent" });
  });

  it("skips a second weekly send in the same Jakarta ISO week", () => {
    expect(
      projectDigestDue(MONDAY_08_WIB, base({ lastSentPeriod: "2026-W34" }))
    ).toEqual({ due: false, reason: "already_sent" });
  });

  it("skips when disabled or the webhook is empty", () => {
    expect(projectDigestDue(MONDAY_08_WIB, base({ enabled: false }))).toEqual({
      due: false,
      reason: "disabled",
    });
    expect(projectDigestDue(MONDAY_08_WIB, base({ webhookUrl: "" }))).toEqual({
      due: false,
      reason: "not_configured",
    });
  });

  it("waits for the configured hour", () => {
    const at07 = new Date("2026-08-17T00:00:00Z"); // 07:00 WIB
    expect(projectDigestDue(at07, base({ cadence: "daily" }))).toEqual({
      due: false,
      reason: "wrong_hour",
    });
    expect(projectDigestDue(MONDAY_08_WIB, base({ cadence: "daily" }))).toEqual({ due: true });
  });

  it("a configured hour that is not the current hour never sends (no fixed-trigger exception)", () => {
    expect(projectDigestDue(MONDAY_08_WIB, base({ cadence: "daily", hour: 14 }))).toEqual({
      due: false,
      reason: "wrong_hour",
    });
  });
});
