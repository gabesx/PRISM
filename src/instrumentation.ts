// Next.js server-start hook — boots the auto-sync scheduler once per process.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startSyncScheduler } = await import("@/lib/performance/scheduler");
  startSyncScheduler();
  // Record when this build first ran, once, so cookies issued before server-side sessions get a bounded transition. Never
  // blocks start-up and never fails it; if the database is not ready the first legacy cookie records it instead.
  void import("@/lib/sessions").then((m) => m.ensureLegacyCutoff());
}
