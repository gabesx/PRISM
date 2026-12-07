import { after, NextRequest, NextResponse } from "next/server";
import { clientIp } from "@/lib/clientIp";
import { hitRateLimit } from "@/lib/rateLimit";
import { loadWebhookSecrets } from "@/lib/prism/appConfig";
import { isPullRequestEvent, MAX_WEBHOOK_BYTES } from "@/lib/prism/constants";
import { prismEnabled, syncEnabled } from "@/lib/prism/flags";
import { recordDelivery } from "@/lib/prism/inbox";
import { sweepInbox } from "@/lib/prism/process";
import { isAcceptedEvent, minimise, sha256Hex, verifySignature } from "@/lib/prism/webhook";

// GitHub App webhook endpoint. PUBLIC at the proxy (GitHub has no session), so everything is decided here, in this order:
//   closed while PRISM is off (404)  ->  size cap (413)  ->  HMAC signature over the RAW body (401)  ->  event allowlist  ->  minimised payload
//   ->  DURABLE write to the inbox  ->  only then the acknowledgement (202).
// If the database write fails the answer is 5xx, so GitHub records a failed delivery and nothing is claimed as received. Processing happens
// after the response (and again from the ticker and the cron tick, with a lease), never before the durable write. Nothing here logs a header,
// a body or a secret.

const reply = (body: Record<string, unknown>, status: number) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
const DELIVERY_ID = /^[0-9a-fA-F-]{36}$/;

export async function POST(req: NextRequest) {
  if (!(await prismEnabled())) return reply({ success: false }, 404);
  const secrets = await loadWebhookSecrets();
  if (secrets.length === 0) return reply({ success: false, message: "Webhooks are not configured." }, 503);

  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > MAX_WEBHOOK_BYTES) return reply({ success: false }, 413);
  const raw = Buffer.from(await req.arrayBuffer());
  if (raw.length > MAX_WEBHOOK_BYTES) return reply({ success: false }, 413);

  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), secrets)) {
    // Only failures are counted: a flood of bad signatures from one client is cut off without ever throttling GitHub's own deliveries.
    const limited = await hitRateLimit(`prism-webhook-bad:${clientIp(req)}`, 30, 600);
    return reply({ success: false }, limited.allowed ? 401 : 429);
  }

  const event = req.headers.get("x-github-event");
  const deliveryId = req.headers.get("x-github-delivery") ?? "";
  if (!DELIVERY_ID.test(deliveryId)) return reply({ success: false, message: "Missing delivery id." }, 400);
  if (!isAcceptedEvent(event)) return reply({ success: true, ignored: true }, 200);
  // Pull request events are only taken while pull request sync is switched on: with it off there is nothing that could act on them.
  if (isPullRequestEvent(event) && !(await syncEnabled())) return reply({ success: true, ignored: true }, 200);

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    return reply({ success: false, message: "Body is not JSON." }, 400);
  }
  const min = minimise(event, parsed);
  if (min === "ignore") return reply({ success: true, ignored: true }, 200);
  if (!min) return reply({ success: false, message: "Unexpected payload." }, 400);

  let outcome: "recorded" | "duplicate";
  try {
    outcome = await recordDelivery({
      deliveryId: deliveryId.toLowerCase(),
      event,
      action: min.action,
      installationGithubId: min.payload.installation?.id ?? null,
      payload: min.payload,
      payloadSha256: sha256Hex(raw),
    });
  } catch {
    return reply({ success: false, message: "Could not store the delivery." }, 503);
  }
  // Acknowledged only now, after the commit. Processing is best effort here; the leased sweep recovers anything this misses.
  if (outcome === "recorded") after(() => void sweepInbox().catch(() => undefined));
  return reply({ success: true, duplicate: outcome === "duplicate" }, outcome === "recorded" ? 202 : 200);
}
