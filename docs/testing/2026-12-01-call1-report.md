# ClauseTrace AI: Issues from Real Call Test #1

Date: 1 December 2026. Tester: project co-partner. First real Google Meet call (Recall.ai bot, Deepgram, Groq) on the AWS deployment, compared to "CHECK AFTER CALL 1" in docs/partner-testing-guide.txt. The deployed code was corpus-177 at bc57ac3 (the report header said 554daa5 by mistake). Saved as received; the triage and fix plan are in docs/superpowers/plans/2026-12-01-call1-fixes.md.

## 0. Scorecard: expected vs. actual

| Item | Expected | Actual | Result |
|---|---|---|---|
| Decision: access tokens 1 h / refresh tokens 30 d | present | missing | MISS |
| Decision: composite index, then Redis cache with 60 s TTL | present, with TTL | present, TTL lost ("sixty second detail on the card") | PARTIAL |
| Decision: stay on Postgres, not MongoDB | present | present | OK |
| Decision: keep the t3.medium | present | "TV medium instance is sufficient" | PARTIAL (ASR error) |
| Decision: ship v2.4 Monday 14 Dec | present | present | OK |
| Action: Riya, refresh token flow, by Friday | present | missing (and no Riya anywhere) | MISS |
| Action: Kabir, index + Redis cache, by tomorrow (Hinglish line) | present | present but no owner, no due date | PARTIAL |
| Action: Kabir, Nginx timeout fix, this week | present | owner "Aditi Kapil", no due date | PARTIAL |
| Open question: GitHub Actions direct vs manual approval | present | present | OK |
| EC2 question not left open | not open | not open | OK |
| GitHub: issue for refresh token / login bug | present | missing | MISS |
| GitHub: issue for Razorpay webhook 502 | present | only folded into #4 and #1 | PARTIAL |
| Tag bar (JWT, p95, Redis, TTL, t3.medium, EC2, Sentry, etc.) | visible and caught | no tag bar visible anywhere | MISS |
| Hindi / Hinglish lines in transcript | transcribed | garbage ("ka, t t l, sixty seconds") or missing | FAIL |
| Meeting end | bot leaves, timer stops, state = closed | timer keeps running, bot seems to stay | FAIL |

Extra items not on the checklist: "Check CPU graphs and Razorpay webhooks (Panda007)", "Open an issue for the 502 timeout problem (Aditi Kapil)", and Discussion bullets "Cash the card (process the card payment)…" and "A sixty-second detail on the card…" (ASR garbage turned into fake content). Meet display names in the call were "Aditi Kapil" and "Panda007", not the script's Riya and Kabir.

## Issues

- **CT-01 (P0)** Bot does not leave when the host ends; header timer and "Live" pill keep going. Fix: handle Recall call_ended/done/fatal (close path = POST /api/meetings/:id/close); when the Recall audio WebSocket closes the worker reports source ended and the api closes after ~60 s grace unless audio resumes; set Recall `automatic_leave` on bot create (everyone-left, waiting-room, no-one-joined, silence; verify field names in Recall docs); call leave_call on close (idempotent); safety net: close any live meeting with no transcript for 10 min, logged; frontend timer frozen from closed_at, pill Live → Ended. Accept: host ends → closed within ~60 s, summary, timer frozen, "Ended", bot gone; reload shows final duration; tests for webhook done + socket close, close called once.
- **CT-02 (P0)** Missed the 4th topic (refresh tokens / login bug / Riya's action). Either ASR never captured it or the rolling notes dropped it. Fix: notes updates additive by default (never drop an existing decision/action unless the model returns an explicit removal with a reason, enforced in code); a final full-transcript pass at meeting close (chunked) that reconciles and adds anything missed; log items before/after each update. Accept: replaying this call gives all 5 decisions and 3 action items.
- **CT-03 (P0)** Hindi/Hinglish not transcribed. Deepgram ran English-only. Fix: multilingual mode (Nova-3 language=multi); notes in English. Accept: the Hinglish "kal tak" line is recognisable and yields the action due tomorrow.
- **CT-04 (P0)** Technical terms misheard ("t3.medium" → "TV medium", "TTL" → "t t l"/"detail", "cache the card" → "Cash the card") and the model invented meaning from garbage. Fix: ASR repair aliases (tv medium / tee three medium → t3.medium, t t l → TTL, cash→cache in infra context, engine x → Nginx, jay double you tee → JWT, razor pay → Razorpay, post gress → Postgres, mongo db → MongoDB, p ninety five → p95); team glossary keyterms from documents, previous entities and agenda (top 100 to Deepgram); notes prompt: transcript is machine-generated with errors, correct technical terms only when confident, ignore unintelligible lines, never invent meaning; drop or mark uncertain bullets citing only low-confidence lines; filter one-line Discussion bullets with no recognisable content. Accept: replay yields "t3.medium", "TTL", no "Cash the card".
- **CT-05 (P1)** Notes lose details: 60 s TTL not on the decision; no due dates though "by Friday", "by tomorrow", "this week" were said. Fix: `due` extraction resolved against the meeting date (raw phrase + ISO date) shown on the card; decisions keep stated parameters (numbers, units, versions, durations); merge duplicate/fragment bullets.
- **CT-06 (P1)** Owners wrong/missing ("Aditi Kapil", "Panda007" instead of Riya/Kabir). Fix: owner = the person named in the speech ("Kabir, you do…"); "I'll do it" → current speaker; pass known participants; people named but absent may still own; unresolved → "Unassigned". Optional alias mapping (Panda007 = Kabir) in team settings.
- **CT-07 (P1)** Ticket agent: "Open an issue for the 502…" became an action item instead of a command; #1 and #5 near-duplicates; expected issues missing. Fix: voice ticket commands are commands, not action items; dedupe against open issues and issues filed in this same meeting; optional review step / auto-file setting.
- **CT-08 (P0)** Tag bar not visible; entity coverage too narrow (extractor tuned for ERROR_CODE, STACK_TRACE, FILE_PATH, API_ENDPOINT, SERVICE_NAME). Fix: persistent tag bar above the transcript with chips and counts, grouped by type, clickable to highlight lines; new types: TECH (Postgres, MongoDB, Redis, Nginx, EC2, JWT, Sentry, GitHub Actions, Razorpay; glossary + aliases), IDENTIFIER (user_id, created_at), METRIC (p95, p99, latency, TTL), QUANTITY (1.8 seconds, 500 ms, 60 seconds, 300/3600, 1 hour, 30 days), VERSION (v2.4), INSTANCE (t3.medium), HTTP_STATUS (502); keep the guard against English-word false positives. Accept: all checklist terms appear as chips coloured by type; clicking highlights lines.
- **CT-09 (P1)** Transcript line tags: issue / fix / decision / action / question / info, as a small pill (icon + text) per line, with a filter (All / Issues / Fixes / Decisions / Actions / Questions); rule-based fallback acceptable.
- **CT-10 (P0)** Panels cannot be resized/dragged/collapsed. Fix: resizable split panes with handles (min ~280 px, keyboard accessible, double-click reset), maximise per panel, collapse the Copilot rail, layout remembered in localStorage, < 1100 px stacks into tabs; notes sections collapsible.
- **CT-11 (P2)** Two theme toggles (sidebar and header sun icon). Keep the sidebar one.
- **CT-12 (P0)** Knowledge graph: overlapping labels, nodes not draggable, no zoom/pan, topics missing with a single meeting, evidence panel just a hint. Fix: drag (pin, double-click unpins), zoom/pan with Fit and Reset, forceCollide by radius + label, labels only for meetings and hovered/selected/neighbour nodes (others on zoom or hover), text halo, truncate ~24 chars with tooltip, size by degree, legend with shapes, topic threshold 1 link when < ~15 nodes, select highlights 1-hop and dims the rest, evidence in the panel, search centres the match.
- **CT-13 (P1)** Notes panel noisy: order Decisions → Actions → Open questions → Discussion, collapsible with counts, Discussion collapsed by default, no repeats of decisions in Discussion, owner and due on action cards, "N cited" opens cited lines, sticky headers.
- **CT-14 (P2)** Transcript: merge consecutive lines from the same speaker within ~5 s; time only when it changes by > 1 min; compact short lines; "Jump to live" when scrolled up.
- **CT-15 (P2)** Copilot rail: clear tab labels with counts; shorter Ask placeholder ("Ask team memory…"); rename "Why? 1 line" to "Why this?"; Accept/Dismiss on cards.
- **CT-16 (P2)** Header: auto title instead of "Google Meet meeting" (allow rename), timer h:mm:ss frozen at close, pill Live → Ended, "Open summary" says it will be ready when the meeting ends.
- **CT-17 (P1)** Turn this call into a regression fixture (transcript + gold checklist JSON) with scripts/eval-call.mjs reporting recall per section and entity recall; non-network in CI.
- **CT-18 (P2)** Misc: Documents empty-state prompt, meeting history badges, contrast ≥ 4.5:1, bot status indicator, downloadable report, demo-day checklist.

Definition of done for 5 Dec: meeting end closes within ~60 s; replay gives 5 decisions, 3 actions with owners and due dates, no junk; Hinglish recognisable; tag bar and line tags visible; panels resizable, one theme toggle, graph draggable/zoomable/readable; no duplicate issues or commands filed as tasks; regression script numbers in the report.
