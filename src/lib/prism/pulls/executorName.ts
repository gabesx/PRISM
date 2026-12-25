// The one rule for the name an executor is shown under: the linked account's name, or the free-text name when no account is linked.

export type NamedExecutor = { name: string; user: { name: string } | null };
/** The fields executorName needs, for a Prisma `select` on an executor person. */
export const EXECUTOR_NAME_SELECT = { name: true, user: { select: { name: true } } } as const;
export const executorName = (p: NamedExecutor): string => p.user?.name ?? p.name;
