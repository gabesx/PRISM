# Weekly leadership digest

Date: 2026-08-17 (shipped 2026-08-24)  
Status: Shipped — `GET /api/cron/sync` sends it via `runScheduledDigestIfDue`  
Payload: **C — short `text` + Cards V2** (approved 2026-08-17)

## Goal

Once a week, at a weekday + hour stored in Settings and interpreted in
**Asia/Jakarta** (`APP_TIMEZONE`; no DST), post one leadership snapshot of the
last 7 Jakarta calendar days into a Google Chat space: who needs attention,
throughput vs prior week, last sync age, and a button into Team Performance.

This is the outbound form of the Team Performance attention strip. It is not a
ninth nav page and not a per-person message.

## Feasibility

| Need | Available? |
| --- | --- |
| Weekly wall-clock in Jakarta | Yes — `localDateStr` / `APP_TIMEZONE` |
| Scheduled wake-up | Yes — existing `/api/cron/sync` + `CRON_SECRET` |
| Attention names | Yes — `buildTeamRows` `kpi_state`, `utilization_status` |
| Last sync | Yes — `performance.last_sync_at` |
| Transport | Google Chat space incoming webhook (encrypted URL). Incoming webhooks accept `{ text, cardsV2 }`. |
| Arbitrary hour on Hobby | **No** — Vercel Hobby is one cron/day (`0 1 * * *` UTC = **08:00 WIB**) |

## Decisions

| Topic | Choice |
| --- | --- |
| Cadence | Weekly. One send per ISO week (Monday-start, Jakarta). |
| Clock | Settings `weekday` (1=Mon … 7=Sun) + `hour` (0–23), always Jakarta. |
| Trigger | **Same** `GET /api/cron/sync` as Jira/SCM sync. Do **not** add a second `vercel.json` cron (Hobby allows one). |
| Hour delivery | Same model as auto-sync: trigger is a floor. Default hour **8** matches the shipped `01:00 UTC` tick. If configured hour ≠ the hour the trigger actually fires, Settings ambers (copy `syncCadence`). Pro: optional hourly `CRON_SCHEDULE` so any hour can match; sync gate stays 1440. |
| Idempotency | Store `performance.digest.last_sent_week` (`YYYY-Www` Jakarta). Skip if already sent this week. |
| Audience | One **unrestricted** (admin) snapshot into the Google Chat room. v1 does not fan out per supervisor scope. |
| Window | Last 7 Jakarta days ending *yesterday* (exclude a partial today if the tick is morning). Prior week = the 7 Jakarta days before that. Team Performance link uses this week’s `start_date`/`end_date`. |
| Channel | Google Chat **incoming webhook** for one space. Apps & integrations → Incoming webhooks. `performance.digest.webhook_url` in `SECRET_SETTING_KEYS`. Slack / email / Resend are out of scope. |
| Chat body | **C:** one-line `text` (notification tray) **plus** Cards V2 (the room). See [Payload](#payload-google-chat). |
| Enablement | `performance.digest.enabled` default **false**. No webhook → no-op + `ran: false, reason: "not_configured"`. |
| Failure | Webhook 4xx/5xx is logged; do **not** set `last_sent_week` so the next tick retries. Sync still returns 200. |
| Auth | Same `Authorization: Bearer $CRON_SECRET` as today’s cron. |

## Payload (Google Chat)

Chosen over plain-text-only and cards-only: Chat’s notification list often
shows `text`; the room should look like a card, not a wall of newlines.

`buildDigestPayload` returns `{ text, cardsV2 }`. `postGoogleChatWebhook` POSTs
that JSON as-is to the incoming-webhook URL. No Slack Block Kit. No screenshot.

### What is compiled

No new formulas. Two unrestricted `buildTeamRows` runs (same path as Team
Performance), then `summarize` on each.

| Window | Inclusive Jakarta dates |
| --- | --- |
| This week | yesterday − 6 → yesterday |
| Prior week | the 7 days immediately before this week |

| Field | Source | Card | `text` |
| --- | --- | --- | --- |
| Header dates | this-week start/end, `Asia/Jakarta` | subtitle | no |
| Completed SP vs prior | `summarize().total_completed_point` both windows; `%` = (this − prior) / prior. If prior is 0, show this week’s SP and `n/a vs prior` (never Infinity). | This week | yes, signed % or `n/a` |
| Member count | `summarize().member_count` this week | This week | no |
| KPI mix | counts of `kpi_state` red / yellow / green this week | This week | red count only |
| Red KPI names | `kpi_state === "red"`, sort by `completion_rate` ascending then name, **cap 10** then `and N more` | Needs attention | no |
| Over-utilized | count of `utilization_status === "OVER_UTILIZED"` | Needs attention (count only) | no |
| Last Jira sync | `performance.last_sync_at` (WIB label); if empty, `never` | Freshness | no |
| Deep link | `/performance?start_date=&end_date=` (this week, `YYYY-MM-DD`) | button | no |

`show_attention_summary` gates **names**, not the send. If it is false, keep
“Red KPI: 6” and drop the name list. Empty red list → “No red KPI this window.”

**Out of this payload:** the 20-column team table, yellow names, high
carry-over names, GitHub stale-PR lists, CSV, per-squad rollups.

### Notification `text` (one line)

Shape so the Chat tray is skimmable:

```
Weekly digest · 6 red · +13% SP · 11–17 Aug
```

If prior completed is 0: `Weekly digest · 6 red · n/a vs prior · 11–17 Aug`.
Zero red: `Weekly digest · 0 red · +13% SP · 11–17 Aug`.

No newlines in `text`.

### Cards V2 (the room)

One card, `cardId` = `weekly-digest-{Jakarta ISO week}` (e.g. `weekly-digest-2026-W33`)
so later edits stay identifiable. Sections, in order:

1. **Header** — title `Weekly engineering digest`; subtitle `{start}–{end} · Asia/Jakarta` (both dates this week, e.g. `11–17 Aug 2026`).
2. **This week** — `decoratedText` completed SP vs prior (include member count on the SP line); `decoratedText` KPI `6 red · 9 yellow · 23 green`.
3. **Needs attention** — `textParagraph` with `<b>` / `<br>` (Chat’s HTML subset). Names only when `show_attention_summary` is true. Over-utilized is a count.
4. **Freshness** — last Jira sync in WIB.
5. **Button** — `Open Team Performance` → `openLink` to the dated Team URL.

Example body (illustrative numbers):

```json
{
  "text": "Weekly digest · 6 red · +13% SP · 11–17 Aug",
  "cardsV2": [
    {
      "cardId": "weekly-digest-2026-W33",
      "card": {
        "header": {
          "title": "Weekly engineering digest",
          "subtitle": "11–17 Aug 2026 · Asia/Jakarta"
        },
        "sections": [
          {
            "header": "This week",
            "widgets": [
              {
                "decoratedText": {
                  "topLabel": "Completed story points",
                  "text": "412 (38 people) vs 365 last week (+13%)"
                }
              },
              {
                "decoratedText": {
                  "topLabel": "KPI",
                  "text": "6 red · 9 yellow · 23 green"
                }
              }
            ]
          },
          {
            "header": "Needs attention",
            "widgets": [
              {
                "textParagraph": {
                  "text": "<b>Red KPI (6):</b> Ada, Budi, Citra, Dedi, Eka, Farah<br><b>Over-utilized:</b> 4"
                }
              }
            ]
          },
          {
            "header": "Freshness",
            "widgets": [
              {
                "decoratedText": {
                  "topLabel": "Last Jira sync",
                  "text": "17 Aug 08:04 WIB"
                }
              }
            ]
          },
          {
            "widgets": [
              {
                "buttonList": {
                  "buttons": [
                    {
                      "text": "Open Team Performance",
                      "onClick": {
                        "openLink": {
                          "url": "https://example.com/performance?start_date=2026-08-11&end_date=2026-08-17"
                        }
                      }
                    }
                  ]
                }
              }
            ]
          }
        ]
      }
    }
  ]
}
```

### App origin for the button

Resolve once, in this order:

1. `APP_BASE_URL` if set (explicit public origin, no trailing slash).
2. Else `https://${VERCEL_PROJECT_PRODUCTION_URL}` when that env exists.
3. Else omit the button section (card is still useful; do not invent `localhost`).

Do not add a Settings field for the origin in v1.

## Out of scope (v1)

- Per-recipient email, Slack, Chat DMs, or visibility-scoped copies
- Attaching CSV / screenshots / the Team table
- Naming yellow KPI or high-carry-over people
- GitHub stale-PR detail
- Changing the People page default range (separate open item)
- A second Vercel cron path
- Sending when disabled or when weekday does not match
- Cards v1 (`cards`) — use `cardsV2` only

## Architecture

```
GET /api/cron/sync  (existing, 01:00 UTC daily on Hobby)
  → runScheduledSyncIfDue()
  → runScheduledScmSyncIfDue()
  → runScheduledDigestIfDue()   // new, independent try/catch

runScheduledDigestIfDue:
  if !enabled → { ran: false, reason: "disabled" }
  if no webhook → { ran: false, reason: "not_configured" }
  nowWib = now in APP_TIMEZONE
  if weekday(nowWib) != setting → { ran: false, reason: "wrong_day" }
  if hour not deliverable by trigger / not yet this hour → { ran: false, reason: "wrong_hour" }
  weekId = ISO week of nowWib
  if last_sent_week == weekId → { ran: false, reason: "already_sent" }
  this  = buildTeamRows(yesterday-6 → yesterday) unrestricted
  prior = buildTeamRows(the 7 days before this) unrestricted
  POST { text, cardsV2 } to Google Chat webhook
  on 2xx: set last_sent_week
```

Locally the in-process ticker already wakes `/api/cron` equivalent paths; digest
hooks the same scheduler so `npm run dev` can send on the matching weekday/hour
without waiting for Vercel.

## Settings (General)

| Key | Default | Notes |
| --- | --- | --- |
| `performance.digest.enabled` | `false` | Master switch |
| `performance.digest.weekday` | `1` | 1=Monday … 7=Sunday, Jakarta |
| `performance.digest.hour` | `8` | 0–23 Jakarta; 8 = Hobby daily tick |
| `performance.digest.webhook_url` | `""` | Google Chat space incoming webhook, encrypted. Settings → Weekly digest. |
| `performance.digest.last_sent_week` | `""` | Write-only from cron; not a form field |

## Tests (minimum)

- `digestDue(now, cfg, triggerHourWib)` — wrong day, already sent, disabled, hour mismatch
- Jakarta Monday 08:00 vs UTC Sunday 01:00 around the dateline (cron is UTC)
- Webhook failure does not persist `last_sent_week`
- `text` is a single line matching `Weekly digest · {n} red · …`
- `cardsV2[0].card.header.title` is `Weekly engineering digest`
- Red names cap at 10 + remainder; omitted when `show_attention_summary` is false
- Prior completed 0 → `n/a vs prior`, never `Infinity` / `NaN`
- Empty red list copy is `No red KPI this window.`

## Honest copy in Settings

Mirror the sync card: “Sends every {weekday} at {hour}:00 Jakarta. Effective
send is the next cron tick on that day (Hobby: 08:00 WIB).” Amber when
`hour !== triggerHourWib`.
