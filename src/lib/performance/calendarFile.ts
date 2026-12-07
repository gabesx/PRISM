/**
 * Reading a calendar from a file the person picked, so no link is needed: a
 * single .ics, or the .zip Google Calendar's "export" gives (one .ics per
 * calendar). It all happens in the browser — the file is never uploaded, which
 * also sidesteps the host's request-size limit for a ~10 MB calendar.
 *
 * Zip support is the small, ordinary part of the format (stored and deflate
 * entries, no encryption, no zip64), using the browser's own decompressor.
 */

export type CalendarFileEntry = {
  /** File name inside the zip, or the picked file's name. */
  name: string;
  /** X-WR-CALNAME, usually the owner's address for a personal calendar. */
  calendarName: string | null;
  text: string;
  events: number;
};

const MAX_ENTRIES = 200;
const MAX_TOTAL_BYTES = 200_000_000;
const MAX_ENTRY_BYTES = 100_000_000;

export class CalendarFileError extends Error {}

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function unzipEntries(buffer: ArrayBuffer): Promise<{ name: string; data: Uint8Array }[]> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  // End of central directory: the last 22+ bytes, found by its signature.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_535); i--) {
    if (u32(view, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new CalendarFileError("That file is not a valid .zip.");
  const count = u16(view, eocd + 10);
  let offset = u32(view, eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) throw new CalendarFileError("Very large (zip64) archives are not supported.");
  if (count > MAX_ENTRIES) throw new CalendarFileError(`That .zip has more than ${MAX_ENTRIES} files.`);

  const out: { name: string; data: Uint8Array }[] = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (u32(view, offset) !== 0x02014b50) throw new CalendarFileError("That .zip is damaged.");
    const flags = u16(view, offset + 8);
    const method = u16(view, offset + 10);
    const compressedSize = u32(view, offset + 20);
    const size = u32(view, offset + 24);
    const nameLen = u16(view, offset + 28);
    const extraLen = u16(view, offset + 30);
    const commentLen = u16(view, offset + 32);
    const localOffset = u32(view, offset + 42);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    offset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue; // a folder
    if (!/\.ics$/i.test(name) || name.startsWith("__MACOSX/") || /(^|\/)\./.test(name)) continue; // only calendars
    if (flags & 1) throw new CalendarFileError("Password-protected .zip files are not supported.");
    if (size > MAX_ENTRY_BYTES || (total += size) > MAX_TOTAL_BYTES) throw new CalendarFileError("That .zip is too large to read.");
    if (u32(view, localOffset) !== 0x04034b50) throw new CalendarFileError("That .zip is damaged.");
    const dataStart = localOffset + 30 + u16(view, localOffset + 26) + u16(view, localOffset + 28);
    const raw = bytes.subarray(dataStart, dataStart + compressedSize);
    let data: Uint8Array;
    if (method === 0) data = raw;
    else if (method === 8) data = await inflateRaw(raw);
    else throw new CalendarFileError(`Unsupported compression in "${name}".`);
    if (data.length > MAX_ENTRY_BYTES) throw new CalendarFileError("That .zip is too large to read.");
    out.push({ name, data });
  }
  return out;
}

function describe(name: string, text: string): CalendarFileEntry {
  const m = /^X-WR-CALNAME:(.*)$/im.exec(text);
  return {
    name,
    calendarName: m ? m[1].trim() || null : null,
    text,
    events: (text.match(/^BEGIN:VEVENT\r?$/gm) ?? []).length,
  };
}

/** Every calendar in the picked file (one for a plain .ics, one per .ics in a .zip). */
export async function readCalendarFile(file: Blob & { name?: string }): Promise<CalendarFileEntry[]> {
  const buffer = await file.arrayBuffer();
  const head = new Uint8Array(buffer.slice(0, 4));
  const isZip = head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04;
  const decode = (d: Uint8Array) => new TextDecoder("utf-8").decode(d);

  if (isZip) {
    const entries = (await unzipEntries(buffer)).map((e) => describe(e.name.split("/").pop() ?? e.name, decode(e.data)));
    const calendars = entries.filter((e) => e.text.includes("BEGIN:VCALENDAR"));
    if (calendars.length === 0) throw new CalendarFileError("There is no calendar (.ics) inside that .zip.");
    return calendars;
  }
  const text = decode(new Uint8Array(buffer));
  if (!text.includes("BEGIN:VCALENDAR")) throw new CalendarFileError("That file is not a calendar (.ics) or a .zip of calendars.");
  return [describe(file.name ?? "calendar.ics", text)];
}

/** The calendar most likely to be the person's own: one named like an email address, else the one with most events. */
export function likelyOwnCalendar(entries: CalendarFileEntry[]): number {
  const personal = entries.map((e, i) => ({ e, i })).filter(({ e }) => e.calendarName?.includes("@"));
  const pool = personal.length > 0 ? personal : entries.map((e, i) => ({ e, i }));
  return pool.sort((a, b) => b.e.events - a.e.events)[0].i;
}
