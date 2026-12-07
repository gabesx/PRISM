import { NextResponse } from "next/server";

export { escapeCsvCell, toCsv } from "./csvText";

export function csvAttachment(filename: string, body: string): NextResponse {
  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
