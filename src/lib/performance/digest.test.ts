import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSetting = vi.fn();
const setSetting = vi.fn();
vi.mock("@/lib/settings", () => ({
  getSetting: (...args: unknown[]) => getSetting(...args),
  setSetting: (...args: unknown[]) => setSetting(...args),
}));

const recordDigestSend = vi.fn();
vi.mock("@/lib/performance/digestSendHistory", () => ({
  recordDigestSend: (...args: unknown[]) => recordDigestSend(...args),
}));

const getPerfConfig = vi.fn();
vi.mock("@/lib/performance/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/config")>()),
  getPerfConfig: () => getPerfConfig(),
}));

const loadJiraUsers = vi.fn();
const loadIssuesCached = vi.fn();
vi.mock("@/lib/performance/issues", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/issues")>()),
  loadJiraUsers: (...args: unknown[]) => loadJiraUsers(...args),
  loadIssuesCached: (...args: unknown[]) => loadIssuesCached(...args),
}));

const loadRosterContext = vi.fn();
vi.mock("@/lib/performance/roster", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/roster")>()),
  loadRosterContext: (...args: unknown[]) => loadRosterContext(...args),
}));

const loadLeaveDatesByUserId = vi.fn();
vi.mock("@/lib/performance/leave", () => ({
  loadLeaveDatesByUserId: (...args: unknown[]) => loadLeaveDatesByUserId(...args),
}));

const buildTeamRows = vi.fn();
vi.mock("@/lib/performance/team", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/performance/team")>()),
  buildTeamRows: (...args: unknown[]) => buildTeamRows(...args),
}));

import {
  buildDigestPayload,
  describeError,
  digestDue,
  groupByProject,
  maskGoogleChatWebhookUrl,
  postGoogleChatWebhook,
  jakartaWindow,
  sendDigestNow,
  spDelta,
  weekIdJakarta,
  type DigestScheduleConfig,
  type DigestWindow,
} from "@/lib/performance/digest";
import { testCfg, testJiraUser, testRoster, testRow } from "@/lib/performance/test-fixtures";
import type { TeamRow } from "@/lib/performance/team";

const WINDOW: DigestWindow = {
  start: "2026-08-11",
  end: "2026-08-17",
  priorStart: "2026-08-04",
  priorEnd: "2026-08-10",
};

const row = (over: Partial<TeamRow>) =>
  testRow({ kpi_state: "green", completion_rate: 1, utilization_status: "AS_EXPECTED", ...over });

function payload(over: Partial<Parameters<typeof buildDigestPayload>[0]> = {}) {
  return buildDigestPayload({
    window: WINDOW,
    weekId: "2026-W33",
    thisRows: [row({ user_id: 1, completed_point: 412, total_point: 412 })],
    priorRows: [row({ user_id: 1, completed_point: 365, total_point: 365 })],
    showNames: true,
    lastSyncAt: "2026-08-17T01:04:00.000Z",
    appOrigin: "https://perf.example.com",
    ...over,
  });
}

// The payload is deliberately typed as `unknown[]` — it is Google's schema,
// not ours. Tests reach into it through one loose shape rather than modelling it.
type LooseCard = {
  cardId: string;
  card: { header: Record<string, string>; sections: LooseSection[] };
};
type LooseSection = { header?: string; widgets: Record<string, never>[] };

const card = (p: ReturnType<typeof payload>) => (p.cardsV2[0] as LooseCard).card;
const cardId = (p: ReturnType<typeof payload>) => (p.cardsV2[0] as LooseCard).cardId;
const widget = (p: ReturnType<typeof payload>, header: string) =>
  card(p).sections.find((s) => s.header === header)!.widgets[0] as Record<string, { text: string }>;

describe("jakartaWindow", () => {
  it("sent on Monday, reports the full week that just closed", () => {
    // 2026-08-17 is a Monday, 08:00 WIB.
    const w = jakartaWindow(new Date("2026-08-17T01:00:00Z"));
    expect(w).toEqual({
      start: "2026-08-10",
      end: "2026-08-16",
      priorStart: "2026-08-03",
      priorEnd: "2026-08-09",
    });
  });

  it("sent on any other configured weekday, reports week-to-date instead", () => {
    // 2026-08-19 is a Wednesday, 08:00 WIB — this week's Monday (17th)
    // through yesterday (18th), and the same 2-day span one week earlier.
    const w = jakartaWindow(new Date("2026-08-19T01:00:00Z"));
    expect(w).toEqual({
      start: "2026-08-17",
      end: "2026-08-18",
      priorStart: "2026-08-10",
      priorEnd: "2026-08-11",
    });
  });

  it("shrinks to a single day when sent the day after Monday", () => {
    // 2026-08-18 is a Tuesday, 08:00 WIB — only Monday has happened so far.
    const w = jakartaWindow(new Date("2026-08-18T01:00:00Z"));
    expect(w).toEqual({
      start: "2026-08-17",
      end: "2026-08-17",
      priorStart: "2026-08-10",
      priorEnd: "2026-08-10",
    });
  });

  it("uses the Jakarta date, not UTC, across the dateline", () => {
    // Sunday 23:00 UTC is already Monday 06:00 in Jakarta.
    expect(jakartaWindow(new Date("2026-08-16T23:00:00Z")).end).toBe("2026-08-16");
  });
});

describe("weekIdJakarta", () => {
  it("numbers the ISO week of the Jakarta date", () => {
    expect(weekIdJakarta(new Date("2026-08-17T02:00:00Z"))).toBe("2026-W34");
    expect(weekIdJakarta(new Date("2026-01-01T02:00:00Z"))).toBe("2026-W01");
  });
});

describe("digestDue", () => {
  // 2026-08-17 is a Monday. 08:00 WIB = 01:00 UTC.
  const MONDAY_08_WIB = new Date("2026-08-17T01:00:00Z");
  const baseCfg = (): DigestScheduleConfig => ({
    enabled: true,
    webhookUrl: "https://chat.googleapis.com/v1/spaces/x?key=k",
    weekday: 1,
    hour: 8,
    lastSentWeek: "",
  });

  it("is due on the matching Jakarta weekday and hour", () => {
    expect(digestDue(MONDAY_08_WIB, baseCfg())).toEqual({ due: true });
  });

  it("a configured hour that is not the current hour never sends (no fixed-trigger exception)", () => {
    expect(digestDue(MONDAY_08_WIB, { ...baseCfg(), hour: 14 })).toEqual({ due: false, reason: "wrong_hour" });
  });

  it("skips when disabled, even if every other gate matches", () => {
    expect(digestDue(MONDAY_08_WIB, { ...baseCfg(), enabled: false })).toEqual({
      due: false,
      reason: "disabled",
    });
  });

  it("skips when no webhook is configured", () => {
    expect(digestDue(MONDAY_08_WIB, { ...baseCfg(), webhookUrl: "" })).toEqual({
      due: false,
      reason: "not_configured",
    });
  });

  it("skips on the wrong Jakarta weekday", () => {
    expect(digestDue(MONDAY_08_WIB, { ...baseCfg(), weekday: 2 })).toEqual({
      due: false,
      reason: "wrong_day",
    });
  });

  it("skips when already sent this Jakarta ISO week", () => {
    expect(digestDue(MONDAY_08_WIB, { ...baseCfg(), lastSentWeek: "2026-W34" })).toEqual({
      due: false,
      reason: "already_sent",
    });
  });

  it("waits for the configured hour to actually arrive", () => {
    // Every tick checks the Jakarta wall clock itself.
    const at07 = new Date("2026-08-17T00:00:00Z"); // 07:00 WIB
    expect(digestDue(at07, baseCfg())).toEqual({ due: false, reason: "wrong_hour" });
    expect(digestDue(MONDAY_08_WIB, baseCfg())).toEqual({ due: true });
  });

  it("resolves the Jakarta weekday and hour across the UTC dateline", () => {
    // Sunday 18:00 UTC is already Monday 01:00 in Jakarta — the weekday gate
    // must follow Jakarta, not UTC, and so must the hour.
    const sundayUtcMondayWib0100 = new Date("2026-08-16T18:00:00Z");
    expect(digestDue(sundayUtcMondayWib0100, baseCfg())).toEqual({
      due: false,
      reason: "wrong_hour", // Jakarta weekday already matches (Monday); it's 01:00, not 08:00
    });
    expect(digestDue(sundayUtcMondayWib0100, { ...baseCfg(), weekday: 7 })).toEqual({
      due: false,
      reason: "wrong_day", // Jakarta weekday is Monday(1), not the configured Sunday(7)
    });
  });
});

describe("spDelta", () => {
  it("is null when the prior window completed nothing", () => {
    expect(spDelta(412, 0)).toBeNull();
    expect(spDelta(0, 0)).toBeNull();
  });

  it("rounds the signed percentage change", () => {
    expect(spDelta(412, 365)).toBe(13);
    expect(spDelta(300, 365)).toBe(-18);
  });
});

describe("buildDigestPayload", () => {
  it("writes a single-line notification text", () => {
    const p = payload({
      thisRows: [
        row({ user_id: 1, kpi_state: "red", completion_rate: 0.2, completed_point: 412, total_point: 412 }),
      ],
    });
    expect(p.text).toBe("Weekly digest · 1 behind · +13% SP · 11–17 Aug");
    expect(p.text).not.toContain("\n");
  });

  it("says n/a vs prior instead of Infinity when prior completed is 0", () => {
    const p = payload({ priorRows: [] });
    expect(p.text).toBe("Weekly digest · 0 behind · n/a vs prior · 11–17 Aug");
    expect(JSON.stringify(p)).not.toMatch(/Infinity|NaN/);
  });

  it("titles the card and stamps the week on cardId", () => {
    const p = payload();
    expect(card(p).header.title).toBe("Weekly engineering digest");
    expect(card(p).header.subtitle).toBe("11–17 Aug 2026 · Asia/Jakarta");
    expect(cardId(p)).toBe("weekly-digest-2026-W33");
  });

  it("caps red names at 10 and reports the remainder", () => {
    const reds = Array.from({ length: 13 }, (_, i) =>
      row({
        user_id: i + 1,
        name: `P${String(i).padStart(2, "0")}`,
        kpi_state: "red",
        completion_rate: i / 100,
        total_point: 10,
      })
    );
    const text = widget(payload({ thisRows: reds }), "Needs attention").textParagraph.text;
    expect(text).toContain("<b>Behind (13):</b>");
    expect(text).toContain("and 3 more");
    expect(text).toContain("P00");
    expect(text).not.toContain("P10");
  });

  it("drops the names but keeps the count when show_attention_summary is off", () => {
    const reds = [row({ user_id: 1, name: "Ada", kpi_state: "red", total_point: 10 })];
    const text = widget(payload({ thisRows: reds, showNames: false }), "Needs attention")
      .textParagraph.text;
    expect(text).toContain("<b>Behind:</b> 1");
    expect(text).not.toContain("Ada");
  });

  it("uses the empty-state copy when nobody is red", () => {
    const text = widget(payload(), "Needs attention").textParagraph.text;
    expect(text).toContain("No red KPI this window.");
    expect(text).toContain("<b>Over-utilized:</b> 0");
  });

  it("counts over-utilized people without naming them", () => {
    const rows = [
      row({ user_id: 1, name: "Ada", utilization_status: "OVER_UTILIZED" }),
      row({ user_id: 2, name: "Budi", utilization_status: "OVER_UTILIZED" }),
    ];
    const text = widget(payload({ thisRows: rows }), "Needs attention").textParagraph.text;
    expect(text).toContain("<b>Over-utilized:</b> 2");
    expect(text).not.toContain("Ada");
  });

  it("shows the last sync in WIB, or never", () => {
    expect(widget(payload(), "Freshness").decoratedText.text).toBe("17 Aug 08:04 WIB");
    expect(widget(payload({ lastSyncAt: null }), "Freshness").decoratedText.text).toBe("never");
  });

  it("links the button to the dated Team Performance range", () => {
    const buttons = card(payload()).sections.at(-1)!.widgets[0] as unknown as {
      buttonList: { buttons: { onClick: { openLink: { url: string } } }[] };
    };
    expect(buttons.buttonList.buttons[0].onClick.openLink.url).toBe(
      "https://perf.example.com/performance?start_date=2026-08-11&end_date=2026-08-17"
    );
  });

  it("omits the button rather than inventing an origin", () => {
    const p = payload({ appOrigin: null });
    expect(JSON.stringify(p)).not.toContain("buttonList");
    expect(card(p).sections).toHaveLength(4);
  });

  it("spans months in the range label when the window crosses one", () => {
    const p = payload({
      window: { start: "2026-07-28", end: "2026-08-03", priorStart: "2026-07-21", priorEnd: "2026-07-27" },
    });
    expect(p.text).toContain("28 Jul–3 Aug");
  });
});

describe("maskGoogleChatWebhookUrl", () => {
  it("keeps the space id and redacts key/token", () => {
    expect(
      maskGoogleChatWebhookUrl(
        "https://chat.googleapis.com/v1/spaces/AAAA1sHo4Hs/messages?key=AIzaSySecret&token=abcdEFGHijkl"
      )
    ).toBe(
      "https://chat.googleapis.com/v1/spaces/AAAA1sHo4Hs/messages?key=…&token=…ijkl"
    );
  });

  it("returns null for an empty value", () => {
    expect(maskGoogleChatWebhookUrl("")).toBeNull();
    expect(maskGoogleChatWebhookUrl("   ")).toBeNull();
  });

  it("flags unexpected hosts without echoing the URL", () => {
    expect(maskGoogleChatWebhookUrl("https://attacker.example/hook")).toContain("unexpected host");
  });
});

describe("postGoogleChatWebhook", () => {
  const body = { text: "hi", cardsV2: [] };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refuses any host that is not Google Chat, without making a request", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const evil = await postGoogleChatWebhook("https://attacker.example.com/hook", body);
    expect(evil.ok).toBe(false);
    expect(evil.message).toContain("chat.googleapis.com");
    // Plain http is refused even on the right host.
    expect((await postGoogleChatWebhook("http://chat.googleapis.com/x", body)).ok).toBe(false);
    expect((await postGoogleChatWebhook("not a url", body)).ok).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("posts the payload as JSON and reports success", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => "" });
    vi.stubGlobal("fetch", fetchSpy);
    const res = await postGoogleChatWebhook("https://chat.googleapis.com/v1/spaces/x?key=k", body);
    expect(res).toEqual({ ok: true, status: 200, message: "Posted to Google Chat." });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toContain("chat.googleapis.com");
    expect(url).not.toContain("messageReplyOption");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual(body);
  });

  it("appends messageReplyOption and keeps thread on the body when threading", async () => {
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ name: "spaces/x/messages/1", thread: { name: "spaces/x/threads/t1" } }),
    });
    vi.stubGlobal("fetch", fetchSpy);
    const threaded = {
      text: "hi",
      cardsV2: [],
      thread: { threadKey: "project-status-daily-2026-08-17" },
    };
    const res = await postGoogleChatWebhook(
      "https://chat.googleapis.com/v1/spaces/x?key=k&token=t",
      threaded
    );
    expect(res.ok).toBe(true);
    expect(res.threadName).toBe("spaces/x/threads/t1");
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toContain("messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD");
    expect(JSON.parse(init.body)).toEqual(threaded);
  });

  it("surfaces the status and Chat's error body on failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 404,
        text: async () => '{"error":{"message":"Requested entity was not found."}}',
      })
    );
    const res = await postGoogleChatWebhook("https://chat.googleapis.com/v1/spaces/x?key=k", body);
    expect(res.ok).toBe(false);
    expect(res.status).toBe(404);
    expect(res.message).toContain("404");
    expect(res.message).toContain("Requested entity was not found.");
  });
});

describe("describeError", () => {
  it("appends the cause when it's an Error not already reflected in the message", () => {
    const cause = new Error("getaddrinfo ENOTFOUND chat.googleapis.com");
    const err = new Error("fetch failed", { cause });
    expect(describeError(err)).toBe("fetch failed: getaddrinfo ENOTFOUND chat.googleapis.com");
  });

  it("appends a string cause the same way", () => {
    const err = new Error("fetch failed", { cause: "ECONNRESET" });
    expect(describeError(err)).toBe("fetch failed: ECONNRESET");
  });

  it("doesn't duplicate the cause when the message already contains it", () => {
    const cause = new Error("boom");
    const err = new Error("Request failed: boom", { cause });
    expect(describeError(err)).toBe("Request failed: boom");
  });

  it("falls back to the message alone when there is no cause", () => {
    expect(describeError(new Error("plain failure"))).toBe("plain failure");
  });

  it("stringifies a non-Error throw", () => {
    expect(describeError("just a string")).toBe("just a string");
  });
});

describe("groupByProject", () => {
  it("groups by primary project, ranks by completed points, and carries prior week", () => {
    const groups = groupByProject(
      [
        row({ user_id: 1, name: "Ada", primary_project_key: "OPK", completed_point: 10, total_point: 20 }),
        row({ user_id: 2, name: "Budi", primary_project_key: "OPK", completed_point: 5, total_point: 5 }),
        row({ user_id: 3, name: "Citra", primary_project_key: "CSE", completed_point: 40, total_point: 50 }),
      ],
      [row({ user_id: 3, name: "Citra", primary_project_key: "CSE", completed_point: 30, total_point: 30 })]
    );
    expect(groups.map((g) => g.key)).toEqual(["CSE", "OPK"]);
    expect(groups[0]).toMatchObject({ people: 1, completed: 40, assigned: 50, priorCompleted: 30 });
    expect(groups[1]).toMatchObject({ people: 2, completed: 15, assigned: 25, priorCompleted: 0 });
  });

  it("separates unestimated people from people who are behind", () => {
    const [group] = groupByProject(
      [
        // Red because nothing was pointed — not the same failure as being behind.
        row({ user_id: 1, name: "Ada", primary_project_key: "DATA", kpi_state: "red", total_point: 0 }),
        row({
          user_id: 2,
          name: "Budi",
          primary_project_key: "DATA",
          kpi_state: "red",
          total_point: 20,
          completed_point: 2,
          completion_rate: 0.1,
        }),
      ],
      []
    );
    expect(group).toMatchObject({ unestimated: 1, behind: 1, redNames: ["Budi"] });
  });

  it("files people with no project under (no project)", () => {
    const groups = groupByProject([row({ user_id: 1, primary_project_key: null })], []);
    expect(groups[0].key).toBe("(no project)");
  });
});

describe("buildDigestPayload — per project", () => {
  const projectRows = [
    row({ user_id: 1, name: "Ada", primary_project_key: "OPK", kpi_state: "red", total_point: 20, completed_point: 2, completion_rate: 0.1 }),
    row({ user_id: 2, name: "Budi", primary_project_key: "OPK", total_point: 10, completed_point: 10 }),
    row({ user_id: 3, name: "Citra", primary_project_key: "CSE", total_point: 50, completed_point: 45 }),
  ];

  it("gives each project a line with points, people, and who is behind", () => {
    const p = payload({ thisRows: projectRows, priorRows: [] });
    const byProject = card(p).sections.find((s) => s.header === "By project")!;
    const lines = byProject.widgets.map(
      (w) => (w as unknown as { decoratedText: { topLabel: string; text: string } }).decoratedText
    );
    expect(lines.map((l) => l.topLabel)).toEqual(["CSE", "OPK"]);
    expect(lines[1].text).toContain("12/30 pts (40%)");
    expect(lines[1].text).toContain("2 people");
    expect(lines[1].text).toContain("1 behind");
    expect(lines[1].text).toContain("Ada");
    expect(lines[0].text).not.toContain("behind");
  });

  it("hides per-project names when show_attention_summary is off", () => {
    const p = payload({ thisRows: projectRows, priorRows: [], showNames: false });
    const byProject = card(p).sections.find((s) => s.header === "By project")!;
    expect(JSON.stringify(byProject)).toContain("1 behind");
    expect(JSON.stringify(byProject)).not.toContain("Ada");
  });

  it("caps the project list and totals the remainder", () => {
    const many = Array.from({ length: 11 }, (_, i) =>
      row({
        user_id: i + 1,
        name: `P${i}`,
        primary_project_key: `PRJ${String(i).padStart(2, "0")}`,
        total_point: 100 - i,
        completed_point: 100 - i,
      })
    );
    const byProject = card(payload({ thisRows: many, priorRows: [] })).sections.find(
      (s) => s.header === "By project"
    )!;
    expect(byProject.widgets).toHaveLength(9); // 8 projects + the remainder line
    const last = byProject.widgets.at(-1) as unknown as { textParagraph: { text: string } };
    expect(last.textParagraph.text).toBe("and 3 more projects · 273 pts completed");
  });

  it("respects a configured project cap instead of the hardcoded default", () => {
    const many = Array.from({ length: 5 }, (_, i) =>
      row({
        user_id: i + 1,
        name: `P${i}`,
        primary_project_key: `PRJ${String(i).padStart(2, "0")}`,
        total_point: 100 - i,
        completed_point: 100 - i,
      })
    );
    const byProject = card(
      payload({ thisRows: many, priorRows: [], projectCap: 2 })
    ).sections.find((s) => s.header === "By project")!;
    expect(byProject.widgets).toHaveLength(3); // 2 projects + the remainder line
  });

  it("respects a configured project-name cap instead of the hardcoded default", () => {
    const rows = ["Ada", "Budi", "Citra"].map((name, i) =>
      row({
        user_id: i + 1,
        name,
        primary_project_key: "OPK",
        kpi_state: "red",
        total_point: 20,
        completed_point: 1,
        completion_rate: i / 10,
      })
    );
    const p = payload({ thisRows: rows, priorRows: [], projectNameCap: 1 });
    const line = widget(p, "By project").decoratedText.text;
    expect(line).toContain("Ada");
    expect(line).toContain("+2");
    expect(line).not.toContain("Budi");
  });

  it("reports unestimated people separately from behind, everywhere", () => {
    const rows = [
      row({ user_id: 1, name: "Ada", primary_project_key: "DATA", kpi_state: "red", total_point: 0 }),
      row({ user_id: 2, name: "Budi", primary_project_key: "DATA", kpi_state: "red", total_point: 20, completed_point: 1, completion_rate: 0.05 }),
    ];
    const p = payload({ thisRows: rows, priorRows: [] });
    expect(p.text).toBe("Weekly digest · 1 behind · 1 unestimated · n/a vs prior · 11–17 Aug");
    const attention = widget(p, "Needs attention").textParagraph.text;
    expect(attention).toContain("<b>Behind (1):</b> Budi");
    expect(attention).toContain("<b>No estimate:</b> 1");
    expect(widget(p, "All projects").decoratedText).toBeDefined();
  });
});

describe("sendDigestNow — leave", () => {
  const ALICE = testJiraUser({ id: 1, name: "Alice" });
  const leave = new Map([[1, ["2026-08-20"]]]);

  beforeEach(() => {
    getSetting.mockReset();
    setSetting.mockReset();
    recordDigestSend.mockReset();
    getPerfConfig.mockReset();
    loadJiraUsers.mockReset();
    loadIssuesCached.mockReset();
    loadRosterContext.mockReset();
    loadLeaveDatesByUserId.mockReset();
    buildTeamRows.mockReset();

    recordDigestSend.mockImplementation(
      async (_kind: string, _period: string | null, _startedAt: Date, log: unknown) => log
    );

    getSetting.mockImplementation(async (key: string) => {
      if (key === "performance.digest.webhook_url") {
        return "https://chat.googleapis.com/v1/spaces/x/messages?key=k&token=t";
      }
      return null;
    });
    setSetting.mockResolvedValue(undefined);
    getPerfConfig.mockResolvedValue(testCfg({ showAttentionSummary: false }));
    loadJiraUsers.mockResolvedValue([ALICE]);
    loadRosterContext.mockResolvedValue(testRoster({ 1: "Backend" }));
    loadIssuesCached.mockResolvedValue({
      value: { issues: [], mode: "jira_table_history", latestCreatedDate: null },
    });
    loadLeaveDatesByUserId.mockResolvedValue(leave);
    buildTeamRows.mockReturnValue([testRow()]);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => "" })
    );
  });

  it("passes loaded leave dates into buildTeamRows for the digest window", async () => {
    const log = await sendDigestNow("manual");
    expect(log.ok).toBe(true);
    expect(loadLeaveDatesByUserId).toHaveBeenCalledWith([1]);
    expect(buildTeamRows).toHaveBeenCalledWith(
      expect.objectContaining({ leaveDatesByUserId: leave })
    );
  });

  it("loads Jira users, roster, and leave once for both windows, not once per window", async () => {
    const log = await sendDigestNow("manual");
    expect(log.ok).toBe(true);
    expect(loadJiraUsers).toHaveBeenCalledTimes(1);
    expect(loadRosterContext).toHaveBeenCalledTimes(1);
    expect(loadLeaveDatesByUserId).toHaveBeenCalledTimes(1);
    // loadIssuesCached is window-dependent — it still runs once per window.
    expect(loadIssuesCached).toHaveBeenCalledTimes(2);
  });
});
