import { describe, expect, it } from "vitest";
import { domainAllowed } from "./registration";

describe("domainAllowed (the domain policy for a new account)", () => {
  const allowed = ["allofresh.id"];
  it("accepts an address whose domain and signed hosted-domain claim both equal an allowed domain", () => {
    expect(domainAllowed("rina@allofresh.id", "allofresh.id", allowed)).toBe("allofresh.id");
    expect(domainAllowed("Rina@AlloFresh.ID", "ALLOFRESH.ID", allowed)).toBe("allofresh.id");
  });
  it("never accepts a mere suffix or a look-alike domain", () => {
    for (const email of ["x@evilallofresh.id", "x@allofresh.id.evil.com", "x@sub.allofresh.id", "x@allofresh.id@evil.com", "allofresh.id"]) {
      expect(domainAllowed(email, "allofresh.id", allowed), email).toBeNull();
    }
  });
  it("needs the hosted-domain claim: a consumer Google account holding a company address is refused", () => {
    expect(domainAllowed("rina@allofresh.id", null, allowed)).toBeNull();
  });
  it("refuses when the hosted domain and the address disagree", () => {
    expect(domainAllowed("rina@allofresh.id", "other.com", allowed)).toBeNull();
  });
  it("lets an address listed by name register from outside the domains, without hd, but only that exact address", () => {
    expect(domainAllowed("Pat@Gmail.com", null, allowed, ["pat@gmail.com"])).toBe("gmail.com");
    expect(domainAllowed("other@gmail.com", null, allowed, ["pat@gmail.com"])).toBeNull();
    expect(domainAllowed("pat@gmail.com", null, [], ["pat@gmail.com"])).toBe("gmail.com"); // accounts only, no domains
  });
  it("does not let a listed address at an allowed domain skip the hosted-domain rule", () => {
    expect(domainAllowed("rina@allofresh.id", null, allowed, ["rina@allofresh.id"])).toBeNull();
  });
  it("fails closed on an empty allow-list", () => {
    expect(domainAllowed("rina@allofresh.id", "allofresh.id", [])).toBeNull();
  });
});
