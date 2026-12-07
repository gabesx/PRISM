import { describe, expect, it } from "vitest";
import { isAtlassianSiteUrl, jiraBrowseUrl } from "./atlassianUrl";

describe("isAtlassianSiteUrl", () => {
  it("accepts a cloud site", () => {
    expect(isAtlassianSiteUrl("https://allofresh.atlassian.net")).toBe(true);
  });

  it.each([
    "http://allofresh.atlassian.net",
    "https://atlassian.net",
    "https://evil.example",
    "https://allofresh.atlassian.net.evil.example",
    "https://evil.example/.atlassian.net",
    "https://user:pw@allofresh.atlassian.net",
    "https://allofresh.atlassian.net:8443",
    "https://127.0.0.1",
    "https://169.254.169.254/latest/meta-data",
    "not a url",
    "",
  ])("rejects %s", (url) => {
    expect(isAtlassianSiteUrl(url)).toBe(false);
  });
});

describe("jiraBrowseUrl", () => {
  it("links an issue on a cloud site, tolerating a trailing slash and a lower-case key", () => {
    expect(jiraBrowseUrl("https://acme.atlassian.net", "CSE-83")).toBe("https://acme.atlassian.net/browse/CSE-83");
    expect(jiraBrowseUrl("https://acme.atlassian.net/", "cse-83")).toBe("https://acme.atlassian.net/browse/CSE-83");
  });

  it("returns null for anything that is not a real site or a real key, so no link is built", () => {
    expect(jiraBrowseUrl("http://acme.atlassian.net", "CSE-83")).toBeNull();
    expect(jiraBrowseUrl("https://evil.example.com", "CSE-83")).toBeNull();
    expect(jiraBrowseUrl("https://acme.atlassian.net.evil.com", "CSE-83")).toBeNull();
    expect(jiraBrowseUrl("", "CSE-83")).toBeNull();
    expect(jiraBrowseUrl(null, "CSE-83")).toBeNull();
    for (const key of ["", "CSE", "83", "CSE-", "CSE-83/../x", "javascript:alert(1)", "CSE-83 "+"x"]) {
      expect(jiraBrowseUrl("https://acme.atlassian.net", key), key).toBeNull();
    }
  });
});
