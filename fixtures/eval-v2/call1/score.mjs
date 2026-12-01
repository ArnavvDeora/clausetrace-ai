/**
 * Scores a meeting's notes against the Call 1 gold checklist (CT-17). Deterministic:
 * keyword groups, no judge model, so the same notes always score the same.
 */

const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ');

/** Every group in `match` has an alternative in the text, and no `exclude` group does. */
export function matchesItem(text, item) {
  const t = norm(text);
  const hit = (group) => group.some((alt) => t.includes(alt.toLowerCase()));
  if (!item.match.every(hit)) return false;
  return !(item.exclude ?? []).some(hit);
}

/** Greedy one-to-one: each gold item takes the first unclaimed bullet that matches it. */
function pair(gold, bullets) {
  const claimed = new Set();
  return gold.map((g) => {
    const i = bullets.findIndex((b, k) => !claimed.has(k) && matchesItem(b.text, g));
    if (i >= 0) claimed.add(i);
    return { gold: g, bullet: i >= 0 ? bullets[i] : null };
  });
}

const ratio = (n, d) => (d === 0 ? null : Math.round((n / d) * 100) / 100);

export function scoreCall({ notes, requested = [], gold, transcriptText = '', extracted = null }) {
  const decisions = notes.decisions ?? [];
  const actions = notes.action_items ?? [];
  const questions = notes.open_questions ?? [];

  const d = pair(gold.decisions, decisions);
  const a = pair(gold.actionItems, actions);
  const q = pair(gold.openQuestions, questions);
  const stillOpen = gold.notOpen.filter((g) => questions.some((b) => matchesItem(b.text, g)));
  const t = pair(gold.tickets, requested.map((text) => ({ text })));

  const matchedActions = a.filter((p) => p.bullet !== null);
  const ownerOk = matchedActions.filter(
    (p) => (p.bullet.owner ?? '').toLowerCase() === p.gold.owner.toLowerCase(),
  ).length;
  const dueOk = matchedActions.filter((p) => p.bullet.due?.date === p.gold.due).length;

  const text = norm(transcriptText);
  const entityPresent = gold.entities.filter((e) => text.includes(e.toLowerCase()));
  const entityExtracted =
    extracted === null
      ? null
      : gold.entities.filter((e) => extracted.some((x) => norm(x).includes(e.toLowerCase())));

  const all = Object.values(notes).flat();
  const junk = all.filter((b) => gold.junk.some((j) => norm(b.text).includes(j)));
  const extraDecisions = decisions.filter((b) => !gold.decisions.some((g) => matchesItem(b.text, g)));
  const extraActions = actions.filter((b) => !gold.actionItems.some((g) => matchesItem(b.text, g)));

  return {
    decisions: { recall: ratio(d.filter((p) => p.bullet).length, gold.decisions.length), missed: d.filter((p) => !p.bullet).map((p) => p.gold.text) },
    actionItems: { recall: ratio(matchedActions.length, gold.actionItems.length), missed: a.filter((p) => !p.bullet).map((p) => p.gold.text) },
    openQuestions: { recall: ratio(q.filter((p) => p.bullet).length, gold.openQuestions.length), wronglyOpen: stillOpen.map((g) => g.text) },
    owners: { accuracy: ratio(ownerOk, matchedActions.length), correct: ownerOk, of: matchedActions.length },
    due: { accuracy: ratio(dueOk, matchedActions.length), correct: dueOk, of: matchedActions.length },
    tickets: { recall: ratio(t.filter((p) => p.bullet).length, gold.tickets.length), requested },
    entities: {
      presentAfterRepair: ratio(entityPresent.length, gold.entities.length),
      missingFromText: gold.entities.filter((e) => !entityPresent.includes(e)),
      extracted: entityExtracted === null ? null : ratio(entityExtracted.length, gold.entities.length),
    },
    junk: { count: junk.length, bullets: junk.map((b) => b.text) },
    extra: { decisions: extraDecisions.map((b) => b.text), actionItems: extraActions.map((b) => b.text) },
  };
}
