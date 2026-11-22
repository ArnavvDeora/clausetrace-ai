/**
 * Figure harness — NOT part of the shipped app.
 *
 * Renders the real dashboard (same components, same store, same stylesheet) against
 * a scripted meeting, so the report can carry a screenshot of the actual interface
 * rather than a redrawing of it. No socket, no api: the store is seeded through the
 * same reducer the socket would have used, and `fetch` is stubbed for the header's
 * metadata call.
 *
 * Served at /mockup.html by the dev server. Shot by scripts/shoot-ui.mjs.
 */
import { StrictMode, useEffect, useState, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import type { EntityType, ServerEvent } from '@clausetrace/shared';
import { useMeetingStore } from './store/meetingStore.js';
import { MeetingView } from './views/MeetingView.js';
import { Sidebar } from './shell/Sidebar.js';
import { fetchMeetings, type MeetingListItem } from './api.js';
import { useTheme } from './theme.js';
import './index.css';

const MEETING_ID = '7f3a91c4-2d18-4b6e-9c05-1ea7d8b30f42';
const OPENED_AT = new Date(Date.now() - 22 * 60_000 - 41_000).toISOString();

// ── the call ────────────────────────────────────────────────────────────────────

const SCRIPT: Array<{ speaker: string; text: string; interim?: boolean }> = [
  {
    speaker: 'Priya',
    text: 'Okay, we are live. Checkout is throwing on about a third of attempts since 14:02.',
  },
  {
    speaker: 'Marcus',
    text: 'Confirmed on my side — payment-svc is returning ERR_5011 on POST /api/v2/checkout/confirm.',
  },
  {
    speaker: 'Priya',
    text: 'How many of those are we seeing per minute?',
  },
  {
    speaker: 'Devika',
    text: 'Roughly nine hundred a minute. The error rate on checkout-api climbed with it.',
  },
  {
    speaker: 'Marcus',
    text: 'The trace bottoms out in src/payments/gateway.ts, line 214 — a timeout waiting on the acquirer.',
  },
  {
    speaker: 'Devika',
    text: 'That is at PaymentGateway.confirm (gateway.ts:214), same frame every time.',
  },
  {
    speaker: 'Priya',
    text: 'Did anything ship into payment-svc this afternoon?',
  },
  {
    speaker: 'Marcus',
    text: 'Release 4.8.1 went out at 13:54. Connection pool size changed in that one.',
  },
  {
    speaker: 'Devika',
    text: 'Then the pool is starved and every ERR_5011 is a queued request giving up.',
  },
  {
    speaker: 'Priya',
    text: 'Any errors on the read path, or is this only /api/v2/checkout/confirm?',
  },
  {
    speaker: 'Marcus',
    text: 'Only the confirm call. Cart and catalogue are clean, checkout-api itself is healthy.',
  },
  {
    speaker: 'Devika',
    text: 'I can raise the pool back by hand, but a config push takes eleven minutes to roll.',
  },
  {
    speaker: 'Priya',
    text: 'Let us roll payment-svc back to 4.8.0 and watch the error rate for five minutes.',
    interim: true,
  },
];

/** Shown by the header once closure has produced a document (?postmortem=1). */
const POSTMORTEM = {
  summary: 'Checkout confirmations failed for 26 minutes after a connection-pool regression',
  symptoms:
    'From 14:02, roughly one in three checkout confirmations returned ERR_5011. Peak error volume was about 900 per minute on POST /api/v2/checkout/confirm. The read path was unaffected.',
  rootCause:
    'Release 4.8.1 of payment-svc reduced the acquirer connection pool. Under afternoon load every connection was checked out and confirmations queued past their 3s deadline, surfacing as a timeout in PaymentGateway.confirm at src/payments/gateway.ts:214.',
  resolution:
    'payment-svc was rolled back to 4.8.0. The error rate returned to baseline within four minutes and stayed there through a five-minute monitoring window before the incident was closed.',
  timeline: [
    { ts: '14:02', text: 'Checkout error rate crosses the alerting threshold; incident opened as SEV-1.' },
    { ts: '14:06', text: 'ERR_5011 identified on the confirm endpoint; payment-svc named as the failing service.' },
    { ts: '14:11', text: 'Stack frame traced to PaymentGateway.confirm; release 4.8.1 correlated with onset.' },
    { ts: '14:17', text: 'Rollback to 4.8.0 begins.' },
    { ts: '14:21', text: 'Error rate returns to baseline; state moved to MONITORING.' },
    { ts: '14:28', text: 'Incident resolved and closed.' },
  ],
  actionItems: [
    'Re-ship the pool change with the size raised from 8 to 32, behind a load test.',
    'Derive pool size from replica count rather than a per-process constant.',
    'Add a circuit breaker around PaymentGateway.confirm so acquirer latency sheds load instead of queueing.',
    'Alert on pool saturation directly, not only on the downstream error rate.',
  ],
  affectedServices: ['payment-svc', 'checkout-api'],
  generatedBy: 'llm',
  generatedAt: '2026-04-14T14:29:06Z',
};

const ENTITY_VALUES: Array<{ id: string; type: EntityType; value: string; confidence: number }> = [
  { id: 'e-err-5011', type: 'ERROR_CODE', value: 'ERR_5011', confidence: 0.97 },
  { id: 'e-svc-payment', type: 'SERVICE_NAME', value: 'payment-svc', confidence: 0.95 },
  { id: 'e-svc-checkout', type: 'SERVICE_NAME', value: 'checkout-api', confidence: 0.91 },
  { id: 'e-ep-confirm', type: 'API_ENDPOINT', value: '/api/v2/checkout/confirm', confidence: 0.93 },
  { id: 'e-file-gateway', type: 'FILE_PATH', value: 'src/payments/gateway.ts', confidence: 0.89 },
  { id: 'e-stack-confirm', type: 'STACK_TRACE', value: 'PaymentGateway.confirm (gateway.ts:214)', confidence: 0.84 },
];

const MATCHES = [
  {
    docId: 'inc-2024-11-payments-pool',
    title: 'Payment confirmations timing out after connection-pool resize',
    similarity: 0.91,
    rootCause:
      'A release halved the acquirer connection pool. Under afternoon load every checked-out connection was busy and new confirmations queued past their 3s deadline.',
    resolution:
      'Rolled payment-svc back to the previous release, then re-shipped the pool change with the size raised from 8 to 32. Error rate fell to zero within four minutes of the rollback.',
    date: '2024-11-19',
    signals: ['entity:ERR_5011', 'entity:payment-svc', 'semantic'],
    source: 'MEETING' as const,
  },
  {
    docId: 'inc-2025-03-checkout-acquirer',
    title: 'Checkout 5xx spike traced to acquirer latency, not to us',
    similarity: 0.78,
    rootCause:
      'The upstream acquirer degraded without opening its status page. Our timeouts were tuned for a 400ms p99 that had become 2.8s.',
    resolution:
      'Raised the gateway timeout to 6s and shed non-essential retries. The permanent fix was a circuit breaker around PaymentGateway.confirm.',
    date: '2025-03-07',
    signals: ['entity:/api/v2/checkout/confirm', 'lexical'],
    source: 'MEETING' as const,
  },
  {
    docId: 'pub-gitlab-2023-pgbouncer',
    title: 'Pool exhaustion in a payments path after a deploy (public post-mortem)',
    similarity: 0.72,
    rootCause:
      'Pool sizing was computed per process but the deploy doubled the process count, so the database saw twice the connections and starved the payment workers.',
    resolution:
      'Reverted the deploy and made pool size a function of replica count rather than a constant.',
    date: '2023-08-24',
    signals: ['semantic', 'lexical'],
    source: 'MINED_PUBLIC' as const,
  },
  {
    docId: 'pub-stripe-2022-timeout',
    title: 'Elevated confirmation errors during a gateway rollout',
    similarity: 0.64,
    rootCause: '',
    resolution: '',
    date: '2022-05-11',
    signals: ['semantic'],
    source: 'MINED_PUBLIC' as const,
  },
  {
    docId: 'inc-2024-06-cart-latency',
    title: 'Cart latency regression after payment-svc 4.6 rollout',
    similarity: 0.61,
    rootCause: '',
    resolution: '',
    date: '2024-06-02',
    signals: ['entity:payment-svc'],
    source: 'MEETING' as const,
  },
];

// ── seeding ─────────────────────────────────────────────────────────────────────

const params = new URLSearchParams(window.location.search);
/** The post-mortem figure: the meeting is closed and the document exists. */
const CLOSED = params.get('postmortem') === '1';

let seq = 0;
const nextSeq = (): string => String(++seq).padStart(6, '0');

function buildEvents(): ServerEvent[] {
  const segments = SCRIPT.map((line, i) => ({
    type: 'transcript:segment' as const,
    meetingId: MEETING_ID,
    seq: nextSeq(),
    segmentId: `seg-${String(i).padStart(3, '0')}`,
    speaker: line.speaker,
    text: line.text,
    isFinal: line.interim !== true,
    ts: new Date(Date.parse(OPENED_AT) + i * 90_000).toISOString(),
  }));

  // Offsets are found rather than hand-counted, so the highlight always lands on the
  // exact words even when the script above is edited.
  const entities = ENTITY_VALUES.map((entity) => ({
    type: 'entity:extracted' as const,
    meetingId: MEETING_ID,
    seq: nextSeq(),
    entityId: entity.id,
    entityType: entity.type,
    value: entity.value,
    confidence: entity.confidence,
    mentions: segments.flatMap((segment) => {
      const found: Array<{ segmentId: string; charStart: number; charEnd: number }> = [];
      let from = segment.text.indexOf(entity.value);
      while (from !== -1) {
        found.push({
          segmentId: segment.segmentId,
          charStart: from,
          charEnd: from + entity.value.length,
        });
        from = segment.text.indexOf(entity.value, from + entity.value.length);
      }
      return found;
    }),
  }));

  return [
    ...segments,
    ...entities,
    {
      type: 'match:historical',
      meetingId: MEETING_ID,
      seq: nextSeq(),
      queryId: 'q-0007',
      matches: MATCHES,
    },
    {
      type: 'meeting:state',
      meetingId: MEETING_ID,
      seq: nextSeq(),
      state: CLOSED ? 'RESOLVED' : 'INVESTIGATING',
      since: OPENED_AT,
      actor: 'priya',
    },
    {
      type: 'pipeline:health',
      meetingId: MEETING_ID,
      seq: nextSeq(),
      stage: 'asr',
      status: 'OK',
      degradeLevel: 0,
    },
    {
      type: 'notes:update',
      meetingId: MEETING_ID,
      seq: nextSeq(),
      version: 3,
      notes: {
        impact: [
          { text: 'About one in three checkout confirmations fail with ERR_5011 since 14:02.', segmentIds: ['seg-000', 'seg-001'] },
          { text: 'Read path (cart, catalogue) is unaffected.', segmentIds: ['seg-010'] },
        ],
        hypotheses: [
          { text: 'Release 4.8.1 shrank the acquirer connection pool, starving confirm calls.', segmentIds: ['seg-004', 'seg-008'] },
        ],
        decisions: [
          { text: 'Roll payment-svc back to 4.8.0 and watch the error rate for five minutes.', segmentIds: ['seg-012'] },
          { text: 'Skip the config push and raise the pool by hand.', segmentIds: ['seg-011'] },
        ],
        action_items: [
          { text: 'Roll back payment-svc to 4.8.0', owner: 'Devika', segmentIds: ['seg-012'] },
          { text: 'Add a pool-saturation alert to payment-svc', owner: 'Marcus', segmentIds: ['seg-008'] },
        ],
      },
    },
    {
      type: 'agenda:update',
      meetingId: MEETING_ID,
      seq: nextSeq(),
      items: [
        { text: 'Find the root cause of the checkout failures', status: 'decided', segmentIds: ['seg-004'] },
        { text: 'Agree the mitigation', status: 'discussed', segmentIds: ['seg-012'] },
        { text: 'Check the SLA impact', status: 'pending', segmentIds: [] },
      ],
    },
    {
      type: 'memory:contradiction',
      meetingId: MEETING_ID,
      seq: nextSeq(),
      decision: 'Skip the config push and raise the pool by hand.',
      segmentIds: ['seg-011'],
      relation: 'contradicts',
      reason: 'The runbook forbids hand edits to production pool sizes during an incident.',
      previous: {
        docId: 'doc-runbook-3',
        title: 'payments-runbook.md · Change control',
        date: '2026-11-02',
        meetingId: null,
        kind: 'document',
        locator: 'Change control',
        excerpt: 'Production pool sizes are changed only through a reviewed config push, never by hand, including during incidents.',
      },
    },
    {
      type: 'ticket:filed',
      meetingId: MEETING_ID,
      seq: nextSeq(),
      text: 'Roll back payment-svc to 4.8.0',
      action: 'created',
      number: 412,
      url: 'https://github.com/example/payments/issues/412',
      reason: null,
    },
    {
      type: 'recommendations:update',
      meetingId: MEETING_ID,
      seq: nextSeq(),
      items: [
        {
          id: 'r-runbook',
          kind: 'advice',
          text: 'Raise the pool through a reviewed config push rather than by hand, so the change matches the runbook.',
          segmentIds: ['seg-011'],
        },
        {
          id: 'r-sla',
          kind: 'agenda',
          text: 'Nobody has checked the SLA impact of 26 minutes of failed confirmations yet.',
          segmentIds: ['seg-003'],
          agendaItem: 'SLA impact review',
        },
      ],
    },
    // Advice belongs to a live meeting; a closed one has nowhere left to be advised to.
    ...(CLOSED
      ? ([
          {
            type: 'postmortem:ready',
            meetingId: MEETING_ID,
            seq: nextSeq(),
            postmortemId: 'pm-7f3a91c4',
          },
        ] as ServerEvent[])
      : ([
          {
            type: 'state:suggested',
            meetingId: MEETING_ID,
            seq: nextSeq(),
            suggestedState: 'MITIGATING',
            rationale: 'The call has moved from diagnosis to a rollback of payment-svc 4.8.1.',
          },
        ] as ServerEvent[])),
  ];
}

const ORG_ID = '11111111-2222-4333-8444-555555555555';
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Every call the shell makes, answered locally so the figure needs no api. */
window.fetch = (async (input: RequestInfo | URL) => {
  const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.endsWith('/postmortem')) return CLOSED ? json(POSTMORTEM) : new Response(null, { status: 404 });
  if (url.includes('/api/integrations')) return json({ github: true });
  if (url.includes('/api/action-items')) {
    return json([
      {
        id: 'a-9',
        text: 'Raise the Redis pool ceiling on auth-gateway',
        owner: 'Marcus',
        meetingId: 'm-2',
        meetingTitle: 'Oct 14 checkout pool exhaustion',
        createdAt: '2026-10-14T10:00:00.000Z',
      },
    ]);
  }
  if (url.includes('/api/documents')) {
    return json([
      { id: 'd1', filename: 'payments-runbook.md', mime: 'text/markdown', bytes: 31000, pages: null, passages: 19, uploadedAt: '2026-11-19T10:00:00.000Z' },
      { id: 'd2', filename: 'SLA-guide.pdf', mime: 'application/pdf', bytes: 412000, pages: 6, passages: 24, uploadedAt: '2026-11-21T10:00:00.000Z' },
    ]);
  }
  if (url.includes('/api/meetings?')) {
    const day = 86_400_000;
    return json([
      { id: MEETING_ID, title: 'Checkout failures — payment-svc', type: 'incident', createdAt: OPENED_AT, closedAt: CLOSED ? OPENED_AT : null, summary: null },
      { id: 'm-2', title: 'Q4 sprint planning', type: 'planning', createdAt: new Date(Date.now() - day).toISOString(), closedAt: new Date().toISOString(), summary: null },
      { id: 'm-3', title: 'Backend daily standup', type: 'standup', createdAt: new Date(Date.now() - 3 * day).toISOString(), closedAt: new Date().toISOString(), summary: null },
    ]);
  }
  return json({
    id: MEETING_ID,
    orgId: ORG_ID,
    title: 'Checkout failures — payment-svc',
    severity: 'SEV-1',
    state: CLOSED ? 'RESOLVED' : 'INVESTIGATING',
    createdAt: OPENED_AT,
  });
}) as typeof window.fetch;

const store = useMeetingStore.getState();
for (const event of buildEvents()) store.enqueue(event);
store.flush();
store.setConnection('live');

// A followed entity, because the transcript's focus behaviour is one of the things
// the figures are meant to show. Off by default; ?focus=on for that figure.
if (params.get('focus') === 'on') store.focusEntity('e-err-5011');

/** The real shell around the real meeting view, as a team member would see it. */
function Mockup(): JSX.Element {
  const { theme, toggle } = useTheme();
  const [meetings, setMeetings] = useState<MeetingListItem[] | null>(null);
  useEffect(() => {
    void fetchMeetings('http://localhost:8080', ORG_ID).then(setMeetings);
  }, []);
  return (
    <div className="flex h-screen bg-ink text-fg">
      <Sidebar
        route={{ view: 'meeting', meetingId: MEETING_ID }}
        open
        onToggleOpen={() => undefined}
        meetings={meetings}
        documentCount={2}
        theme={theme}
        onToggleTheme={toggle}
      />
      <div className="min-w-0 flex-1">
        <MeetingView apiUrl="http://localhost:8080" meetingId={MEETING_ID} theme={theme} onToggleTheme={toggle} />
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Mockup />
  </StrictMode>,
);
