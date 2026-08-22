# MTTR study — how to run a session

The hypothesis, measures and analysis are fixed in
[the pre-registration](mttr-study-preregistration.md). This is the operational half:
what you say, what you click, and what the system records.

Read the pre-registration first. If anything here contradicts it, the pre-registration
wins and this file is wrong.

## Before the first participant

```bash
pnpm db:up && pnpm -r build
pnpm seed:corpus                      # the shared knowledge base, both conditions
node scripts/study-relevance.mjs      # registers which documents count as correct
```

Registering relevance **before** anyone runs is the point: it stops "relevant" from
becoming whatever people happened to click.

Start the stack once and leave it up for the whole session block:

```bash
node apps/api/dist/index.js
pnpm --filter @clausetrace/web dev --port 5173
```

## Assignment

Alternate by arrival: first participant control, second treatment, third control, and
so on. Within each condition, alternate which scenario comes first. Write the
assignment down before they arrive, not after.

## Running one session

**1. Consent and framing.** Read this aloud, the same way every time:

> "You'll listen to a recording of an incident call. Your job is to find whether this
> has happened before, using the tool in front of you. There is a right answer. Take
> as long as you need up to five minutes. I can't help once we start, and I'm timing
> the tool, not you."

**2. Open the session.**

```bash
node scripts/study-session.mjs --participant p07 --condition control --scenario A
```

It prints a URL. Open it. The session id is in the query string, and every event the
participant generates is recorded against it.

**3. Play the scenario.** Control participants read the transcript in a text file;
treatment participants watch it arrive in the dashboard. Same words, same order, same
pace.

**4. Say nothing.** Not "warm", not "have you tried", not a facial expression. If they
ask a question, say: "I can't help with that, but keep going." Note the question — it
is data about the interface, and it belongs in the write-up as an observation rather
than as a hint you gave.

**5. Stop at five minutes**, whatever state they are in. A censored session is a
result, not a failure.

**6. Ask the two questions**, in this order, before revealing whether they were right:

- "How confident are you that you found the right prior incident?" (1–5)
- Treatment only: the ten SUS items.

```bash
node scripts/study-session.mjs --finish <session-id> --confidence 4 --sus 72.5
```

**7. Debrief.** Now tell them the answer, and thank them.

## The SUS items

Standard, 1 (strongly disagree) to 5 (strongly agree). Score = 2.5 × (Σ odd-item
scores − 5 + 25 − Σ even-item scores).

1. I think that I would like to use this system frequently.
2. I found the system unnecessarily complex.
3. I thought the system was easy to use.
4. I think that I would need the support of a technical person to be able to use this system.
5. I found the various functions in this system were well integrated.
6. I thought there was too much inconsistency in this system.
7. I would imagine that most people would learn to use this system very quickly.
8. I found the system very cumbersome to use.
9. I felt very confident using the system.
10. I needed to learn a lot of things before I could get going with this system.

## After the last participant

```bash
pnpm study:report --export
```

That prints every figure the write-up needs and writes `fixtures/study/sessions.json`
so the analysis can be re-run after the database is gone. **Report what it prints**,
including a null result, and put the registered limitations beside it.

## What would make the study worthless

- Helping a participant, however slightly.
- Deciding after the fact which documents were "really" relevant.
- Dropping a participant who never found it. They are the finding.
- Running extra participants because the result was not yet significant.
- Reporting the sensitivity analysis instead of the primary one because it reads better.

Any of these turns a small honest study into a dishonest one, and a small honest study
is worth more than any number obtained the other way.
