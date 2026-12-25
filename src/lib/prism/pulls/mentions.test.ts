import { describe, expect, it } from "vitest";
import { activeMention, filterPeople, findMentions, markMentions, mentionedPeople } from "./mentions";

const ann = { id: 1, name: "Ann" };
const annLee = { id: 2, name: "Ann Lee" };
const rina = { id: 3, name: "Rina Putri" };
const emile = { id: 4, name: "Emile Francois" };
const people = [ann, annLee, rina, emile];
const ids = (t: string, p = people) => mentionedPeople(t, p).map((x) => x.id);

describe("findMentions", () => {
  it("finds @Name, case-insensitive, with names that have spaces", () => {
    expect(ids("hi @rina putri, and @EMILE FRANCOIS please look")).toEqual([3, 4]);
  });
  it("the longest name wins, so '@Ann Lee' is Ann Lee and not Ann; '@Ann' alone is Ann", () => {
    expect(ids("@Ann Lee can you check")).toEqual([2]);
    expect(ids("@Ann can you check")).toEqual([1]);
    expect(ids("@Ann and @Ann Lee")).toEqual([1, 2]);
  });
  it("needs a word boundary on both sides: not inside a word, an email, or a longer name", () => {
    expect(ids("mail me at x@Ann.com")).toEqual([]);
    expect(ids("foo@Rina Putri")).toEqual([]);
    expect(ids("@Annabel is not Ann")).toEqual([]);
    expect(ids("@Rina Putris")).toEqual([]);
    expect(ids("(@Ann), @Ann.")).toEqual([1]);
  });
  it("a name two people share is not mentionable: nobody is guessed", () => {
    expect(ids("@Sam hello", [{ id: 7, name: "Sam" }, { id: 8, name: "sam" }])).toEqual([]);
  });
  it("lists each person once, in order of first mention, and ignores a stray @", () => {
    expect(ids("@Rina Putri @Ann @Rina Putri @ @@ end@")).toEqual([3, 1]);
  });
  it("handles empty input, no people, and names with regex characters safely", () => {
    expect(findMentions("", people)).toEqual([]);
    expect(findMentions("@Ann", [])).toEqual([]);
    expect(ids("@J.R. (Dev) hi", [{ id: 9, name: "J.R. (Dev)" }])).toEqual([9]);
    expect(ids("@JxRx", [{ id: 9, name: "J.R." }])).toEqual([]);
  });
});

describe("markMentions", () => {
  it("bolds only real mentions and leaves the rest, including case, alone", () => {
    expect(markMentions("hi @rina putri and @nobody, x@Ann.com", people)).toBe("hi **@rina putri** and @nobody, x@Ann.com");
  });
  it("returns the text unchanged when nobody is mentioned", () => {
    expect(markMentions("plain", people)).toBe("plain");
  });
});

describe("activeMention (the picker)", () => {
  it("reads what is being typed after the @ at the caret", () => {
    expect(activeMention("hello @ri", 9)).toEqual({ start: 6, query: "ri" });
    expect(activeMention("@", 1)).toEqual({ start: 0, query: "" });
    expect(activeMention("hi @Rina Pu", 11)).toEqual({ start: 3, query: "Rina Pu" });
  });
  it("is not active in an email, after a newline in the query, with a second @, or when the query is too long", () => {
    expect(activeMention("me@ri", 5)).toBeNull();
    expect(activeMention("@ri\nnext", 8)).toBeNull();
    expect(activeMention("@a @b", 5)?.query).toBe("b");
    expect(activeMention(`@${"x".repeat(41)}`, 42)).toBeNull();
    expect(activeMention("no at here", 5)).toBeNull();
  });
});

describe("filterPeople", () => {
  it("prefers names that start with the query, then any word, shortest first, limited", () => {
    expect(filterPeople(people, "ann").map((p) => p.id)).toEqual([1, 2]);
    expect(filterPeople(people, "fran").map((p) => p.id)).toEqual([4]);
    expect(filterPeople(people, "").length).toBe(4);
    expect(filterPeople(people, "", 2)).toHaveLength(2);
    expect(filterPeople(people, "zzz")).toEqual([]);
  });
});

describe("letters whose lower case is longer", () => {
  it("still finds a mention after one, at the right place, and a name that has one", () => {
    const t = "\u0130\u0130 hi @Ann ok";
    expect(findMentions(t, people).map((s) => t.slice(s.start, s.end))).toEqual(["@Ann"]);
    expect(markMentions("\u0130 @Ann", people)).toBe("\u0130 **@Ann**");
    expect(ids("@\u0130rem!", [{ id: 9, name: "\u0130rem" }])).toEqual([9]);
  });
});
