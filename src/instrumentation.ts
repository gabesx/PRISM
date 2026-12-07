// Next.js server-start hook: boots PRISM's background work once per process.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startPrismScheduler } = await import("@/lib/scheduler");
  startPrismScheduler();
}
