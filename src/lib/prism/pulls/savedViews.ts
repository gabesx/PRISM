import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { isListView, listHref } from "./http";
import type { ListView } from "./list";
import { MAX_QUERY_LENGTH } from "./search";

// Saved views: a person's own named searches. They hold only what the person typed (a list and a search text), never results: opening one runs the search
// again with whatever the person may read then. EVERY query here is limited to `userId`, so someone else's view cannot be read, changed or deleted: it is
// "not found", exactly like one that does not exist.

export const MAX_SAVED_VIEWS = 50;
export const MAX_PINNED_VIEWS = 5;
export const MAX_VIEW_NAME = 80;

export type SavedView = { id: number; name: string; view: ListView; tab: "open" | "closed"; query: string; pinned: boolean; href: string };
export type SavedViewLink = { id: number; name: string; href: string };
export type SavedViewResult = { ok: true; view: SavedView } | { ok: false; reason: "invalid" | "name_taken" | "too_many" | "too_many_pinned" | "not_found"; message: string };

const SELECT = { id: true, name: true, view: true, query: true, pinned: true } as const;
type Row = { id: number; name: string; view: string; query: string; pinned: boolean };
/** The Closed tab is kept with the list it belongs to ("all:closed"). A list this version does not know is shown as the plain one. */
function toView(r: Row): SavedView {
  const [list, tabPart] = r.view.split(":");
  const view = isListView(list) ? list : "all";
  const tab = tabPart === "closed" ? "closed" : "open";
  return { id: r.id, name: r.name, view, tab, query: r.query, pinned: r.pinned, href: listHref(view, r.query, tab) };
}
const ORDER = [{ position: "asc" as const }, { id: "asc" as const }];

export async function listSavedViews(userId: number): Promise<SavedView[]> {
  return (await prisma.prismSavedView.findMany({ where: { userId }, orderBy: ORDER, select: SELECT, take: MAX_SAVED_VIEWS })).map(toView);
}

/** The views this person pinned, for their own sidebar: at most MAX_PINNED_VIEWS. */
export async function pinnedSavedViews(userId: number): Promise<SavedViewLink[]> {
  const rows = await prisma.prismSavedView.findMany({ where: { userId, pinned: true }, orderBy: ORDER, select: SELECT, take: MAX_PINNED_VIEWS });
  return rows.map(toView).map(({ id, name, href }) => ({ id, name, href }));
}

const fail = (reason: Exclude<SavedViewResult, { ok: true }>["reason"], message: string): SavedViewResult => ({ ok: false, reason, message });
const NOT_FOUND = fail("not_found", "Not found.");
const TOO_MANY_PINNED = fail("too_many_pinned", `At most ${MAX_PINNED_VIEWS} views can be pinned. Unpin one first.`);

function cleanName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  return name && name.length <= MAX_VIEW_NAME && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}
const BAD_NAME = fail("invalid", `The name must be 1 to ${MAX_VIEW_NAME} characters.`);

/** Runs one change with this person's row locked, so two requests at once cannot both pass a limit. A name already used is reported, not thrown. */
async function change(userId: number, run: (tx: Prisma.TransactionClient) => Promise<SavedViewResult>): Promise<SavedViewResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`select id from users where id = ${userId} for update`;
      return run(tx);
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return fail("name_taken", "You already have a view with that name.");
    throw e;
  }
}

export async function createSavedView(userId: number, input: { name?: unknown; view?: unknown; tab?: unknown; query?: unknown; pinned?: unknown }): Promise<SavedViewResult> {
  const name = cleanName(input.name);
  if (!name) return BAD_NAME;
  const view = input.view ?? "all";
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (!isListView(view) || query.length > MAX_QUERY_LENGTH || query.includes("\u0000")) return fail("invalid", "That search cannot be saved.");
  const pinned = input.pinned === true;
  return change(userId, async (tx) => {
    const [total, pins, last] = await Promise.all([
      tx.prismSavedView.count({ where: { userId } }),
      tx.prismSavedView.count({ where: { userId, pinned: true } }),
      tx.prismSavedView.findFirst({ where: { userId }, orderBy: { position: "desc" }, select: { position: true } }),
    ]);
    if (total >= MAX_SAVED_VIEWS) return fail("too_many", `You can save at most ${MAX_SAVED_VIEWS} views. Delete one first.`);
    if (pinned && pins >= MAX_PINNED_VIEWS) return TOO_MANY_PINNED;
    const row = await tx.prismSavedView.create({ data: { userId, name, view: input.tab === "closed" ? `${view}:closed` : view, query, pinned, position: (last?.position ?? 0) + 1 }, select: SELECT });
    return { ok: true, view: toView(row) };
  });
}

/** Rename, pin or unpin one of the person's own views. */
export async function updateSavedView(userId: number, id: number, input: { name?: unknown; pinned?: unknown }): Promise<SavedViewResult> {
  const data: { name?: string; pinned?: boolean } = {};
  if (input.name !== undefined) {
    const name = cleanName(input.name);
    if (!name) return BAD_NAME;
    data.name = name;
  }
  if (input.pinned !== undefined) {
    if (typeof input.pinned !== "boolean") return fail("invalid", "pinned must be true or false.");
    data.pinned = input.pinned;
  }
  return change(userId, async (tx) => {
    if (!(await tx.prismSavedView.findFirst({ where: { id, userId }, select: { id: true } }))) return NOT_FOUND;
    if (data.pinned && (await tx.prismSavedView.count({ where: { userId, pinned: true, id: { not: id } } })) >= MAX_PINNED_VIEWS) return TOO_MANY_PINNED;
    return { ok: true, view: toView(await tx.prismSavedView.update({ where: { id, userId }, data, select: SELECT })) };
  });
}

/** True when a view of this person was deleted. */
export async function deleteSavedView(userId: number, id: number): Promise<boolean> {
  return (await prisma.prismSavedView.deleteMany({ where: { id, userId } })).count === 1;
}

export const SAVED_VIEW_STATUS: Record<Exclude<SavedViewResult, { ok: true }>["reason"], number> = { invalid: 422, name_taken: 409, too_many: 409, too_many_pinned: 409, not_found: 404 };
