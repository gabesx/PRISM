import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import PageError from "@/components/prism/PageError";
import Loading from "./(prism)/prism/loading";

const root = new URL(".", import.meta.url).pathname;
const files = (dir: string, name: RegExp): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p, name) : name.test(n) ? [p] : []; });

describe("error and loading pages", () => {
  // Next's `reset` draws the failed page again WITHOUT asking the server for its data, so "Try again" could never recover from a failed load.
  it.each(files(root, /^(global-)?error\.tsx$/).map((f) => [f.slice(root.length), f]))("%s retries with `retry`, not `reset`", (_n, f) => {
    const text = readFileSync(f, "utf8");
    expect(text).toMatch(/\bretry\b/);
    expect(text).not.toMatch(/\{\s*(error,\s*)?reset\b/);
  });
  it("Try again calls retry", () => {
    const retry = vi.fn();
    const button = (PageError({ title: "T", retry }).props.children as ReactElement<{ onClick: () => void }>[]).find((c) => c.type === "button")!;
    button.props.onClick();
    expect(retry).toHaveBeenCalledOnce();
  });
  it("covers a failing layout, a failing root layout, settings and pages that do not exist", () => {
    for (const f of ["error.tsx", "global-error.tsx", "not-found.tsx", "(prism)/prism/not-found.tsx", "(prism)/prism/error.tsx", "(authenticated)/settings/error.tsx"]) expect(existsSync(join(root, f)), f).toBe(true);
  });
  it("the shared /prism ones also wrap GitHub Docs, so they do not speak of pull requests", () => {
    expect(renderToStaticMarkup(<Loading />)).not.toMatch(/pull request/i);
    expect(readFileSync(join(root, "(prism)/prism/error.tsx"), "utf8")).not.toMatch(/pull request/i);
  });
});
