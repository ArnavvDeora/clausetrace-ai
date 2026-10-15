/**
 * Figure harness — NOT part of the shipped app.
 *
 * Renders the real dashboard (same components, same store, same stylesheet) against
 * a scripted incident, so the report can carry a screenshot of the actual interface
 * rather than a redrawing of it. No socket, no api: the store is seeded through the
 * same reducer the socket would have used, and `fetch` is stubbed for the header's
 * metadata call.
 *
 * Served at /mockup.html by the dev server. Shot by scripts/shoot-ui.mjs.
 */
import { StrictMode, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import type { EntityType, ServerEvent } from '@clausetrace/shared';
import { IncidentHeader } from './components/IncidentHeader.js';
import { TranscriptPanel } from './panels/TranscriptPanel.js';
import { MatchesPanel } from './panels/MatchesPanel.js';
import { EntitiesPanel } from './panels/EntitiesPanel.js';
import { useIncidentStore } from './store/incidentStore.js';
import './index.css';

const INCIDENT_ID = '7f3a91c4-2d18-4b6e-9c05-1ea7d8b30f42';
const OPENED_AT = new Date(Date.now() - 22 * 60_000 - 41_000).toISOString();

// ── the call ────────────────────────────────────────────────────────────────────

const SCRIPT: Array<{ speaker: string; text: string; interim?: boolean }> = [
  {
    speaker: 'PRIYA',
    text: 'Okay, we are live. Checkout is throwing on about a third of attempts since 14:02.',
  },
  {
    speaker: 'MARCUS',
    text: 'Confirmed on my side — payment-svc is returning ERR_5011 on POST /api/v2/checkout/confirm.',
  },
  {
    speaker: 'PRIYA',
    text: 'How many of those are we seeing per minute?',
  },
  {
    speaker: 'DEVIKA',
    text: 'Roughly nine hundred a minute. The error rate on checkout-api climbed with it.',
  },
  {
    speaker: 'MARCUS',
    text: 'The trace bottoms out in src/payments/gateway.ts, line 214 — a timeout waiting on the acquirer.',
  },
  {
    speaker: 'DEVIKA',
    text: 'That is at PaymentGateway.confirm (gateway.ts:214), same frame every time.',
  },
  {
    speaker: 'PRIYA',
    text: 'Did anything ship into payment-svc this afternoon?',
  },
  {
    speaker: 'MARCUS',
    text: 'Release 4.8.1 went out at 13:54. Connection pool size changed in that one.',
  },
  {
    speaker: 'DEVIKA',
    text: 'Then the pool is starved and every ERR_5011 is a queued request giving up.',
  },
  {
    speaker: 'PRIYA',
    text: 'Any errors on the read path, or is this only /api/v2/checkout/confirm?',
  },
  {
    speaker: 'MARCUS',
    text: 'Only the confirm call. Cart and catalogue are clean, checkout-api itself is healthy.',
  },
  {
    speaker: 'DEVIKA',
    text: 'I can raise the pool back by hand, but a config push takes eleven minutes to roll.',
  },
  {
    speaker: 'PRIYA',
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
    source: 'INCIDENT' as const,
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
    source: 'INCIDENT' as const,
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
    source: 'INCIDENT' as const,
  },
];

// ── seeding ─────────────────────────────────────────────────────────────────────

const params = new URLSearchParams(window.location.search);
/** The post-mortem figure: the incident is closed and the document exists. */
const CLOSED = params.get('postmortem') === '1';

let seq = 0;
const nextSeq = (): string => String(++seq).padStart(6, '0');

function buildEvents(): ServerEvent[] {
  const segments = SCRIPT.map((line, i) => ({
    type: 'transcript:segment' as const,
    incidentId: INCIDENT_ID,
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
    incidentId: INCIDENT_ID,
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
      incidentId: INCIDENT_ID,
      seq: nextSeq(),
      queryId: 'q-0007',
      matches: MATCHES,
    },
    {
      type: 'incident:state',
      incidentId: INCIDENT_ID,
      seq: nextSeq(),
      state: CLOSED ? 'RESOLVED' : 'INVESTIGATING',
      since: OPENED_AT,
      actor: 'priya',
    },
    {
      type: 'pipeline:health',
      incidentId: INCIDENT_ID,
      seq: nextSeq(),
      stage: 'asr',
      status: 'OK',
      degradeLevel: 0,
    },
    // Advice belongs to a live incident; a closed one has nowhere left to be advised to.
    ...(CLOSED
      ? ([
          {
            type: 'postmortem:ready',
            incidentId: INCIDENT_ID,
            seq: nextSeq(),
            postmortemId: 'pm-7f3a91c4',
          },
        ] as ServerEvent[])
      : ([
          {
            type: 'state:suggested',
            incidentId: INCIDENT_ID,
            seq: nextSeq(),
            suggestedState: 'MITIGATING',
            rationale: 'The call has moved from diagnosis to a rollback of payment-svc 4.8.1.',
          },
        ] as ServerEvent[])),
  ];
}

/** The header's only network call, answered locally so the figure needs no api. */
window.fetch = (async (input: RequestInfo | URL) => {
  const url = String(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.endsWith('/postmortem')) {
    return CLOSED
      ? new Response(JSON.stringify(POSTMORTEM), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      : new Response(null, { status: 404 });
  }
  return new Response(
    JSON.stringify({
      id: INCIDENT_ID,
      title: 'Checkout failures — payment-svc',
      severity: 'SEV-1',
      state: CLOSED ? 'RESOLVED' : 'INVESTIGATING',
      createdAt: OPENED_AT,
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}) as typeof window.fetch;

const store = useIncidentStore.getState();
for (const event of buildEvents()) store.enqueue(event);
store.flush();
store.setConnection('live');

// A followed entity, because the transcript's focus behaviour is one of the things
// the figures are meant to show. Off by default; ?focus=on for that figure.
if (params.get('focus') === 'on') store.focusEntity('e-err-5011');

function Mockup(): JSX.Element {
  return (
    <div className="flex h-screen flex-col bg-ink text-fg">
      <IncidentHeader apiUrl="http://localhost:8080" incidentId={INCIDENT_ID} />
      <main className="grid min-h-0 flex-1 grid-cols-1 gap-3 overflow-y-auto px-5 pb-4 pt-3 xl:grid-cols-[1.45fr_1fr_18rem] xl:overflow-hidden">
        <div className="min-h-[24rem] xl:min-h-0">
          <MatchesPanel />
        </div>
        <div className="min-h-[24rem] xl:min-h-0">
          <TranscriptPanel />
        </div>
        <div className="min-h-[20rem] xl:min-h-0">
          <EntitiesPanel />
        </div>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Mockup />
  </StrictMode>,
);
