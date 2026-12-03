import { createServer as createHttpServer } from 'node:http';
import { consumeAsrHealth, consumeSourceStatus, createRedis, lastEntryMs, publishClosure, publishControl } from '@clausetrace/bus';
import { createServer } from './server.js';
import { ingestDocument } from './documents/ingest.js';
import { acceptedTerms } from './db/glossary-terms.js';
import { createTeamOrgResolver } from './glossary/team-org.js';
import { createGlossaryCache, EMPTY_GLOSSARY, RULES_CAP } from './glossary/cache.js';
import { suggestFromDocument, suggestFromMeeting, withSuggestions } from './glossary/suggest.js';
import { platformsFromEnv } from './integrations/config.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { attachGateway, type Gateway } from './socket/gateway.js';
import {
  citationLabel,
  statusForLevel,
  type ContradictionEvent,
  type MatchHistoricalEvent,
  type RecommendationsEvent,
  type ServerEvent,
  type TaskUpdateEvent,
} from '@clausetrace/shared';
import { createAuthenticator } from './auth/session.js';
import { createSocketAuth } from './auth/socket.js';
import { getMeeting, setMeetingType, setTitleIfUnchanged } from './db/meetings.js';
import { readSegmentsAfter } from './db/segments.js';
import { readNotes, saveLiveNotes, saveOutcomes } from './db/notes.js';
import { openTasksByPerson, syncEvents, type TaskSync } from './db/tasks.js';
import { getPlaybook } from '@clausetrace/playbooks';
import { chooseLlm, llmProviderNames } from './llm.js';
import { answerQuestion } from './qa.js';
import { createNotesEngine, type NotesEngine } from './pipeline/notes.js';
import { createClassifier, type Classifier } from './pipeline/classify.js';
import { createContradictionChecker, DOCUMENT_CANDIDATES, DOCUMENT_MIN_SIMILARITY, type ContradictionChecker } from './pipeline/contradict.js';
import { documentPassages, nearestPassages, readDocument, saveSummaryIfMissing } from './db/documents.js';
import { createDocumentSummarizer, SUMMARY_INPUT_PASSAGES } from './pipeline/document-summary.js';
import { loadEmbedder } from '@clausetrace/embed';
import { chooseGenerator, loadKeyterms, LlmPostmortemGenerator, warmTagger } from '@clausetrace/nlp';
import { search, type Match } from './retrieval/search.js';
import { recordConflict } from './db/conflicts.js';
import { createEnricher } from './pipeline/enrich.js';
import { startClosureConsumer } from './pipeline/closure.js';
import { logRedactions } from './db/entities.js';
import { setIncidentState } from './db/state.js';
import { meetingSnapshot } from './db/snapshot.js';
import { startConsumer, type ConsumerHandle } from './pipeline/consumer.js';
import { startEnrichmentQueue } from './pipeline/queue.js';
import { chooseExtractor, extractorEndpoint } from './pipeline/extractor-factory.js';
import { asrHealthEvent } from './pipeline/asr-health.js';
import {
  createMeetingCloser,
  createSourceEndWatcher,
  resumeOpenMeetings,
  sweepIdleMeetings,
  sweepStaleMeetings,
} from './pipeline/close.js';
import { createBriefer } from './pipeline/brief.js';
import { attachedDocuments, nearestAttachedPassages } from './db/meeting-documents.js';
import { MAX_PASSAGES, createPassageSelector } from './pipeline/notes-documents.js';
import { createTicketAgent } from './pipeline/tickets.js';
import { createTicketService, type TicketService } from './pipeline/ticket-service.js';
import { createGitHubClient } from './integrations/github.js';
import { briefMaterial, readAgenda, saveAgenda, saveBrief } from './db/briefs.js';
import { meetingActionItems, openActionItems } from './db/actions.js';
import { meetingKeyterms } from './db/glossary.js';

const port = Number(process.env.PORT ?? 8080);
const pool = createPool();
await runMigrations(pool);

// One ONNX session for the process. Loading it per request would put a multi-second
// initialisation in front of a search with a 2 s p95 budget.
const embedder = await loadEmbedder();

// Regex is the live default: the free tier cannot serve per-segment LLM calls inside
// the latency budget (§2.4), and a degraded extractor that runs beats a better one
// that cannot. The pipeline announces the degradation rather than hiding it.
const nerEndpoint = extractorEndpoint(process.env);
console.log(
  JSON.stringify({
    msg: 'ner configured',
    provider: process.env.NER_PROVIDER ?? 'regex',
    // Printed at startup so the operator can read back where transcript text goes,
    // rather than inferring it from which environment variables they set (§6).
    endpoint: nerEndpoint ?? 'none — nothing leaves this process',
  }),
);

const keyterms = await loadKeyterms();

// Each team's glossary, for repair and the notes prompt: per team, never shared, and
// refreshed on every edit (onGlossaryChanged) as well as when a meeting starts.
const glossaries = createGlossaryCache({
  load: (orgId) => acceptedTerms(pool, orgId, RULES_CAP),
  onError: (err) => console.error(JSON.stringify({ msg: 'glossary load failed' }), err),
});

// Notes and the meeting type need a model; without one a meeting still runs with
// transcript, entities and matches, which is announced here rather than discovered.
const llm = chooseLlm(process.env, (provider, err) =>
  console.error(JSON.stringify({ msg: 'llm provider failed', provider }), err),
);
console.log(JSON.stringify({ msg: 'llm configured', providers: llmProviderNames(process.env) }));

// Through the router when a model is configured: the same timeouts, fallback and egress
// rule as the live features. Without one, the deterministic template, so a closed
// meeting is documented whether or not a provider is reachable.
const postmortemGenerator =
  llm !== null ? new LlmPostmortemGenerator(llm) : chooseGenerator(process.env);

// A promise per meeting, because the engine starts from the stored notes: lines that
// arrive while those load are chained on behind it, in order, rather than dropped.
const notesEngines = new Map<string, Promise<NotesEngine>>();
const classifiers = new Map<string, Classifier>();
const checkers = new Map<string, ContradictionChecker>();
/** Per meeting, like lastMatches: what a reconnecting client needs, not persisted. */
const contradictions = new Map<string, ContradictionEvent[]>();

// The engines own no timers; one process-wide tick drives them all.
setInterval(() => {
  for (const engine of notesEngines.values()) void engine.then((e) => e.tick());
}, 5_000).unref();

// A consumer starts on demand — when a client subscribes to a meeting, or via
// POST /api/meetings/:id/consume. The Map makes both paths idempotent.
const consumers = new Map<string, ConsumerHandle>();

/**
 * The last match set broadcast per meeting, so a reconnecting client gets its
 * context rail back. Not persisted: matches are a view over the corpus at one moment,
 * and a restart should refill the rail on the next query rather than restore context
 * that may no longer hold.
 */
const lastMatches = new Map<string, MatchHistoricalEvent>();
/** The copilot's current advice per meeting, for the same reason and with the same lifetime. */
const lastRecommendations = new Map<string, RecommendationsEvent>();

function broadcast(event: ServerEvent): void {
  if (event.type === 'match:historical') lastMatches.set(event.meetingId, event);
  if (event.type === 'recommendations:update') lastRecommendations.set(event.meetingId, event);
  if (event.type === 'memory:contradiction') {
    contradictions.set(event.meetingId, [...(contradictions.get(event.meetingId) ?? []), event]);
    void getMeeting(pool, event.meetingId)
      .then((m) =>
        m === null
          ? undefined
          : recordConflict(pool, {
              orgId: m.orgId,
              meetingId: event.meetingId,
              decision: event.decision,
              segmentIds: event.segmentIds,
              relation: event.relation,
              reason: event.reason,
              againstDocId: event.previous.docId,
            }),
      )
      .catch((err) => console.error(JSON.stringify({ msg: 'conflict not recorded', meetingId: event.meetingId }), err));
  }
  gateway.broadcast(event);
}
/** gateway is assigned before the server takes requests; tasks change only after that. */
const broadcastTask = (event: TaskUpdateEvent): void => gateway.broadcastTask(event);
/** Called only with a sync that has already committed (the db functions return after commit). */
const announceSync = (sync: TaskSync | null): void => {
  try {
    if (sync !== null) for (const e of syncEvents(sync)) broadcastTask(e);
  } catch (err) {
    console.error(JSON.stringify({ msg: 'task announce failed' }), err);
  }
};
const controlRedis = createRedis();
let gateway: Gateway;

function consume(meetingId: string): void {
  if (consumers.has(meetingId)) return;

  // The handover raises the queue's floor, so the room is told that entities are
  // regex-only for the rest of this meeting rather than left to notice.
  const extractor = chooseExtractor(process.env, (err: unknown) => {
    console.error(JSON.stringify({ msg: 'ner fell back to regex', meetingId }), err);
    queue.raiseFloor(3);
  });

  // The team's sounds-like spellings, loaded before the first line arrives when it can be.
  // A failed lookup is retried from a later line (createTeamOrgResolver), not given up on.
  const team = createTeamOrgResolver({
    lookup: async () => (await getMeeting(pool, meetingId))?.orgId ?? null,
    onFound: (orgId) => {
      glossaries
        .refresh(orgId)
        .catch((err: unknown) => console.error(JSON.stringify({ msg: 'glossary load failed', meetingId }), err));
    },
    onError: (err) => console.error(JSON.stringify({ msg: 'glossary team lookup failed', meetingId }), err),
  });

  const enricher = createEnricher({
    pool,
    meetingId,
    extractor,
    keyterms,
    teamGlossary: () => {
      const orgId = team.get();
      return orgId === null ? EMPTY_GLOSSARY : glossaries.get(orgId);
    },
    search: (req) => search({ pool, embedder }, req),
    emit: broadcast,
    // A meeting that cannot be read is not searched unscoped: that would reach into
    // other teams' memory. Enrichment reports the error and the transcript carries on.
    scope: async () => {
      const meeting = await getMeeting(pool, meetingId);
      if (meeting === null) throw new Error(`meeting ${meetingId} not found`);
      return { orgId: meeting.orgId, meetingType: meeting.type };
    },
  });

  // Enrichment runs off the read loop (§2.4): the consumer hands segments over and
  // returns, and the queue decides from its own depth how much work each one gets.
  const queue: ReturnType<typeof startEnrichmentQueue> = startEnrichmentQueue({
    enrich: (segments, policy) => enricher.enrich(segments, policy),
    // Regex is a real reduction in capability, not a healthy state, so the reported
    // level never drops below it (§5.4 level 3).
    floorLevel: extractor.degraded ? 3 : 0,
    onLevel: (level) => {
      broadcast({
        type: 'pipeline:health',
        meetingId,
        seq: `${Date.now()}-0`,
        stage: 'ner',
        status: statusForLevel(level),
        degradeLevel: level,
      });
    },
  });

  if (llm !== null) {
    notesEngines.set(
      meetingId,
      Promise.all([readNotes(pool, meetingId), getMeeting(pool, meetingId)]).then(([initial, meeting]) =>
        createNotesEngine({
          meetingId,
          llm,
          initial,
          // The accepted glossary as the spelling reference (spec §3), from the same cache as repair.
          glossary: async () => (meeting ? glossaries.get(meeting.orgId).terms : []),
          // At most 3 short passages from this meeting's attached documents (spec §4):
          // local embeddings and an exact scan, no model call.
          documents: createPassageSelector({
            embed: (text) => embedder.embed(text),
            nearest: (embedding) => nearestAttachedPassages(pool, meetingId, embedding, MAX_PASSAGES),
          }),
          ...(meeting ? { startedAt: meeting.createdAt } : {}),
          filedTickets: async () =>
            (await meetingActionItems(pool, meetingId)).filter((a) => a.issue !== null).map((a) => a.text),
          // "Google Meet meeting" becomes what the meeting is about, once (CT-16).
          title: {
            read: async () => (await getMeeting(pool, meetingId))?.title ?? '',
            save: (from, to) => setTitleIfUnchanged(pool, meetingId, from, to),
            emit: broadcast,
          },
          playbook: async () =>
            getPlaybook((await getMeeting(pool, meetingId))?.type ?? 'brainstorm'),
          save: async (version, notes) => {
            announceSync(await saveLiveNotes(pool, meetingId, version, notes));
          },
          // "Make a ticket for that": filed while the room is still talking.
          onTicketRequested: (item) => {
            void tickets?.file(meetingId, item).catch((err: unknown) =>
              console.error(JSON.stringify({ msg: 'ticket failed', meetingId }), err),
            );
          },
          agenda: {
            read: () => readAgenda(pool, meetingId),
            save: (items) => saveAgenda(pool, meetingId, items),
            emit: broadcast,
          },
          recommendations: {
            emit: broadcast,
            conflicts: () =>
              (contradictions.get(meetingId) ?? []).map((c) => ({
                decision: c.decision,
                reason: c.reason,
                source:
                  c.previous.kind === 'document'
                    ? `${c.previous.title} (${citationLabel(c.previous.docKind, c.previous.locator)})`
                    : `the decision of ${c.previous.date}`,
              })),
          },
          // Every update may carry a decision the team has already made differently.
          emit: (event) => {
            broadcast(event);
            void checkers.get(meetingId)?.check(event.notes);
          },
          onError: (err) =>
            console.error(JSON.stringify({ msg: 'notes update failed', meetingId }), err),
        }),
      ),
    );
    checkers.set(
      meetingId,
      createContradictionChecker({
        meetingId,
        llm,
        similarDecisions: async (text) => {
          const meeting = await getMeeting(pool, meetingId);
          if (meeting === null) return [];
          return search(
            { pool, embedder },
            {
              situationText: text,
              entities: [],
              limit: 3,
              scope: { orgId: meeting.orgId, excludeMeetingId: meetingId, sources: ['DECISION'] },
            },
          );
        },
        // search() fuses by rank, so its signals are not cosines; nearestPassages scores
        // each passage with its real cosine. Documents attached to this meeting first.
        similarDocuments: async (text) => {
          const meeting = await getMeeting(pool, meetingId);
          if (meeting === null) return [];
          return nearestPassages(pool, meeting.orgId, await embedder.embed(text), DOCUMENT_CANDIDATES, {
            meetingId,
            minSimilarity: DOCUMENT_MIN_SIMILARITY,
          });
        },
        emit: broadcast,
        onError: (err) =>
          console.error(JSON.stringify({ msg: 'contradiction check failed', meetingId }), err),
      }),
    );
    classifiers.set(
      meetingId,
      createClassifier({
        meetingId,
        llm,
        currentSource: async () => (await getMeeting(pool, meetingId))?.typeSource ?? 'ai',
        setType: (type, confidence) => setMeetingType(pool, meetingId, type, 'ai', confidence),
        emit: broadcast,
        onError: (err) =>
          console.error(JSON.stringify({ msg: 'classify failed', meetingId }), err),
      }),
    );
  }

  consumers.set(
    meetingId,
    startConsumer({
      redis: createRedis(),
      pool,
      meetingId,
      group: 'api',
      consumer: `api-${process.pid}`,
      onEvent: (event) => {
        broadcast(event);
        if (event.type === 'transcript:segment') sourceEnds.audioResumed(meetingId);
        void notesEngines.get(meetingId)?.then((e) => e.add(event));
        void classifiers.get(meetingId)?.add(event);
      },
      prepare: (text) => enricher.prepare(text),
      enrich: (event) => queue.enqueue(event),
      onRedactions: (id, redactions) => logRedactions(pool, id, redactions),
    }),
  );
  console.log(JSON.stringify({ msg: 'consumer started', meetingId }));
}

/** GITHUB_ASSIGNEES="Priya=priya-gh,Dev=devk": the room's names to GitHub logins. */
function parseAssignees(raw: string | undefined): Record<string, string> {
  const map: Record<string, string> = {};
  for (const pair of (raw ?? '').split(',')) {
    const [name, login] = pair.split('=').map((s) => s.trim());
    if (name && login) map[name] = login;
  }
  return map;
}

const tickets: TicketService | undefined =
  process.env.GITHUB_TOKEN && process.env.GITHUB_REPO
    ? createTicketService({
        pool,
        agent: createTicketAgent({
          llm,
          github: createGitHubClient({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPO }),
          assignees: parseAssignees(process.env.GITHUB_ASSIGNEES),
        }),
        ...(process.env.PUBLIC_URL ? { publicUrl: process.env.PUBLIC_URL } : {}),
        emit: (event) => broadcast(event),
        onTaskChanged: broadcastTask,
      })
    : undefined;
console.log(JSON.stringify({ msg: 'tickets configured', github: tickets ? process.env.GITHUB_REPO : 'off (needs GITHUB_TOKEN and GITHUB_REPO)' }));

const briefer = createBriefer({
  llm,
  material: (orgId, excludeMeetingId) =>
    briefMaterial(pool, orgId, excludeMeetingId ? { excludeMeetingId } : {}),
  openItems: (orgId) => openActionItems(pool, orgId),
  openTasks: (orgId) => openTasksByPerson(pool, orgId),
  attached: (meetingId) => attachedDocuments(pool, meetingId),
  decisions: (orgId, topic, excludeMeetingId) =>
    search(
      { pool, embedder },
      {
        situationText: topic,
        entities: [],
        limit: 5,
        scope: { orgId, ...(excludeMeetingId ? { excludeMeetingId } : {}), sources: ['DECISION'] },
      },
    ),
});

const summarizer = createDocumentSummarizer({
  llm,
  read: (id) => readDocument(pool, id),
  passages: async (id) => (await documentPassages(pool, id, SUMMARY_INPUT_PASSAGES)).map((p) => p.text),
  save: async (id, text) => void (await saveSummaryIfMissing(pool, id, text)),
  onError: (documentId, err) => console.error(JSON.stringify({ msg: 'document summary failed', documentId }), err),
});

/** In the background: the meeting is open and the room is filling while this is written. */
async function briefMeeting(meetingId: string): Promise<void> {
  const meeting = await getMeeting(pool, meetingId);
  if (meeting === null) return;
  // Each attached document's summary first: one call each, shared with the attach hook.
  for (const d of await attachedDocuments(pool, meetingId)) {
    if (d.summary === null) await summarizer.ensure(d.id);
  }
  const brief = await briefer.brief({ orgId: meeting.orgId, topic: meeting.title, excludeMeetingId: meetingId, meetingId });
  await saveBrief(pool, meetingId, brief);
  broadcast({ type: 'brief:ready', meetingId, seq: `${Date.now()}-0`, brief });
}

const platforms = platformsFromEnv(process.env);

async function closePass(engine: NotesEngine, meetingId: string): Promise<void> {
  const rows = await readSegmentsAfter(pool, meetingId, null, 5000);
  await engine.closePass(
    rows
      .filter((r) => r.isFinal)
      .map((r) => ({
        type: 'transcript:segment' as const,
        meetingId,
        seq: r.seq,
        segmentId: r.externalId,
        speaker: r.speaker,
        text: r.text,
        isFinal: true,
        ts: r.ts,
      })),
  );
}

async function glossaryFor(meetingId: string): Promise<string[]> {
  const meeting = await getMeeting(pool, meetingId);
  if (meeting === null) return [];
  return meetingKeyterms(pool, { orgId: meeting.orgId, meetingId, agenda: await readAgenda(pool, meetingId) });
}

function meetingClosed(
  meetingId: string,
  channelId: string | null,
  info: { closedAt: string; reason: string },
): void {
  sourceEnds.forget(meetingId);
  broadcast({ type: 'meeting:closed', meetingId, seq: `${Date.now()}-0`, closedAt: info.closedAt, reason: info.reason });
  void publishControl(controlRedis, { type: 'leave', meetingId, channelId }).catch(
    (err: unknown) => console.error(JSON.stringify({ msg: 'leave publish failed' }), err),
  );
  // The last words count: notes are brought up to date before the decisions and
  // action items they hold are written to memory.
  const engine = notesEngines.get(meetingId);
  notesEngines.delete(meetingId);
  classifiers.delete(meetingId);
  checkers.delete(meetingId);
  // The glossary page's suggestions (spec §3): regex over the final lines, no model, and
  // nothing waits on it, for every kind of close.
  void suggestFromMeeting(pool, meetingId)
    .then((terms) => {
      if (terms > 0) console.log(JSON.stringify({ msg: 'glossary suggested', meetingId, terms }));
    })
    .catch((err: unknown) =>
      console.error(JSON.stringify({ msg: 'glossary suggestion failed', source: 'meeting', meetingId }), err),
    );
  // A meeting left open for half a day by a crash: closed, but no model is spent on it.
  if (info.reason === 'stale') {
    void saveOutcomes(pool, meetingId)
      .then((saved) => announceSync(saved.tasks))
      .catch((err: unknown) =>
      console.error(JSON.stringify({ msg: 'outcomes failed', meetingId }), err),
    );
    console.log(JSON.stringify({ msg: 'stale meeting closed without a summary', meetingId }));
    return;
  }
  if (engine === undefined) {
    console.log(JSON.stringify({ msg: 'notes close pass skipped', meetingId, why: llm === null ? 'no model configured' : 'no notes engine running' }));
  }
  // Then one pass over the whole final transcript adds what the rolling notes missed
  // (CT-02): the only model calls made at close beyond the summary, which waits for it.
  void (engine === undefined ? Promise.resolve() : engine.then((e) =>
        e.flush().then(() =>
          closePass(e, meetingId).catch((err: unknown) =>
            console.error(JSON.stringify({ msg: 'notes close pass failed', meetingId }), err),
          ),
        ),
      ))
    .then(() => saveOutcomes(pool, meetingId))
    .then((saved) => {
      announceSync(saved.tasks);
      console.log(JSON.stringify({ msg: 'outcomes saved', meetingId, decisions: saved.decisions, actionItems: saved.actionItems }));
    })
    .catch((err: unknown) =>
      console.error(JSON.stringify({ msg: 'outcomes failed', meetingId }), err),
    )
    // Durable: the post-mortem or summary survives an api restart mid-generation,
    // and it is queued only once the final notes it reads are stored. `finally`, so
    // a failed outcomes write never leaves a closed meeting undocumented.
    .finally(
      () =>
        void publishClosure(controlRedis, { meetingId }).catch((err: unknown) =>
          console.error(JSON.stringify({ msg: 'closure enqueue failed', meetingId }), err),
        ),
    );
}

const closer = createMeetingCloser({ pool, recall: platforms.recall, onClosed: meetingClosed });

/** The worker saw the bot's audio socket close: close after a grace unless audio returns. */
const sourceEnds = createSourceEndWatcher({
  close: async (meetingId) => {
    const meeting = await getMeeting(pool, meetingId);
    if (meeting !== null && meeting.closedAt === null) await closer(meeting, 'socket');
  },
});

// The safety net: a live meeting nobody has spoken in for 10 minutes is closed. Activity
// is judged by the worker's stream as well as by saved lines (review I1).
const activityRedis = createRedis();
const sweepOptions = { lastActivityMs: (meetingId: string) => lastEntryMs(activityRedis, meetingId) };
setInterval(() => {
  void sweepIdleMeetings(pool, closer, sweepOptions)
    .then(() => sweepStaleMeetings(pool, closer, sweepOptions))
    .catch((err: unknown) => console.error(JSON.stringify({ msg: 'idle sweep failed' }), err));
}, 60_000).unref();

const authSecret = process.env.AUTH_JWT_SECRET;
const allowLinks = process.env.AUTH_ALLOW_LINKS === 'on';
// One authenticator for both doors, so removing someone clears the cache the socket reads too.
const authenticator =
  authSecret === undefined || authSecret === '' ? null : createAuthenticator({ secret: authSecret, pool, allowLinks });

const httpServer = createHttpServer(
  createServer({
    pool,
    ...(authenticator ? { authenticator } : {}),
    allowLinks,
    // gateway is assigned below, before the server accepts its first request.
    onMemberRemoved: (userId, orgId) => gateway.disconnectUser(userId, orgId),
    documents: withSuggestions(
      {
        ingest: (orgId, filename, bytes, kind) =>
          ingestDocument({ pool, embedder }, { orgId, filename, bytes, ...(kind ? { kind } : {}) }),
      },
      (orgId, documentId) => suggestFromDocument(pool, orgId, documentId),
      (err) => console.error(JSON.stringify({ msg: 'glossary suggestion failed', source: 'document' }), err),
    ),
    onGlossaryChanged: (orgId) =>
      void glossaries.refresh(orgId).catch((err: unknown) =>
        console.error(JSON.stringify({ msg: 'glossary reload failed', orgId }), err),
      ),
    onConsume: consume,
    search: (req) => search({ pool, embedder }, req),
    ask: (q) => answerQuestion({ llm, search: (req) => search({ pool, embedder }, req) }, q),
    brief: (q) => briefer.brief(q),
    // On attach, one call makes each new document's summary (spec §4); the brief waits for it.
    onDocumentsAttached: (_meetingId, ids) => {
      for (const id of ids) void summarizer.ensure(id);
    },
    onTaskChanged: broadcastTask,
    ...(tickets ? { tickets } : {}),
    onAgendaChanged: (meetingId, items) =>
      broadcast({ type: 'agenda:update', meetingId, seq: `${Date.now()}-0`, items }),
    platforms,
    onMeetingOpened: (meetingId, channelId, platform) => {
      consume(meetingId);
      // The team's glossary rides along, so Deepgram expects the team's own terms (CT-04).
      // A glossary that cannot be read is no reason to keep the room waiting for audio.
      void glossaryFor(meetingId)
        .catch((err: unknown) => {
          console.error(JSON.stringify({ msg: 'glossary failed', meetingId }), err);
          return [] as string[];
        })
        .then((keyterms) =>
          publishControl(controlRedis, {
            type: 'join',
            meetingId,
            channelId,
            ...platform,
            ...(keyterms.length > 0 ? { keyterms } : {}),
          }),
        )
        .catch((err: unknown) => console.error(JSON.stringify({ msg: 'join publish failed' }), err));
      void briefMeeting(meetingId).catch((err: unknown) =>
        console.error(JSON.stringify({ msg: 'brief failed', meetingId }), err),
      );
    },
    closer,
    onMeetingTypeChanged: (meetingId, type) =>
      broadcast({
        type: 'meeting:type',
        meetingId,
        seq: `${Date.now()}-0`,
        meetingType: type,
        source: 'user',
        confidence: null,
        reason: null,
      }),
  }),
);
console.log(
  JSON.stringify({
    msg: 'auth configured',
    mode: authenticator === null ? 'open (development)' : 'accounts',
    legacyLinks: allowLinks ? 'on' : 'off',
  }),
);

gateway = attachGateway(httpServer, {
  pool,
  onSubscribe: consume,
  // The socket runs the same check as the HTTP middleware, from the same cache.
  // Without a secret every client is permitted, which is the development posture.
  ...(authenticator ? createSocketAuth(pool, authenticator) : {}),
  // Broadcast rather than reply: the commander who clicked applies the change through
  // the same reducer as everyone else, so there is exactly one path that moves state
  // on a client and it is the authoritative one.
  onSetState: async (req) => {
    const change = await setIncidentState(pool, req.meetingId, req.state, req.actor);
    if (!change.changed) return;
    broadcast({
      type: 'meeting:state',
      meetingId: req.meetingId,
      seq: `${Date.now()}-0`,
      state: change.state,
      since: change.since,
      actor: change.actor,
    });
  },
  snapshot: (meetingId) =>
    meetingSnapshot(
      pool,
      meetingId,
      lastMatches.get(meetingId) ?? null,
      contradictions.get(meetingId) ?? [],
      lastRecommendations.get(meetingId) ?? null,
    ),
});

startClosureConsumer({
  redis: createRedis(),
  group: 'closure',
  consumer: `api-${process.pid}`,
  pool,
  embedder,
  generator: postmortemGenerator,
  llm,
  search: (req) => search({ pool, embedder }, req),
  emit: broadcast,
});

// §5.4 level 4. The worker knows the audio stopped; this is what turns that into
// something the room can see, instead of a transcript that quietly ends.
void (async () => {
  const redis = createRedis();
  for await (const entry of consumeAsrHealth(redis, 'api-asr-health', `api-${process.pid}`, 5000)) {
    broadcast(asrHealthEvent(entry.report, entry.seq));
    console.log(JSON.stringify({ msg: 'asr health', ...entry.report }));
  }
})().catch((err: unknown) =>
  console.error(JSON.stringify({ msg: 'asr health consumer failed' }), err),
);

void (async () => {
  const redis = createRedis();
  for await (const entry of consumeSourceStatus(redis, 'api-source-status', `api-${process.pid}`, 5000)) {
    console.log(JSON.stringify({ msg: 'source status', ...entry.report }));
    if (entry.report.status === 'ENDED') sourceEnds.sourceEnded(entry.report.meetingId);
    else sourceEnds.audioResumed(entry.report.meetingId);
  }
})().catch((err: unknown) =>
  console.error(JSON.stringify({ msg: 'source status consumer failed' }), err),
);

// A restart must not stop live meetings' lines being saved: their consumers start again
// now, not when someone next opens the dashboard (review I1).
void resumeOpenMeetings(pool, consume).catch((err: unknown) =>
  console.error(JSON.stringify({ msg: 'resume open meetings failed' }), err),
);

// Before listening. Loading the tagger's lexicon blocks the thread for 2-5 s; done after
// listen, every room reconnecting after a restart sat frozen through it. Before, they
// simply retry until the api is up, which is what they do during any restart anyway.
warmTagger();
httpServer.listen(port, () => {
  console.log(JSON.stringify({ msg: 'api listening', port }));
});
