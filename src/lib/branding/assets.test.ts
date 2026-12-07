import { describe, expect, it } from "vitest";
import { BRAND_ASSET_KINDS, BRAND_ASSET_RULES, validateBrandAsset } from "./assets";
import { makeIco, makeJpeg, makePng, makeWebp } from "./testImages";

const ok = (r: ReturnType<typeof validateBrandAsset>) => {
  expect(r.ok, r.ok ? "" : r.message).toBe(true);
  return r as Extract<typeof r, { ok: true }>;
};
const bad = (r: ReturnType<typeof validateBrandAsset>, re: RegExp) => {
  expect(r.ok).toBe(false);
  expect(r.ok ? "" : r.message).toMatch(re);
};

describe("validateBrandAsset — accepts real raster images", () => {
  it("PNG, JPEG and WebP logos, reporting their true dimensions and a content hash", () => {
    const png = ok(validateBrandAsset("logo_light", makePng(200, 80), "image/png"));
    expect(png).toMatchObject({ mime: "image/png", width: 200, height: 80 });
    expect(png.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ok(validateBrandAsset("logo_dark", makeJpeg(300, 100), "image/jpeg"))).toMatchObject({ mime: "image/jpeg", width: 300, height: 100 });
    expect(ok(validateBrandAsset("logo_light", makeWebp(120, 60), "image/webp"))).toMatchObject({ mime: "image/webp", width: 120, height: 60 });
  });

  it("a square PNG or ICO favicon, and a large background", () => {
    expect(ok(validateBrandAsset("favicon", makePng(32, 32), "image/png")).width).toBe(32);
    expect(ok(validateBrandAsset("favicon", makeIco(32), "image/x-icon")).mime).toBe("image/x-icon");
    expect(ok(validateBrandAsset("favicon", makeIco(32), "image/vnd.microsoft.icon")).mime).toBe("image/x-icon");
    expect(ok(validateBrandAsset("login_background", makeJpeg(1920, 1080), "image/jpeg")).width).toBe(1920);
  });

  it("tolerates a MIME parameter and different case on the declared type", () => {
    ok(validateBrandAsset("logo_light", makePng(64, 64), "IMAGE/PNG; charset=binary"));
  });
});

describe("validateBrandAsset — refuses what is not a safe raster image", () => {
  it("SVG, whatever it is called", () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><script>alert(1)</script></svg>');
    bad(validateBrandAsset("logo_light", svg, "image/svg+xml"), /not a supported image/);
    bad(validateBrandAsset("logo_light", svg, "image/png"), /not a supported image/);
  });

  it("HTML, scripts and other text renamed or declared as an image", () => {
    for (const body of ["<!doctype html><script>alert(1)</script>", "GIF89a...", "#!/bin/sh\nrm -rf /", "PK\u0003\u0004zipfile"]) {
      bad(validateBrandAsset("logo_light", Buffer.from(body), "image/png"), /not a supported image/);
    }
  });

  it("empty and tiny files", () => {
    bad(validateBrandAsset("logo_light", Buffer.alloc(0), "image/png"), /empty/);
    bad(validateBrandAsset("logo_light", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), "image/png"), /damaged|truncated/);
  });

  it("a declared type that disagrees with the file's real signature", () => {
    bad(validateBrandAsset("logo_light", makePng(64, 64), "image/jpeg"), /does not match/);
    bad(validateBrandAsset("logo_light", makeJpeg(64, 64), "image/png"), /does not match/);
    bad(validateBrandAsset("logo_light", makePng(64, 64), ""), /does not match/);
    bad(validateBrandAsset("logo_light", makePng(64, 64), "text/html"), /does not match/);
  });

  it("formats not allowed for that kind", () => {
    bad(validateBrandAsset("logo_light", makeIco(32), "image/x-icon"), /not allowed here/);
    bad(validateBrandAsset("login_background", makeIco(32), "image/x-icon"), /not allowed here/);
    bad(validateBrandAsset("favicon", makeJpeg(32, 32), "image/jpeg"), /not allowed here/);
    bad(validateBrandAsset("favicon", makeWebp(32, 32), "image/webp"), /not allowed here/);
  });

  it("a PNG with data smuggled after the end, a bad checksum, or animation", () => {
    bad(validateBrandAsset("logo_light", makePng(64, 64, { trailing: Buffer.from("<script>alert(1)</script>") }), "image/png"), /extra data/);
    bad(validateBrandAsset("logo_light", makePng(64, 64, { badCrc: true }), "image/png"), /checksum/);
    bad(validateBrandAsset("logo_light", makePng(64, 64, { animated: true }), "image/png"), /Animated/);
    bad(validateBrandAsset("logo_light", makeWebp(64, 64, { animated: true }), "image/webp"), /Animated/);
  });

  it("truncated files", () => {
    const png = makePng(64, 64);
    bad(validateBrandAsset("logo_light", png.subarray(0, png.length - 20), "image/png"), /truncated|damaged/);
    bad(validateBrandAsset("logo_light", makeJpeg(64, 64, { truncate: true }), "image/jpeg"), /truncated/);
    const webp = makeWebp(64, 64);
    bad(validateBrandAsset("logo_light", webp.subarray(0, webp.length - 3), "image/webp"), /truncated/);
  });

  it("a polyglot: a valid image header followed by markup", () => {
    bad(validateBrandAsset("logo_light", Buffer.concat([makeJpeg(64, 64), Buffer.from("<script>alert(1)</script>")]), "image/jpeg"), /extra data|truncated/);
    bad(validateBrandAsset("logo_light", Buffer.concat([makeWebp(64, 64), Buffer.from("<html>")]), "image/webp"), /truncated|extra/);
  });

  it("a damaged icon (entry pointing outside the file)", () => {
    const ico = makeIco(32);
    ico.writeUInt32LE(0x7fffffff, 6 + 12); // image offset far beyond the file
    bad(validateBrandAsset("favicon", ico, "image/x-icon"), /damaged/);
  });
});

describe("validateBrandAsset — size and dimension limits", () => {
  it("rejects a file over the kind's byte limit, before looking inside it", () => {
    for (const kind of BRAND_ASSET_KINDS) {
      const big = Buffer.alloc(BRAND_ASSET_RULES[kind].maxBytes + 1, 1);
      bad(validateBrandAsset(kind, big, "image/png"), /the limit is/);
    }
  });

  it("enforces per-kind dimension ranges", () => {
    bad(validateBrandAsset("logo_light", makePng(8, 8), "image/png"), /at least 16px/);
    bad(validateBrandAsset("logo_light", makeJpeg(3000, 100), "image/jpeg"), /at most 2048px/);
    bad(validateBrandAsset("favicon", makePng(600, 600), "image/png"), /at most 512px/);
    bad(validateBrandAsset("login_background", makePng(200, 200), "image/png"), /at least 320px/);
    bad(validateBrandAsset("login_background", makeJpeg(5000, 3000), "image/jpeg"), /at most 4096px/);
  });

  it("requires a square favicon", () => {
    bad(validateBrandAsset("favicon", makePng(32, 64), "image/png"), /square/);
  });

  it("refuses a small file that declares an enormous bitmap (decompression bomb)", () => {
    // 4096 x 4096 = 16.7 M pixels: inside the per-side limit, over the pixel budget
    bad(validateBrandAsset("login_background", makeJpeg(4096, 4096), "image/jpeg"), /dimensions are not acceptable/);
  });
});

describe("validateBrandAsset — size limit override", () => {
  it("maxBytes replaces the kind's built-in limit and nothing else", () => {
    const png = makePng(200, 200, { trailing: undefined });
    const big = Buffer.concat([png]); // small file: limit checks are exercised with tiny limits
    bad(validateBrandAsset("login_mascot", big, "image/png", 10), /limit is 0 KB|limit is 0.0097/);
    ok(validateBrandAsset("login_mascot", big, "image/png", 5 * 1024 * 1024));
    bad(validateBrandAsset("login_mascot", Buffer.from("<svg/>"), "image/png", 5 * 1024 * 1024), /not a supported image/); // signature checks still apply
  });
});

describe("validateBrandAsset — animated mascot hint", () => {
  it("tells the administrator what to upload instead, for the mascot only", () => {
    bad(validateBrandAsset("login_mascot", makeWebp(256, 256, { animated: true }), "image/webp"), /Animated images are not allowed\. To animate the mascot, upload a static sprite sheet/);
    bad(validateBrandAsset("logo_light", makeWebp(256, 256, { animated: true }), "image/webp"), /^Logo \(light\): Animated images are not allowed\.$/);
  });
});
