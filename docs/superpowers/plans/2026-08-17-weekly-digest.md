# Weekly leadership digest — implementation plan

> **Status: Shipped.** All tasks below are done; `runScheduledDigestIfDue` lives in
> `digest.ts` itself (not a separate `digestScheduler.ts` — see the corrected file map row).
>
> Spec: `docs/superpowers/specs/2026-08-17-weekly-digest-design.md`  
> Do not add a second `vercel.json` cron. Hook `runScheduledDigestIfDue` into existing `GET /api/cron/sync`.

**Goal:** Encrypted Google Chat space webhook, weekly, weekday + hour in Jakarta from Settings. Body is short notification `text` plus Cards V2 (last-7-day snapshot vs prior week).

## File map

| File | Responsibility |
| --- | --- |
| `src/lib/performance/digest.ts` | `digestDue`, `weekIdJakarta`, `buildDigestPayload` → `{ text, cardsV2 }`, `postGoogleChatWebhook`, `runScheduledDigestIfDue` (load settings, check the gate, POST, persist week — lives here, not a separate file) |
| `src/lib/performance/digest.test.ts` | Due/skip matrix + Jakarta/UTC weekday edge + payload cap |
| `src/lib/settings.ts` | Defaults + `webhook_url` on `SECRET_SETTING_KEYS` |
| `src/components/GeneralSettingsForm.tsx` | Digest card under Data source / next to sync cadence |
| `src/app/api/cron/sync/route.ts` | Call digest after Jira/SCM, independent catch |
| `src/lib/performance/syncSchedule.ts` | `cronTriggerHourWib()` from `CRON_SCHEDULE` (already shipped for the Settings amber) |

## Tasks

- [x] Settings keys + Google Chat webhook (secret) + form (enabled, weekday, hour Jakarta). Hour hint / amber: Hobby = 08:00 WIB.
- [x] `digestDue` tests first (wrong day / already sent / disabled / hour).
- [x] `buildDigestPayload` — two `buildTeamRows` windows; `{ text, cardsV2 }` per spec § Payload; cap 10 names; `n/a vs prior` when prior SP is 0.
- [x] `runScheduledDigestIfDue` + cron route; webhook failure does not write `last_sent_week`.
- [x] Cron JSON includes `{ digest: { ran, reason } }` next to `jira` / `scm`.

## Constraints

- One send per Jakarta ISO week.
- Unrestricted (admin) snapshot only.
- No email provider. No Slack. One Google Chat room webhook.
- Chat POST is `{ text, cardsV2 }` (option C). No team table in Chat.
- `show_attention_summary` gates names in the card, not the send itself.
