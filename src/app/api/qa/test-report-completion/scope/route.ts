import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { canUseTestReports } from "@/lib/performance/testReportAccess";
import { parseYear } from "@/lib/performance/testReportList";

const RELEASE_MAX_LENGTH = 120;
const LINK_MAX_LENGTH = 500;
const ITEM_CAP = 100;
const ITEM_MAX_LENGTH = 300;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,19}$/;
const SQUAD_MAX_LENGTH = 80;

function toItems(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > ITEM_CAP) return null;
  const items: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.length > ITEM_MAX_LENGTH) return null;
    const text = entry.trim();
    if (text) items.push(text);
  }
  return items;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

export async function PUT(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || !canUseTestReports(user)) {
    return NextResponse.json({ success: false, message: "Forbidden." }, { status: 403 });
  }

  let body: {
    id?: unknown;
    projectKey?: unknown;
    release?: unknown;
    sourceUrl?: unknown;
    inScope?: unknown;
    outOfScope?: unknown;
    year?: unknown;
    squad?: unknown;
  } = {};
  try {
    body = await req.json();
  } catch {
    // validation below rejects the empty body
  }
  const id = typeof body.id === "number" && Number.isSafeInteger(body.id) ? body.id : null;
  const projectKey = typeof body.projectKey === "string" ? body.projectKey.trim().toUpperCase() : "";
  const release = typeof body.release === "string" ? body.release.trim() : "";
  const sourceUrl = typeof body.sourceUrl === "string" ? body.sourceUrl.trim() : "";
  const year = parseYear(body.year);
  const squad = typeof body.squad === "string" ? body.squad.trim() : body.squad === undefined || body.squad === null ? "" : null;
  const inScope = toItems(body.inScope);
  const outOfScope = toItems(body.outOfScope);
  if (!PROJECT_KEY.test(projectKey)) {
    return NextResponse.json({ success: false, message: "Project key is required, like ABC." }, { status: 422 });
  }
  if (!release || release.length > RELEASE_MAX_LENGTH) {
    return NextResponse.json({ success: false, message: "Release is required (up to 120 characters)." }, { status: 422 });
  }
  if (year === undefined) {
    return NextResponse.json({ success: false, message: "Year must be a four-digit year, like 2026." }, { status: 422 });
  }
  if (squad === null || squad.length > SQUAD_MAX_LENGTH) {
    return NextResponse.json({ success: false, message: `Squad takes up to ${SQUAD_MAX_LENGTH} characters.` }, { status: 422 });
  }
  if (sourceUrl && (sourceUrl.length > LINK_MAX_LENGTH || !isHttpsUrl(sourceUrl))) {
    return NextResponse.json({ success: false, message: "Source link must be an https URL." }, { status: 422 });
  }
  if (!inScope || !outOfScope) {
    return NextResponse.json(
      { success: false, message: `Each scope list takes up to ${ITEM_CAP} items of ${ITEM_MAX_LENGTH} characters.` },
      { status: 422 }
    );
  }

  const data = { projectKey, release, year, squad, sourceUrl: sourceUrl || null, inScope, outOfScope };
  try {
    if (id === null) {
      const created = await prisma.testReport.create({ data });
      return NextResponse.json({ success: true, id: created.id, projectKey, release, year, squad });
    }
    const { count } = await prisma.testReport.updateMany({ where: { id }, data });
    if (count === 0) {
      return NextResponse.json({ success: false, message: "Document not found." }, { status: 422 });
    }
    return NextResponse.json({ success: true, id, projectKey, release, year, squad });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      return NextResponse.json(
        { success: false, message: `A document for ${projectKey} / ${release} already exists.` },
        { status: 422 }
      );
    }
    throw error;
  }
}
