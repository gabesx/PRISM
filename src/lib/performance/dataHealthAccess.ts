import type { User } from "@prisma/client";
import { loadActorContext } from "./actor";
import type { QualityScope } from "./dataHealthLoad";

/**
 * Record lists name people and issues across the whole organisation. A manager whose performance visibility is limited to a few
 * squads (section 2.4) must not see outside it, so only administrators and managers with unrestricted visibility get them. The
 * counts on the page are aggregates and stay available. If the scope cannot be resolved the answer is no.
 */
export async function canListRecords(user: Pick<User, "role"> & User): Promise<boolean> {
  if (user.role === "admin") return true;
  try {
    return (await loadActorContext(user)).visibleIds === null;
  } catch {
    return false;
  }
}

export const RECORDS_SCOPE_MESSAGE = "Your performance visibility is limited, so organisation-wide record lists are not available to you. The counts still are.";

/**
 * The viewer's performance visibility, as the scope for the data-quality counts. Null means everyone. It is the same resolution the
 * dashboards use, so a check never counts people the viewer's own dashboards leave out. If it cannot be resolved this throws:
 * a count that silently widened to everyone, or silently showed nothing, would both be wrong.
 */
export async function qualityScopeFor(user: User): Promise<QualityScope> {
  return { visibleIds: (await loadActorContext(user)).visibleIds };
}
