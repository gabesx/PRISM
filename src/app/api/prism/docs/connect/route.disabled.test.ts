import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prism/gate", () => ({ prismGate: async () => ({ ok: true, user: { id: 1 } }) }));
vi.mock("@/lib/prism/flags", () => ({ docsLinkingEnabled: async () => false }));
const scope = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prism/docs/service", () => ({ docsScope: scope }));
import { NextRequest } from "next/server";
import { GET } from "./route";

describe("GET /api/prism/docs/connect while linking is switched off", () => {
  it("sends the person back to My account with a fixed code and never starts an authorization", async () => {
    const res = await GET(new NextRequest("https://performance.example/api/prism/docs/connect?next=/prism/docs"));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location") ?? "");
    expect(loc.origin + loc.pathname).toBe("https://performance.example/settings/account");
    expect(loc.searchParams.get("connect_error")).toBe("disabled");
    expect(loc.host).not.toContain("github.com");
    expect(scope).not.toHaveBeenCalled();
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});
