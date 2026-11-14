// Scores v2's meeting intelligence on the labelled sets in fixtures/eval-v2, with the
// real pipeline code (the built api) and the configured model.
//
//   pnpm eval:v2 <type|notes|contradictions|tickets|all> [--split dev|test] [--final]
//
// Notes, agenda tracking and voice ticket requests come from one replay per meeting,
// as they would live. The test split needs --final: prompts are tuned on dev only.
// Requires: pnpm -r build && pnpm models, and a model key in .env.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const api = (p) => import(new URL(`../apps/api/dist/${p}`, import.meta.url).href);
const pkg = (name) => import(new URL(`../packages/${name}/dist/index.js`, import.meta.url).href);

const argv = process.argv.slice(2);
const suite = argv[0] ?? 'all';
const split = argv.includes('--split') ? argv[argv.indexOf('--split') + 1] : 'dev';
/** Repeated runs of the same split, so the report can give a range rather than one lucky number. */
const run = argv.includes('--run') ? Number(argv[argv.indexOf('--run') + 1]) : 1;
const eval_ = await pkg('eval');
eval_.requireFinalForTest(split, argv);

const { chooseLlm } = await api('llm.js');
const { PLAYBOOKS, PLAYBOOK_IDS } = await pkg('playbooks');
const { loadEmbedder } = await pkg('embed');

// ── Instrumented model: every call timed, so the report can give latency ─────────────
const calls = [];
let rateLimitWaits = 0;
function timed(llm, model) {
  if (llm === null) throw new Error('no model configured: set GROQ_API_KEY (or a fallback) in .env');
  return {
    async complete(req) {
      // A free tier's per-minute limit is not the model's mistake: wait it out, and count
      // the wait separately, so the scores measure answers and the latency measures calls.
      for (let attempt = 0; ; attempt++) {
        const t = performance.now();
        try {
          const r = await llm.complete(req);
          calls.push({ tag: req.tag, ms: performance.now() - t, ok: true, provider: r.provider, model });
          return r;
        } catch (err) {
          const limited = /429/.test(`${err?.message ?? ''} ${(err?.failures ?? []).join(' ')}`);
          if (limited && attempt < 6) {
            rateLimitWaits += 1;
            await new Promise((r) => setTimeout(r, 10_000 * (attempt + 1)));
            continue;
          }
          calls.push({ tag: req.tag, ms: performance.now() - t, ok: false, model });
          throw err;
        }
      }
    },
  };
}
const MODEL = process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b';
const llm = timed(chooseLlm(process.env), MODEL);
// The judge is a different model from the one under test.
const JUDGE_MODEL = process.env.EVAL_JUDGE_MODEL ?? 'openai/gpt-oss-20b';
const judge = timed(chooseLlm({ ...process.env, GROQ_MODEL: JUDGE_MODEL }), JUDGE_MODEL);

const embedder = await loadEmbedder(join(ROOT, 'models'));
const vectors = new Map();
async function vec(text) {
  if (!vectors.has(text)) vectors.set(text, await embedder.embed(text));
  return vectors.get(text);
}
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
/** matchItems needs a synchronous similarity: embed everything first. */
async function similarityOver(texts) {
  for (const t of texts) await vec(t);
  return (a, b) => cosine(vectors.get(a), vectors.get(b));
}

async function load(name) {
  const dir = join(ROOT, 'fixtures', 'eval-v2');
  const files = name === 'meetings' ? ['meetings-a.jsonl', 'meetings-b.jsonl'] : [`${name}.jsonl`];
  const items = [];
  for (const f of files) {
    const text = await readFile(join(dir, f), 'utf8');
    for (const line of text.split(/\r?\n/)) if (line.trim()) items.push(JSON.parse(line));
  }
  return items.filter((i) => i.split === split);
}

const MID = '3f8a1c2e-0000-4000-8000-0000000e7a11';
const seg = (m, l, i) => ({ type: 'transcript:segment', meetingId: MID, seq: `${i + 1}-0`, segmentId: l.id, speaker: l.speaker, text: l.text, isFinal: true, ts: new Date().toISOString() });

// ── Meeting type ─────────────────────────────────────────────────────────────────────
async function suiteType() {
  const { createClassifier } = await api('pipeline/classify.js');
  const meetings = await load('meetings');
  const gold = [], predicted = [], baseline = [], rows = [];
  for (const m of meetings) {
    let clock = 0, chosen = null, confidence = null;
    const classifier = createClassifier({
      meetingId: MID, llm, now: () => clock,
      currentSource: async () => 'ai',
      setType: async (t, c) => { chosen = t; confidence = c; return true; },
      emit: () => undefined,
      onError: (err) => console.error(`  ${m.id}: classify failed:`, err?.message ?? err, err?.failures ?? ''),
    });
    // Eight seconds a line: the classifier speaks once a minute and forty words are in.
    for (const [i, l] of m.lines.entries()) { await classifier.add(seg(m, l, i)); clock += 8_000; }
    const text = m.lines.map((l) => l.text).join(' ');
    gold.push(m.type);
    predicted.push(chosen ?? 'unclassified');
    baseline.push(eval_.keywordTypeBaseline(text));
    rows.push({ id: m.id, gold: m.type, predicted: chosen, confidence, baseline: baseline.at(-1), ambiguous: Boolean(m.ambiguity) });
  }
  const labels = [...PLAYBOOK_IDS];
  const clear = rows.filter((r) => !r.ambiguous);
  return {
    model: eval_.classification(labels, gold, predicted),
    baseline: eval_.classification(labels, gold, baseline),
    clearOnly: eval_.classification(labels, clear.map((r) => r.gold), clear.map((r) => r.predicted ?? 'unclassified')),
    unclassified: rows.filter((r) => r.predicted === null).length,
    rows,
  };
}

// ── Notes, agenda and voice ticket requests: one replay per meeting ───────────────────
// zod lives with the api, not at the root (pnpm does not hoist it).
const { z } = createRequire(join(ROOT, 'apps', 'api', 'package.json'))('zod');
const SupportSchema = z.object({ verdict: z.enum(['supports', 'partial', 'no']), reason: z.string() });
async function judgeSupport(bullet, lines) {
  const { completeJson } = await pkg('llm');
  const { value } = await completeJson(judge, {
    tag: 'judge-support',
    maxTokens: 300,
    messages: [
      { role: 'system', content: 'You check meeting notes against the transcript. Given a note and the transcript lines it cites, answer JSON {"verdict": "supports"|"partial"|"no", "reason"}: supports when the lines state everything the note says; partial when they support part of it; no when they do not support it.' },
      { role: 'user', content: `Note: ${bullet}\n\nCited lines:\n${lines.map((l) => `${l.speaker}: ${l.text}`).join('\n') || '(none)'}` },
    ],
  }, SupportSchema);
  return value.verdict;
}

const SameSchema = z.object({ same: z.boolean() });
/**
 * Paraphrase-aware matching: clear matches (cosine >= 0.8) count; clear misses (< 0.4)
 * do not; in between, the judge model decides whether the two describe the same item.
 * Embeddings alone under-match ("Pull the bounce numbers" vs "Arun will pull the bounce
 * numbers by Wednesday"), which would understate the notes.
 */
const judgedPairs = { asked: 0, same: 0 };
async function judgedSimilarity(kind, gold, predicted) {
  const sim = await similarityOver([...gold, ...predicted]);
  const { completeJson } = await pkg('llm');
  const verdict = new Map();
  for (const g of gold) {
    for (const p of predicted) {
      const s = sim(g, p);
      if (s < 0.4 || s >= 0.8) continue;
      judgedPairs.asked += 1;
      const { value } = await completeJson(judge, {
        tag: 'judge-same',
        maxTokens: 120,
        messages: [
          { role: 'system', content: `Two meeting notes, one written by a person and one by software. Answer JSON {"same": true|false}. true when B records the same ${kind} as A: the same task or choice, even if B words it differently or leaves out a detail such as who owns it, the deadline or a qualifier. false when B is a different ${kind}, or only a step towards A.` },
          { role: 'user', content: `A: ${g}
B: ${p}` },
        ],
      }, SameSchema).catch(() => ({ value: { same: false } }));
      if (value.same) judgedPairs.same += 1;
      verdict.set(`${g} ${p}`, value.same);
    }
  }
  return (a, b) => {
    const s = sim(a, b);
    if (s >= 0.8) return s;
    return verdict.get(`${a} ${b}`) ?? verdict.get(`${b} ${a}`) ? 0.79 : 0;
  };
}

async function suiteNotes() {
  const { createNotesEngine } = await api('pipeline/notes.js');
  const meetings = await load('meetings');
  const per = [];
  const totals = { decisions: [], actions: [], support: { supports: 0, partial: 0, no: 0 }, agenda: { correct: 0, total: 0, byGold: {} }, tickets: { tp: 0, fp: 0, fn: 0 }, failedUpdates: 0 };
  for (const m of meetings) {
    let notes = {};
    let agenda = (m.agenda ?? []).map((text) => ({ text, status: 'pending', segmentIds: [] }));
    const requested = [];
    const engine = createNotesEngine({
      meetingId: MID, llm, everySegments: 8,
      playbook: async () => PLAYBOOKS[m.type],
      save: async (_v, n) => { notes = n; },
      emit: () => undefined,
      onTicketRequested: (item) => requested.push(item.text),
      onError: () => { totals.failedUpdates += 1; },
      ...(agenda.length > 0 ? { agenda: { read: async () => agenda, save: async (a) => { agenda = a; }, emit: () => undefined } } : {}),
    });
    for (const [i, l] of m.lines.entries()) { engine.add(seg(m, l, i)); await engine.tick(); }
    await engine.flush();

    const decisions = (notes.decisions ?? []).map((b) => b.text);
    const actions = (notes.action_items ?? []).map((b) => b.text);
    const goldActions = m.gold.actionItems.map((a) => a.text);
    const d = eval_.matchItems(m.gold.decisions, decisions, await judgedSimilarity('decision', m.gold.decisions, decisions));
    const a = eval_.matchItems(goldActions, actions, await judgedSimilarity('action item', goldActions, actions));
    const sim = await judgedSimilarity('action item', m.gold.ticketRequests ?? [], requested);
    totals.decisions.push(d);
    totals.actions.push(a);

    // Does each bullet's citation hold up? Every bullet in every section.
    const byId = new Map(m.lines.map((l) => [l.id, l]));
    const verdicts = [];
    for (const [section, bullets] of Object.entries(notes)) {
      for (const b of bullets) {
        const v = await judgeSupport(b.text, b.segmentIds.map((id) => byId.get(id)).filter(Boolean)).catch(() => null);
        if (v) { totals.support[v] += 1; verdicts.push({ section, text: b.text, segmentIds: b.segmentIds, verdict: v }); }
      }
    }

    if (m.gold.agendaStatus) {
      for (const [text, goldStatus] of Object.entries(m.gold.agendaStatus)) {
        const got = agenda.find((x) => x.text === text)?.status ?? 'pending';
        totals.agenda.total += 1;
        if (got === goldStatus) totals.agenda.correct += 1;
        const k = `${goldStatus}→${got}`;
        totals.agenda.byGold[k] = (totals.agenda.byGold[k] ?? 0) + 1;
      }
    }

    const t = eval_.matchItems(m.gold.ticketRequests ?? [], requested, sim);
    totals.tickets.tp += t.truePositives;
    totals.tickets.fp += t.extra.length;
    totals.tickets.fn += t.missed.length;
    per.push({ id: m.id, type: m.type, decisions: { p: d.precision, r: d.recall, missed: d.missed, extra: d.extra }, actions: { p: a.precision, r: a.recall, missed: a.missed, extra: a.extra }, verdicts, agenda, requested });
  }

  const micro = (reports) => {
    const tp = reports.reduce((s, r) => s + r.truePositives, 0);
    const pred = reports.reduce((s, r) => s + r.truePositives + r.extra.length, 0);
    const gold = reports.reduce((s, r) => s + r.truePositives + r.missed.length, 0);
    const p = pred === 0 ? 1 : tp / pred, r = gold === 0 ? 1 : tp / gold;
    return { precision: p, recall: r, f1: p + r === 0 ? 0 : (2 * p * r) / (p + r), truePositives: tp, predicted: pred, gold };
  };
  const s = totals.support;
  const judged = s.supports + s.partial + s.no;
  const tk = totals.tickets;
  return {
    decisions: micro(totals.decisions),
    actionItems: micro(totals.actions),
    citationSupport: { judged, supports: s.supports / judged, partial: s.partial / judged, no: s.no / judged, judgeModel: JUDGE_MODEL },
    agenda: { accuracy: totals.agenda.total === 0 ? null : totals.agenda.correct / totals.agenda.total, items: totals.agenda.total, transitions: totals.agenda.byGold },
    voiceTickets: { precision: tk.tp + tk.fp === 0 ? 1 : tk.tp / (tk.tp + tk.fp), recall: tk.tp + tk.fn === 0 ? 1 : tk.tp / (tk.tp + tk.fn), ...tk },
    failedUpdates: totals.failedUpdates,
    matching: { rule: 'cosine >= 0.8 matches; < 0.4 does not; in between the judge decides', judgedPairs: judgedPairs.asked, judgedSame: judgedPairs.same, judgeModel: JUDGE_MODEL },
    meetings: per,
  };
}

// ── Contradictions ───────────────────────────────────────────────────────────────────
async function suiteContradictions() {
  const { createContradictionChecker } = await api('pipeline/contradict.js');
  const pairs = await load('contradictions');
  const gold = [], predicted = [], baseline = [], rows = [];
  for (const c of pairs) {
    let relation = 'consistent';
    const checker = createContradictionChecker({
      meetingId: MID, llm,
      similarDecisions: async () => [{ docId: `d-${c.id}`, title: c.earlier, createdAt: '2026-11-01T00:00:00Z', meetingId: null }],
      emit: (e) => { relation = e.relation; },
    });
    await checker.check({ decisions: [{ text: c.decision, segmentIds: ['s1'] }] });
    const sim = cosine(await vec(c.earlier), await vec(c.decision));
    gold.push(c.gold); predicted.push(relation); baseline.push(eval_.similarityRelationBaseline(sim, c.earlier, c.decision));
    rows.push({ id: c.id, gold: c.gold, predicted: relation, baseline: baseline.at(-1), similarity: Number(sim.toFixed(3)) });
  }
  const labels = ['contradicts', 'updates', 'consistent'];
  return { model: eval_.classification(labels, gold, predicted), baseline: eval_.classification(labels, gold, baseline), rows };
}

// ── Ticket agent ─────────────────────────────────────────────────────────────────────
const STOP = new Set(['the', 'a', 'an', 'to', 'for', 'and', 'of', 'on', 'in', 'is', 'with', 'will', 'we', 'be', 'it', 'this', 'that', 'by']);
/** GitHub search, approximated: open issues sharing a word with the query. Disclosed in the report. */
function fakeGitHub(existing) {
  const log = { searches: 0, created: 0, commented: [] };
  return {
    log,
    github: {
      repo: 'acme/app',
      async searchIssues(q) {
        log.searches += 1;
        const words = q.toLowerCase().split(/\W+/).filter((w) => w.length > 2 && !STOP.has(w));
        return existing
          .filter((i) => words.some((w) => `${i.title} ${i.body}`.toLowerCase().includes(w)))
          .map((i) => ({ number: i.number, title: i.title, url: `https://github.com/acme/app/issues/${i.number}`, body: i.body }));
      },
      async createIssue() { log.created += 1; return { number: 9999, url: 'https://github.com/acme/app/issues/9999' }; },
      async commentIssue(n) { log.commented.push(n); return { url: `https://github.com/acme/app/issues/${n}#c` }; },
      async labels() { return ['bug', 'backend', 'frontend']; },
    },
  };
}

async function suiteTickets() {
  const { createTicketAgent } = await api('pipeline/tickets.js');
  const scenarios = await load('tickets');
  const run = async (model) => {
    const rows = [];
    for (const t of scenarios) {
      const { github, log } = fakeGitHub(t.existing);
      const r = await createTicketAgent({ llm: model, github }).file(
        { text: t.item.text, owner: t.item.owner, segmentIds: [] },
        { meetingTitle: 'Eval meeting', meetingDate: '2026-11-14', dashboardUrl: null, lines: t.lines.map((l, i) => ({ id: `l${i}`, ...l })) },
      );
      const action = r.action === 'created' ? 'create' : r.action === 'commented' ? 'comment' : 'skip';
      const correct = action === t.gold.action && (action !== 'comment' || r.number === t.gold.number);
      rows.push({ id: t.id, gold: t.gold, got: { action, number: r.number ?? null }, correct, steps: r.steps, decidedBy: r.decidedBy, searches: log.searches });
    }
    const comments = rows.filter((r) => r.gold.action === 'comment');
    return {
      accuracy: rows.filter((r) => r.correct).length / rows.length,
      actions: eval_.classification(['create', 'comment', 'skip'], rows.map((r) => r.gold.action), rows.map((r) => r.got.action)),
      // A duplicate is a create where an issue already covered the item.
      duplicatesAvoided: comments.filter((r) => r.got.action !== 'create').length / Math.max(1, comments.length),
      wrongIssue: comments.filter((r) => r.got.action === 'comment' && r.got.number !== r.gold.number).length,
      meanSteps: rows.reduce((s, r) => s + r.steps, 0) / rows.length,
      fellBack: rows.filter((r) => r.decidedBy === 'fallback').length,
      rows,
    };
  };
  return { model: await run(llm), baseline: await run(null) };
}

// ── Run and write ────────────────────────────────────────────────────────────────────
const SUITES = { type: suiteType, notes: suiteNotes, contradictions: suiteContradictions, tickets: suiteTickets };
const chosen = suite === 'all' ? Object.keys(SUITES) : [suite];
const outDir = join(ROOT, 'docs', 'eval', 'results-v2');
await mkdir(outDir, { recursive: true });

for (const name of chosen) {
  if (!SUITES[name]) throw new Error(`unknown suite: ${name}`);
  const before = calls.length;
  const started = Date.now();
  console.log(`\n▶ ${name} (${split})`);
  const result = await SUITES[name]();
  const mine = calls.slice(before).filter((c) => c.model === MODEL);
  const ms = mine.filter((c) => c.ok).map((c) => c.ms);
  const meta = {
    suite: name, split, model: MODEL, ranAt: new Date().toISOString(), seconds: Math.round((Date.now() - started) / 1000),
    calls: { total: mine.length, failed: mine.filter((c) => !c.ok).length, rateLimitWaits, p50ms: Math.round(eval_.percentile(ms, 50)), p95ms: Math.round(eval_.percentile(ms, 95)) },
  };
  await writeFile(join(outDir, `${name}-${split}${run > 1 ? `-r${run}` : ''}.json`), JSON.stringify({ meta: { ...meta, run }, result }, null, 2));
  console.log(JSON.stringify(summary(name, result), null, 2), '\n', JSON.stringify(meta.calls));
}

function summary(name, r) {
  const pct = (x) => (x === null || x === undefined ? null : Math.round(x * 1000) / 10);
  if (name === 'type') return { accuracy: pct(r.model.accuracy), macroF1: pct(r.model.macroF1), baselineAccuracy: pct(r.baseline.accuracy), clearAccuracy: pct(r.clearOnly.accuracy), unclassified: r.unclassified };
  if (name === 'notes') return { decisions: { p: pct(r.decisions.precision), r: pct(r.decisions.recall) }, actionItems: { p: pct(r.actionItems.precision), r: pct(r.actionItems.recall) }, citationSupported: pct(r.citationSupport.supports), citationUnsupported: pct(r.citationSupport.no), agendaAccuracy: pct(r.agenda.accuracy), voiceTickets: { p: pct(r.voiceTickets.precision), r: pct(r.voiceTickets.recall) }, failedUpdates: r.failedUpdates };
  if (name === 'contradictions') return { accuracy: pct(r.model.accuracy), contradictsPrecision: pct(r.model.perClass.contradicts.precision), contradictsRecall: pct(r.model.perClass.contradicts.recall), baselineAccuracy: pct(r.baseline.accuracy), baselineContradictsPrecision: pct(r.baseline.perClass.contradicts.precision) };
  if (name === 'tickets') return { accuracy: pct(r.model.accuracy), duplicatesAvoided: pct(r.model.duplicatesAvoided), wrongIssue: r.model.wrongIssue, baselineAccuracy: pct(r.baseline.accuracy), baselineDuplicatesAvoided: pct(r.baseline.duplicatesAvoided) };
  return r;
}
