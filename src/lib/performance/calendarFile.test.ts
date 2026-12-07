import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { CalendarFileError, likelyOwnCalendar, readCalendarFile, unzipEntries } from "./calendarFile";

const enc = (s: string) => new TextEncoder().encode(s);

type ZipEntry = { name: string; data: Uint8Array; method?: 0 | 8; flags?: number };

/** A minimal .zip writer for the tests (CRC left 0: our reader does not check it). */
function makeZip(entries: ZipEntry[]): ArrayBuffer {
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  const push = (b: Uint8Array) => (chunks.push(b), (offset += b.length));
  for (const e of entries) {
    const method = e.method ?? 8;
    const body = method === 8 ? new Uint8Array(deflateRawSync(e.data)) : e.data;
    const name = enc(e.name);
    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(6, e.flags ?? 0, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, e.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    const at = offset;
    push(local);
    push(body);
    const cd = new Uint8Array(46 + name.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(8, e.flags ?? 0, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, e.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, at, true);
    cd.set(name, 46);
    central.push(cd);
  }
  const cdStart = offset;
  central.forEach(push);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, offset - cdStart, true);
  ev.setUint32(16, cdStart, true);
  push(eocd);
  const out = new Uint8Array(offset);
  let p = 0;
  for (const c of chunks) {
    out.set(c, p);
    p += c.length;
  }
  return out.buffer;
}

const ics = (name: string, events = 2) =>
  ["BEGIN:VCALENDAR", `X-WR-CALNAME:${name}`, ...Array.from({ length: events }, () => "BEGIN:VEVENT\r\nSUMMARY:x\r\nEND:VEVENT"), "END:VCALENDAR"].join("\r\n");

const file = (buf: ArrayBuffer | string, name = "x") => Object.assign(new Blob([buf]), { name });

describe("unzipEntries", () => {
  it("reads stored and deflated entries, folders skipped", async () => {
    const zip = makeZip([
      { name: "cal/", data: new Uint8Array(0), method: 0 },
      { name: "cal/a.ics", data: enc(ics("a@x.id")), method: 8 },
      { name: "cal/b.ics", data: enc(ics("b")), method: 0 },
    ]);
    const out = await unzipEntries(zip);
    expect(out.map((e) => e.name)).toEqual(["cal/a.ics", "cal/b.ics"]);
    expect(new TextDecoder().decode(out[0].data)).toContain("X-WR-CALNAME:a@x.id");
    expect(new TextDecoder().decode(out[1].data)).toContain("X-WR-CALNAME:b");
  });

  it("ignores non-calendar files, macOS junk and dotfiles", async () => {
    const zip = makeZip([
      { name: "readme.txt", data: enc("hi") },
      { name: "__MACOSX/._a.ics", data: enc("junk") },
      { name: ".hidden.ics", data: enc("junk") },
      { name: "a.ICS", data: enc(ics("a")) },
    ]);
    expect((await unzipEntries(zip)).map((e) => e.name)).toEqual(["a.ICS"]);
  });

  it("rejects non-zips, encrypted entries and unknown compression with a clear message", async () => {
    await expect(unzipEntries(enc("not a zip at all, just text").buffer as ArrayBuffer)).rejects.toThrow(/not a valid \.zip/);
    await expect(unzipEntries(makeZip([{ name: "a.ics", data: enc(ics("a")), flags: 1 }]))).rejects.toThrow(/Password-protected/);
    const odd = makeZip([{ name: "a.ics", data: enc(ics("a")), method: 0 }]);
    const v = new DataView(odd);
    // flip the central directory's method to 12 (bzip2), which we do not support
    for (let i = 0; i < odd.byteLength - 4; i++) if (v.getUint32(i, true) === 0x02014b50) v.setUint16(i + 10, 12, true);
    await expect(unzipEntries(odd)).rejects.toThrow(/Unsupported compression/);
  });

  it("refuses an archive with too many files", async () => {
    const zip = makeZip(Array.from({ length: 201 }, (_, i) => ({ name: `f${i}.ics`, data: enc(ics("a")), method: 0 as const })));
    await expect(unzipEntries(zip)).rejects.toBeInstanceOf(CalendarFileError);
  });
});

describe("readCalendarFile", () => {
  it("reads a plain .ics, with its calendar name and event count", async () => {
    const [entry] = await readCalendarFile(file(ics("abdul.aziz@allofresh.id", 3), "export.ics"));
    expect(entry).toMatchObject({ name: "export.ics", calendarName: "abdul.aziz@allofresh.id", events: 3 });
  });

  it("reads every calendar in a Google-style zip, using the file's own name inside", async () => {
    const zip = makeZip([
      { name: "abdul.aziz@allofresh.id.ical/abdul.aziz@allofresh.id.ics", data: enc(ics("abdul.aziz@allofresh.id", 5)) },
      { name: "abdul.aziz@allofresh.id.ical/Holidays.ics", data: enc(ics("Jadwal Cuti", 9)) },
    ]);
    const entries = await readCalendarFile(file(zip, "takeout.zip"));
    expect(entries.map((e) => [e.name, e.calendarName, e.events])).toEqual([
      ["abdul.aziz@allofresh.id.ics", "abdul.aziz@allofresh.id", 5],
      ["Holidays.ics", "Jadwal Cuti", 9],
    ]);
  });

  it("recognises a zip by its content even without a .zip name", async () => {
    const entries = await readCalendarFile(file(makeZip([{ name: "a.ics", data: enc(ics("a")) }]), "download"));
    expect(entries).toHaveLength(1);
  });

  it("explains what is wrong with a file that is not a calendar", async () => {
    await expect(readCalendarFile(file("hello"))).rejects.toThrow(/not a calendar/);
    await expect(readCalendarFile(file(makeZip([{ name: "notes.txt", data: enc("x") }])))).rejects.toThrow(/no calendar/i);
    await expect(readCalendarFile(file(makeZip([{ name: "a.ics", data: enc("not a calendar") }])))).rejects.toThrow(/no calendar/i);
  });
});

describe("likelyOwnCalendar", () => {
  const e = (calendarName: string | null, events: number) => ({ name: "x", calendarName, text: "", events });
  it("prefers the calendar named like an email address, whatever its size", () => {
    expect(likelyOwnCalendar([e("Jadwal Cuti", 900), e("abdul@x.id", 50)])).toBe(1);
  });
  it("among several personal ones takes the busiest, and with none falls back to the busiest overall", () => {
    expect(likelyOwnCalendar([e("a@x.id", 5), e("b@x.id", 50)])).toBe(1);
    expect(likelyOwnCalendar([e("Team", 5), e(null, 50)])).toBe(1);
  });
});
