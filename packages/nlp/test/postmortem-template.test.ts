import { describe, it, expect } from 'vitest';
import { TemplateGenerator, type PostmortemInput, type LiveEntity } from '../src/index.js';

const entity = (type: LiveEntity['type'], value: string): LiveEntity => ({
  type,
  canonicalValue: value,
  rawValue: value,
  confidence: 1,
  mentions: [],
});

const input = (over: Partial<PostmortemInput> = {}): PostmortemInput => ({
  title: 'Checkout failures',
  severity: 'SEV-1',
  openedAt: '2026-08-21T14:30:00.000Z',
  closedAt: '2026-08-21T15:02:00.000Z',
  mttrSeconds: 1920,
  transcript: [
    { speaker: 'Priya', text: 'checkout is down, payment-svc is throwing ERR_5011' },
    { speaker: 'Sam', text: 'pool is pinned at max, rolling the deploy back' },
    { speaker: 'Priya', text: 'error rate is dropping, we are recovering' },
  ],
  entities: [entity('ERROR_CODE', 'ERR_5011'), entity('SERVICE_NAME', 'payment-svc')],
  matches: [{ title: 'Pool exhaustion', resolution: 'raised the pool ceiling' }],
  ...over,
});

const generator = new TemplateGenerator();

describe('TemplateGenerator', () => {
  it('names itself as the fallback path', () => {
    expect(generator.name).toBe('template_fallback');
  });

  it('fills every required field from a full input', async () => {
    const pm = await generator.generate(input());
    // A post-mortem with an empty field is not coverage.
    expect(pm.summary.length).toBeGreaterThan(0);
    expect(pm.symptoms.length).toBeGreaterThan(0);
    expect(pm.rootCause.length).toBeGreaterThan(0);
    expect(pm.resolution.length).toBeGreaterThan(0);
  });

  it('fills every required field from an empty incident too', async () => {
    const pm = await generator.generate(input({ transcript: [], entities: [], matches: [] }));
    expect(pm.summary.length).toBeGreaterThan(0);
    expect(pm.symptoms.length).toBeGreaterThan(0);
    expect(pm.rootCause.length).toBeGreaterThan(0);
    expect(pm.resolution.length).toBeGreaterThan(0);
  });

  it('takes symptoms from the opening of the call, before anyone diagnosed anything', async () => {
    const pm = await generator.generate(input());
    expect(pm.symptoms).toContain('checkout is down');
  });

  it('takes the resolution from the end of the call', async () => {
    const pm = await generator.generate(input());
    expect(pm.resolution).toContain('recovering');
  });

  it('lists the services it saw', async () => {
    const pm = await generator.generate(input());
    expect(pm.affectedServices).toContain('payment-svc');
  });

  it('records the entities and severity in the summary, so the document is searchable', async () => {
    const pm = await generator.generate(input());
    expect(pm.summary).toContain('ERR_5011');
    expect(pm.summary).toContain('SEV-1');
  });

  it('names the prior incident it matched, since that is what a reader would follow', async () => {
    const pm = await generator.generate(input());
    expect(JSON.stringify(pm)).toContain('Pool exhaustion');
  });

  it('produces a timeline entry per speaker turn', async () => {
    const pm = await generator.generate(input());
    expect(pm.timeline.length).toBeGreaterThan(0);
  });

  it('says plainly that it was generated without a model', async () => {
    const pm = await generator.generate(input());
    // A reader must not mistake a template for an analysis.
    expect(pm.summary.toLowerCase()).toContain('without');
  });
});
