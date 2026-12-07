import {
  isValidDateStr,
  MAX_LEAVE_RANGE_DAYS,
} from "@/lib/performance/dates";
import {
  normalizeLeaveFields,
  type LeaveReason,
} from "@/lib/performance/leaveRanges";

export const LEAVE_CSV_MAX_BYTES = 1_000_000;
export const LEAVE_CSV_ERROR_CAP = 50;

export type LeaveCsvPerson = { id: number; name: string };

export type LeaveCsvRowError = { row: number; message: string };

export type LeaveCsvValidRow = {
  row: number;
  jiraUserId: number;
  startDate: string;
  endDate: string;
  reason: LeaveReason;
  otherNote: string;
};

export type LeaveCsvParseOk = {
  kind: "ok";
  rows: LeaveCsvValidRow[];
  errors: LeaveCsvRowError[];
};

export type LeaveCsvParseHeader = { kind: "header"; message: string };

type CsvRecord = {
  row: number;
  cells: string[];
};

const REQUIRED_HEADERS = ["person", "from", "until", "reason", "notes"] as const;
const HEADER_ERROR = "CSV header must include Person, From, Until, Reason, Notes.";

export function mapCsvLeaveReason(raw: string): LeaveReason | null {
  const reason = raw.trim().toLowerCase();
  switch (reason) {
    case "annual":
    case "annual leave":
    case "on leave":
      return "annual";
    case "sick":
    case "sick leave":
      return "sick";
    case "maternity":
      return "maternity";
    case "other":
    case "others":
      return "other";
    default:
      return null;
  }
}

export function matchLeaveCsvPerson(
  query: string,
  people: LeaveCsvPerson[]
): { kind: "ok"; id: number } | { kind: "none" } | { kind: "ambiguous"; names: string[] } {
  const q = query.trim().toLowerCase();
  if (!q) return { kind: "none" };

  const matches = people.filter((person) => person.name.toLowerCase().includes(q));
  if (matches.length === 0) return { kind: "none" };
  if (matches.length === 1) return { kind: "ok", id: matches[0].id };
  return {
    kind: "ambiguous",
    names: matches.slice(0, 5).map((person) => person.name),
  };
}

function detectDelimiter(text: string): "," | "\t" {
  const headerLine = text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  const tabs = headerLine.split("\t").length - 1;
  const commas = headerLine.split(",").length - 1;
  return headerLine.includes("\t") && commas < tabs ? "\t" : ",";
}

function splitCsvRecords(text: string, delimiter: "," | "\t"): CsvRecord[] {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let line = 1;
  let recordRow = 1;

  const endRecord = () => {
    cells.push(field);
    records.push({ row: recordRow, cells });
    cells = [];
    field = "";
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];

    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else if (char === "\r" || char === "\n") {
        field += "\n";
        if (char === "\r" && text[index + 1] === "\n") index += 1;
        line += 1;
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      cells.push(field);
      field = "";
    } else if (char === "\r" || char === "\n") {
      endRecord();
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      line += 1;
      recordRow = line;
    } else {
      field += char;
    }
  }

  if (field !== "" || cells.length > 0) {
    endRecord();
  }

  return records;
}

function isEmptyRecord(record: CsvRecord): boolean {
  return record.cells.every((cell) => cell.trim() === "");
}

export function parseLeaveCsv(
  text: string,
  people: LeaveCsvPerson[]
): LeaveCsvParseOk | LeaveCsvParseHeader {
  const source = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const records = splitCsvRecords(source, detectDelimiter(source));
  const headerIndex = records.findIndex((record) => !isEmptyRecord(record));
  if (headerIndex === -1) {
    return { kind: "header", message: HEADER_ERROR };
  }

  const header = records[headerIndex].cells.map((cell) => cell.trim().toLowerCase());
  const columnIndexes = new Map(header.map((name, index) => [name, index]));
  if (REQUIRED_HEADERS.some((name) => !columnIndexes.has(name))) {
    return { kind: "header", message: HEADER_ERROR };
  }

  const personIndex = columnIndexes.get("person");
  const fromIndex = columnIndexes.get("from");
  const untilIndex = columnIndexes.get("until");
  const reasonIndex = columnIndexes.get("reason");
  const notesIndex = columnIndexes.get("notes");
  if (
    personIndex === undefined ||
    fromIndex === undefined ||
    untilIndex === undefined ||
    reasonIndex === undefined ||
    notesIndex === undefined
  ) {
    return { kind: "header", message: HEADER_ERROR };
  }

  const rows: LeaveCsvValidRow[] = [];
  const errors: LeaveCsvRowError[] = [];

  for (const record of records.slice(headerIndex + 1)) {
    if (isEmptyRecord(record)) continue;

    const personQuery = record.cells[personIndex]?.trim() ?? "";
    const person = matchLeaveCsvPerson(personQuery, people);
    if (person.kind === "none") {
      errors.push({
        row: record.row,
        message: personQuery ? `Person "${personQuery}" was not found.` : "Person is required.",
      });
      continue;
    }
    if (person.kind === "ambiguous") {
      errors.push({
        row: record.row,
        message: `Person "${personQuery}" is ambiguous: ${person.names.join(", ")}.`,
      });
      continue;
    }

    const startDate = record.cells[fromIndex]?.trim() ?? "";
    if (!isValidDateStr(startDate)) {
      errors.push({ row: record.row, message: "From must be a YYYY-MM-DD date." });
      continue;
    }

    const endDate = record.cells[untilIndex]?.trim() ?? "";
    if (!isValidDateStr(endDate)) {
      errors.push({ row: record.row, message: "Until must be a YYYY-MM-DD date." });
      continue;
    }
    if (endDate < startDate) {
      errors.push({ row: record.row, message: "Until must be on or after From." });
      continue;
    }

    const inclusiveDayCount =
      (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) /
        86_400_000 +
      1;
    if (inclusiveDayCount > MAX_LEAVE_RANGE_DAYS) {
      errors.push({
        row: record.row,
        message: `Leave range is at most ${MAX_LEAVE_RANGE_DAYS} days.`,
      });
      continue;
    }

    const reason = mapCsvLeaveReason(record.cells[reasonIndex] ?? "");
    if (!reason) {
      errors.push({ row: record.row, message: "Reason is not recognized." });
      continue;
    }

    const normalized = normalizeLeaveFields(reason, record.cells[notesIndex] ?? "");
    if (normalized.error) {
      errors.push({ row: record.row, message: normalized.error });
      continue;
    }

    rows.push({
      row: record.row,
      jiraUserId: person.id,
      startDate,
      endDate,
      reason,
      otherNote: normalized.otherNote,
    });
  }

  return { kind: "ok", rows, errors };
}
