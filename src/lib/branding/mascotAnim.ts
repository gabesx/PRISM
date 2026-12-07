import { MASCOT_ANIM } from "@/lib/branding/limits";

/**
 * Sprite-sheet animation of the login mascot. The sheet is a grid of equal cells (`columns` x `rows` over the image); a
 * clip is one row, played left to right for `frames` cells. `idle` loops; `action` plays once when the mascot is clicked.
 * `width`/`height` are the image's pixel size, used only to keep the cell's aspect ratio.
 */
export type MascotAnim = {
  columns: number;
  rows: number;
  fps: number;
  width: number;
  height: number;
  idle: { row: number; frames: number };
  action: { row: number; frames: number } | null;
};

export type MascotAnimSettings = {
  enabled: boolean;
  columns: number;
  rows: number;
  fps: number;
  idleRow: number;
  idleFrames: number;
  actionEnabled: boolean;
  actionRow: number;
  actionFrames: number;
};

const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

export type MascotAnimField = "columns" | "rows" | "fps" | "idleRow" | "idleFrames" | "actionRow" | "actionFrames";

/** What is wrong, per field, in plain words naming the grid it is checked against. Empty when the settings describe a playable sheet or animation is off. */
export function mascotAnimErrors(s: MascotAnimSettings): Partial<Record<MascotAnimField, string>> {
  const e: Partial<Record<MascotAnimField, string>> = {};
  if (!s.enabled) return e;
  const g = MASCOT_ANIM.gridMax;
  if (!isInt(s.columns, 1, g)) e.columns = `Columns must be a whole number from 1 to ${g}.`;
  if (!isInt(s.rows, 1, g)) e.rows = `Rows must be a whole number from 1 to ${g}.`;
  if (!isInt(s.fps, MASCOT_ANIM.fps.min, MASCOT_ANIM.fps.max)) e.fps = `Speed must be a whole number from ${MASCOT_ANIM.fps.min} to ${MASCOT_ANIM.fps.max}.`;
  const cols = isInt(s.columns, 1, g) ? s.columns : null;
  const rows = isInt(s.rows, 1, g) ? s.rows : null;
  const rowMsg = (label: string) => `${label} row must be from 0 to ${(rows ?? g) - 1} — the top row is 0, and the grid has ${rows ?? "?"} rows.`;
  const framesMsg = (label: string) => `${label} frames must be from 1 to ${cols ?? g} — the grid has ${cols ?? "?"} columns. If your sheet is wider, raise Columns above.`;
  if (rows && !isInt(s.idleRow, 0, rows - 1)) e.idleRow = rowMsg("Loop");
  if (cols && !isInt(s.idleFrames, 1, cols)) e.idleFrames = framesMsg("Loop");
  if (s.actionEnabled) {
    if (rows && !isInt(s.actionRow, 0, rows - 1)) e.actionRow = rowMsg("Click clip");
    if (cols && !isInt(s.actionFrames, 1, cols)) e.actionFrames = framesMsg("Click clip");
  }
  return e;
}

/** The first problem, or null. */
export const mascotAnimProblem = (s: MascotAnimSettings): string | null => Object.values(mascotAnimErrors(s))[0] ?? null;

/** The animation to play, or null (the mascot then shows as a plain picture) when it is off, there is no image, or the clips do not fit the grid. */
export function buildMascotAnim(s: MascotAnimSettings, image: { width: number; height: number } | null): MascotAnim | null {
  if (!image || !s.enabled) return null;
  if (image.width < s.columns || image.height < s.rows) return null;
  if (mascotAnimProblem({ ...s, actionEnabled: false })) return null;
  const action = s.actionEnabled && !mascotAnimProblem(s) ? { row: s.actionRow, frames: s.actionFrames } : null;
  return { columns: s.columns, rows: s.rows, fps: s.fps, width: image.width, height: image.height, idle: { row: s.idleRow, frames: s.idleFrames }, action };
}
