import { describe, it, expect } from 'vitest';
import { glossaryCandidates } from '../../src/glossary/candidates.js';

describe('glossaryCandidates', () => {
  it('takes vocabulary entity types as written, and leaves numbers and statuses out', () => {
    const c = glossaryCandidates('Move checkout to Razorpay on a t3.medium; index user_id on payment-svc for v2.4. TTL 60 seconds, 502 from Nginx.');
    expect(c).toEqual(expect.arrayContaining(['Razorpay', 't3.medium', 'user_id', 'payment-svc', 'v2.4', 'Nginx']));
    expect(c).not.toContain('60 seconds');
    expect(c).not.toContain('502');
    expect(c).not.toContain('TTL'); // METRIC is not a suggested type
  });

  it('keeps capitalised multi-word names said at least twice, without the word that started the sentence', () => {
    const text = 'Project Falcon ships soon. The Project Falcon launch needs care. Okay Payment Team, over to you. Payment Team agrees. Monday Review is once.';
    const c = glossaryCandidates(text);
    expect(c).toContain('Project Falcon');
    expect(c).toContain('Payment Team');
    expect(c).not.toContain('Monday Review');
    expect(c).not.toContain('The Project Falcon');
    expect(c).not.toContain('Okay Payment Team');
  });

  it('ranks by how often a term occurs and stops at the cap', () => {
    const text = `${'Redis '.repeat(5)} Postgres Postgres Kafka`;
    expect(glossaryCandidates(text, 2)).toEqual(['Redis', 'Postgres']);
  });

  it('ranks a more frequent term that appears later first', () => {
    expect(glossaryCandidates('Kafka Redis Redis Redis', 1)).toEqual(['Redis']);
  });

  it('ranks an entity said three times above a name said twice', () => {
    expect(glossaryCandidates('Redis Payment Team Payment Team Redis Redis', 1)).toEqual(['Redis']);
  });

  it('finds nothing in plain prose', () => {
    expect(glossaryCandidates('we talked about the weather and lunch')).toEqual([]);
  });

  it('runs in linear time on a long transcript', () => {
    const chunk = 'Redis Kafka Nginx t3.medium user_id payment-svc v2.4 Project Falcon and Payment Team met the Checkout Service people. ' + 'Aaaa Bbbb '.repeat(5) + 'we moved on. ';
    const text = chunk.repeat(Math.ceil(200_000 / chunk.length));
    const adversarial = 'Aa '.repeat(70_000) + '!';
    const t0 = performance.now();
    glossaryCandidates(text);
    glossaryCandidates(adversarial);
    expect(performance.now() - t0).toBeLessThan(3000);
  });
});
