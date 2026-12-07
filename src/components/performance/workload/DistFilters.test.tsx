import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DistFilters, { MultiSelect, toggleValue, type FilterDef } from "./DistFilters";
import { FILTER_KEYS, type FilterKey } from "./distShared";
import { buildFilterQuery, parseFilters } from "@/lib/workload/params";

const empty = () => Object.fromEntries(FILTER_KEYS.map((k) => [k, []])) as unknown as Record<FilterKey, string[]>;
const noop = () => {};

describe("DistFilters", () => {
  it("renders an option whose value contains a comma as one selectable, checked option", () => {
    const defs: FilterDef[] = [{ key: "squad", label: "Squad", options: [{ value: "Core, Platform", label: "Core, Platform" }, { value: "Growth", label: "Growth" }] }];
    const html = renderToStaticMarkup(<DistFilters defs={defs} values={{ ...empty(), squad: ["Core, Platform"] }} start="" end="" onFilter={noop} onPeriod={noop} onReset={noop} />);
    expect(html).toContain("Squad (1)");
    expect(html.match(/checked=""/g)).toHaveLength(1);
    expect(html).toContain("Core, Platform");
  });
  it("shows no count and an empty message without options", () => {
    const html = renderToStaticMarkup(<MultiSelect label="Project" options={[]} selected={[]} onChange={noop} />);
    expect(html).toContain("No options");
    expect(html).not.toContain("Project (");
  });
});

describe("filter selection serialisation", () => {
  it("toggles values without splitting on commas", () => {
    expect(toggleValue([], "A, B")).toEqual(["A, B"]);
    expect(toggleValue(["A, B", "C"], "A, B")).toEqual(["C"]);
  });
  it("a toggled comma value round-trips through the query string to the API parser", () => {
    const selected = toggleValue(toggleValue([], "Core, Platform"), "Growth");
    expect(parseFilters(new URLSearchParams(buildFilterQuery({ squad: selected }))).squad).toEqual(["Core, Platform", "Growth"]);
  });
});
