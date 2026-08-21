# MTTR study — pre-registration

**Registered:** 2026-08-22, before any participant session.
**Spec:** §7.6. Acceptance criterion 9.

This document is committed before data collection so that the hypothesis, the primary
measure and the analysis are fixed in advance. Anything decided after seeing data is
exploratory and is reported as such.

## Hypothesis

**H1.** Participants using ClauseTrace reach the relevant prior incident faster than
participants using the same knowledge base behind a plain search box.

**H0.** There is no difference in time-to-first-relevant-prior-incident between the two
conditions.

The claim under test is narrow on purpose. This study does not test whether ClauseTrace
reduces real mean-time-to-resolution: that would need real incidents, real engineers and
a sample size no capstone can reach. It tests the mechanism the product is built on —
that surfacing prior incidents without being asked beats having to ask.

## Design

| | |
|---|---|
| Design | Between-subjects, counterbalanced by scenario |
| Participants | 10–12, recruited from CS students with some backend experience |
| Conditions | **Control:** the same corpus behind a search box. **Treatment:** the full dashboard |
| Scenarios | 2, matched for difficulty (see below) |
| Assignment | Alternating by arrival order; scenario order counterbalanced within each condition |

Both conditions use **the same knowledge base** — the same 108+ mined post-mortems in
the same Postgres, reached through the same `/api/search`. The only difference is
whether the participant has to ask.

## Primary measure

**Time-to-first-relevant-prior-incident**, in seconds, from `session_started` to the
first `match_opened` event whose document is on the scenario's relevance list.

Timestamps come from the event log the application already writes, not from a
stopwatch. A participant who never opens a relevant document is recorded as **censored
at the session cap** (300 s) rather than dropped — dropping them would remove exactly
the failures the control condition is expected to produce.

## Secondary measures

- **SUS** (System Usability Scale, 10 items, standard scoring) — treatment only.
- **Self-reported confidence**, 1–5: "How confident are you that you found the right
  prior incident?" — both conditions, asked before the answer is revealed.

## Analysis plan

1. Report **n, mean, SD, and median** per condition.
2. **Effect size: Cohen's d** with a 95% confidence interval.
3. **Welch's t-test**, two-tailed, α = 0.05. Welch rather than Student because equal
   variances are not assumed and the groups are small.
4. Censored observations are included at the cap. A sensitivity analysis excluding
   them is reported alongside, and if the two disagree, **both are reported and
   neither is chosen**.

No interim analysis. No stopping early on a favourable result. The sample size is
fixed in advance at 10–12 and is set by what is reachable in a week, not by power —
which is a limitation, stated below rather than hidden.

## Scenarios

Both scenarios are a recorded war-room call the participant listens to and reads,
followed by the question: *"Has this happened before? Find the prior incident."*

| | Scenario A | Scenario B |
|---|---|---|
| Failure | Connection-pool exhaustion after a deploy | DNS resolution failure in a dependency |
| Relevant prior | Seeded from the corpus, 3 documents | Seeded from the corpus, 3 documents |
| Distractors | Same corpus, ~108 unrelated documents | Same corpus, ~108 unrelated documents |
| Length | ~15 s of dialogue, 6 segments | ~15 s of dialogue, 6 segments |

**Difficulty matching** is by construction rather than by pilot: both scenarios name
the same number of technical identifiers (4), have the same number of relevant
documents (3), and draw distractors from the same corpus. This is weaker than a piloted
match and is stated as a limitation.

## Stated limitations

These are registered now, not written after the result:

- **Small n.** 10–12 participants cannot detect a small effect. A null result here is
  uninformative, not evidence of absence.
- **Non-expert participants.** Students are not on-call engineers. They lack the prior
  familiarity that would make the search box faster for a real responder.
- **Simulated incidents.** A recorded call with a known answer is not an outage. There
  is no time pressure, no ambiguity about whether the incident is over, and no cost to
  being wrong.
- **Not MTTR.** The measure is time-to-find, not time-to-resolve. The link between them
  is assumed, not tested.
- **Author-run.** The study is run by the people who built the system, which is a
  source of experimenter bias no blinding here can remove.
- **Difficulty matching is by construction**, not established by a pilot.

## What would falsify H1

A confidence interval on Cohen's d that includes zero, or a treatment mean that is not
lower than control. Either is reported as the result, in the same words as a positive
finding would be. §7.7: measured results are reported as measured.

## Data

Sessions are recorded in `study_sessions` and `study_events`. `pnpm study:report`
produces every figure above from the log; no number in the write-up is computed by
hand.

Raw data is exported to `fixtures/study/` and committed, so the analysis can be
re-run against it.
