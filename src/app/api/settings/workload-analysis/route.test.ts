import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { testUser } from "@/lib/performance/test-fixtures";
import { createPrismaMock } from "@/test/harness";

const db = createPrismaMock();
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
const getSetting = vi.fn();
const setSetting = vi.fn();
vi.mock("@/lib/settings", () => ({
  getSetting: (...a: unknown[]) => getSetting(...a),
  setSetting: (...a: unknown[]) => setSetting(...a),
}));

const currentUser = vi.fn();
// requirePermission calls getCurrentUser inside the real module, so mock it directly.
vi.mock("@/lib/auth", async () => {
  const { hasPermission } = await import("@/lib/permissions");
  return {
    requirePermission: async (permission: string) => {
      const user = await currentUser();
      return user && hasPermission(user, permission) ? user : null;
    },
  };
});

const { GET, PUT } = await import("./route");

const put = (body: unknown) =>
  PUT(new NextRequest("http://localhost/api/settings/workload-analysis", { method: "PUT", body: JSON.stringify(body) }));

beforeEach(() => {
  db.reset();
  db.on("auditLog.create", {});
  getSetting.mockReset();
  getSetting.mockResolvedValue(undefined);
  setSetting.mockReset();
  currentUser.mockReset();
  currentUser.mockResolvedValue(testUser({ role: "admin" }));
});

describe("/api/settings/workload-analysis", () => {
  it("is admin-only", async () => {
    currentUser.mockResolvedValue(testUser({ role: "manager" }));
    expect((await GET()).status).toBe(403);
    expect((await put({ template: {} })).status).toBe(403);
    expect(setSetting).not.toHaveBeenCalled();
  });

  it("returns the template and the defaults", async () => {
    const body = await (await GET()).json();
    expect(body.template.workHoursPerMonth).toBe(176);
    expect(body.template.hoursPerStoryPoint).toBe(1);
    expect(body.defaults.sections).toHaveLength(7);
  });

  it("saves earlier-year story-point scales, cleaned and sorted", async () => {
    const res = await put({ template: { storyPointEras: [{ throughYear: 2024, hours: 5 }, { throughYear: 1800, hours: 2 }] } });
    expect(res.status).toBe(200);
    expect(setSetting.mock.calls[0][1].storyPointEras).toEqual([{ throughYear: 2024, hours: 5 }]);
    expect((await res.json()).template.storyPointEras).toEqual([{ throughYear: 2024, hours: 5 }]);
  });

  it("saves a sanitized template and audits it", async () => {
    const res = await put({ template: { workHoursPerMonth: 9999, hoursPerStoryPoint: 0.8, sections: [{ id: "daily", rows: 3, frequency: 20 }] } });
    expect(res.status).toBe(200);
    const saved = setSetting.mock.calls[0][1];
    expect(saved.workHoursPerMonth).toBe(744);
    expect(saved.hoursPerStoryPoint).toBe(0.8);
    expect(saved.sections.find((s: { id: string }) => s.id === "daily")).toMatchObject({ rows: 3, frequency: 20 });
    expect(db.callKeys()).toContain("auditLog.create");
  });
});

describe("standard recurring items", () => {
  it("saves cleaned standard items and returns them", async () => {
    const res = await put({
      template: {
        standardItems: [
          { id: "one-on-one", sectionId: "monthly", text: " 1-on-1 ", hour: 1 },
          { id: "x", sectionId: "project", text: "nope", hour: 1 },
          { id: "y", sectionId: "year", text: "", hour: 1 },
        ],
      },
    });
    expect(res.status).toBe(200);
    expect(setSetting.mock.calls.at(-1)![1].standardItems).toEqual([
      { id: "one-on-one", sectionId: "monthly", text: "1-on-1", hour: 1, remark: "" },
    ]);
  });
});
