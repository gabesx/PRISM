// Client logic of the administrator "Mark as Deleted" / "Restore" actions, kept free of React so it can be tested without a DOM.

export type DeletionActionKind = "mark_deleted" | "restore" | "force_delete";

export const ACTION_COPY: Record<DeletionActionKind, { button: string; title: (key: string) => string; body: string; confirm: string; done: (key: string) => string }> = {
  mark_deleted: {
    button: "Mark as Deleted",
    title: (key) => `Mark ${key} as deleted?`,
    body:
      "Jira is checked first; if it still has the issue nothing changes. Otherwise the issue moves to Deleted Issues and is no longer checked against Jira. " +
      "Your name and the time are recorded, and an administrator can restore it later.",
    confirm: "Yes, mark as deleted",
    done: (key) => `${key} was marked as deleted.`,
  },
  force_delete: {
    button: "Delete",
    title: (key) => `Delete ${key}?`,
    body:
      "This is a soft delete: the issue moves to Deleted Issues and is kept for history; an administrator can restore it. If Jira still has the issue, " +
      "the next sync that returns it will restore it. Your name and the time are recorded.",
    confirm: "Yes, delete",
    done: (key) => `${key} was deleted (moved to Deleted Issues).`,
  },
  restore: {
    button: "Restore",
    title: (key) => `Restore ${key}?`,
    body: "The issue returns to the active tracker views and is checked against Jira again. Your name and the time are recorded.",
    confirm: "Yes, restore",
    done: (key) => `${key} was restored.`,
  },
};

export type ActionState =
  | { phase: "idle" }
  | { phase: "confirming" }
  | { phase: "submitting" }
  | { phase: "error"; message: string }
  | { phase: "done"; message: string };

export type ActionEvent = { type: "ask" } | { type: "cancel" } | { type: "submit" } | { type: "failed"; message: string } | { type: "succeeded"; message: string };

/** idle -> confirming -> submitting -> done | error. The request can only start from `confirming`: there is no one-click path. */
export function actionReducer(state: ActionState, event: ActionEvent): ActionState {
  switch (event.type) {
    case "ask":
      return state.phase === "idle" || state.phase === "error" ? { phase: "confirming" } : state;
    case "cancel":
      return state.phase === "confirming" || state.phase === "error" ? { phase: "idle" } : state;
    case "submit":
      return state.phase === "confirming" ? { phase: "submitting" } : state;
    case "failed":
      return state.phase === "submitting" ? { phase: "error", message: event.message } : state;
    case "succeeded":
      return state.phase === "submitting" ? { phase: "done", message: event.message } : state;
  }
}

export type SubmitResult = { ok: true; message: string; warning?: string } | { ok: false; message: string; /** the list changed anyway (e.g. Jira still has the issue) */ refresh: boolean };

export async function submitDeletionAction(key: string, action: DeletionActionKind, fetchImpl: typeof fetch = fetch): Promise<SubmitResult> {
  try {
    const res = await fetchImpl(`/api/qa/tracker/${encodeURIComponent(key)}/deletion`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(action === "force_delete" ? { action: "mark_deleted", confirm: true, force: true } : { action, confirm: true }),
    });
    const body = (await res.json().catch(() => ({}))) as { success?: boolean; message?: string; cleared?: boolean; warning?: string };
    if (res.ok && body.success) return { ok: true, message: ACTION_COPY[action].done(key) + (body.warning ? ` ${body.warning}` : ""), ...(body.warning ? { warning: body.warning } : {}) };
    return { ok: false, message: body.message ?? `The action failed (${res.status}).`, refresh: body.cleared === true };
  } catch {
    return { ok: false, message: "Could not reach the server; nothing was changed.", refresh: false };
  }
}
