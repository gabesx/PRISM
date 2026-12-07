# Animation plans (Team Performance)

Written against commit `ba0a847`. Execute in order. 001 can ship alone; 002 and 003 do not depend on each other but both should match login’s 160ms / `scale(0.97)` press.

| # | Title | Severity | Status | Depends |
| --- | --- | --- | --- | --- |
| 001 | Give ListModal enter and exit motion | HIGH | DONE | — |
| 002 | Add press scale to Team Performance primary actions | MEDIUM | DONE | — |
| 003 | Add press scale to Team Quality/Confluence drill counts | MEDIUM | DONE | — |

**Order:** 001 → 002 → 003.

**Out of scope (deliberate):** AppHeader dropdown open/close, chevron rotate, chart bar/donut tweens, Quality column expand, table-row stagger, AttentionStrip person pills, Refresh button.

Run with any agent: `improve-animations execute animation-plans/001-listmodal-enter-exit.md` (then 002, then 003).
