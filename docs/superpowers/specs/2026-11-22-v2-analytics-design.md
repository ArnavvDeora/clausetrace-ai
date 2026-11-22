# ClauseTrace v2 — Meeting analytics: Design

**Date:** 2026-11-22
**Status:** Approved in outline by the v2 design (§3 Tier 2, §4.1 "Analytics"); this
document fixes the details.

## Goal

A **Team insights** page that answers, from data ClauseTrace already stores, with no
model call and no new key:

- How much does the team meet, and what kind of meetings?
- Does it decide things, and does it follow through on its action items?
- How often do new decisions conflict with earlier ones or with the team's documents?
- Who talks, and how balanced is the conversation?
- What does the team keep coming back to (the identifiers named most often)?

## Changes from the v2 design's outline

- **Share of words, not talk time.** Transcript lines carry a timestamp but no
  duration, so time spoken cannot be measured. Each speaker's share of the words
  spoken (final lines only) is measured instead, and the page says "share of words".
- **No interruption count.** Without durations, overlap cannot be detected. Not
  shown, rather than estimated.
- **No topic durations.** They would need a model; agenda status already covers it.

## API

### `GET /api/analytics?orgId=<uuid>&days=<1..365, default 30>`

Org from the token, else the query (same rule as `/api/graph`). 400 `invalid_org`.

```jsonc
{
  "days": 30,
  "from": "2026-10-23", "to": "2026-11-22",      // ISO dates, inclusive
  "totals": {
    "meetings": 12, "minutes": 340,              // minutes: whole, rounded
    "decisions": 31, "conflicts": 4,
    "actionItems": { "total": 40, "open": 15, "done": 25, "overdue": 3 }
  },
  "completionRate": 0.625,                       // done / total; null when total = 0
  "byWeek": [                                    // every week in the window, oldest first,
    { "weekStart": "2026-10-19", "meetings": 3, "decisions": 7, "conflicts": 1 }
  ],                                             //   Monday-start, empty weeks included
  "byType": [ { "type": "planning", "meetings": 5 } ],  // only types present, most first
  "speakers": [                                  // top 8 by words, then "Others"
    { "speaker": "Priya", "words": 5210, "share": 0.31, "meetings": 9 }
  ],
  "topics": [ { "type": "SERVICE_NAME", "value": "payment-svc", "meetings": 4 } ], // top 10, in >= 2 meetings
  "meetings": [                                  // newest first, at most 50
    { "id": "…", "title": "…", "type": "standup", "startedAt": "…ISO…",
      "minutes": 18, "speakers": 4, "decisions": 2, "actionItems": 5, "conflicts": 0,
      "topSpeakerShare": 0.42 }                  // null when no words
  ]
}
```

### `GET /api/meetings/:id/analytics`

Same tenancy rule as `GET /api/meetings/:id` (another team's meeting answers 404).

```jsonc
{ "meetingId": "…", "minutes": 18,
  "speakers": [ { "speaker": "Priya", "words": 610, "share": 0.42, "lines": 23 } ],
  "decisions": 2, "actionItems": { "total": 5, "open": 4, "done": 1 }, "conflicts": 0,
  "agenda": { "total": 3, "pending": 1, "discussed": 1, "decided": 1 } }  // null without agenda
```

### Definitions

- **Minutes:** `closed_at − created_at`; for a meeting still open, the last final line's
  `ts − created_at`; 0 with no lines. Whole minutes, rounded.
- **Words:** whitespace-separated tokens of final lines. Lines with no speaker count
  as "Unknown".
- **Share:** a speaker's words ÷ all words in scope. Shares sum to 1 (± rounding).
- **Overdue:** `status = 'open' and due < current_date`.
- **Window:** meetings with `created_at` in the last `days` days. Decisions, action
  items and conflicts are counted through their meeting, so all figures cover the
  same meetings.

## Web

- New route `?view=insights`, sidebar and phone-bar entry **Team insights**
  (lucide `BarChart3`), `NeedsTeam` without an org, like the graph.
- Window selector: 7 / 30 / 90 days (one row above the content), default 30.
- **Stat tiles:** meetings · hours met · decisions · action items done (with
  "x of y", completion %) · overdue · conflicts caught.
- **Charts** (plain SVG/CSS, no chart library; single series each, so one hue,
  `signal-info`, no legend — the heading names the series):
  - meetings per week (vertical bars; tooltip: week, meetings, decisions, conflicts);
  - meetings by type (horizontal bars, labelled with type and count);
  - share of words by speaker (horizontal bars, labelled with name and %).
- **Topics:** a list of the most-named identifiers with how many meetings named them.
- **Meetings table:** title (links to the meeting), type, date, minutes, speakers,
  decisions, action items, conflicts, top speaker share. This is also the table view
  of the per-week chart's data.
- Every chart has an accessible table or list equivalent; text uses text tokens,
  never the bar colour. Empty state: "No meetings in the last N days."
- Not added to the meeting room in this step (another branch is changing it); the
  per-meeting endpoint is ready for it.

## Out of scope

Talk time, interruptions, sentiment, topic durations, exports, per-person pages.

## Testing

- Pure computation (`analytics/compute.ts`): word counting, shares and "Others",
  week filling, completion rate, rounding. Unit tests, no database.
- SQL (`db/analytics.ts`): against the test Postgres, two orgs, so one team never
  sees the other's numbers.
- Endpoints: supertest, 400/404 paths.
- Web: the page renders tiles, charts and table from a stubbed fetch; the window
  selector refetches; empty state; route and sidebar entry.
