import { ACTION_ITEMS, DECISIONS } from './sections.js';
import type { Playbook } from './types.js';

export const incident: Playbook = {
  id: 'incident',
  label: 'Incident',
  description:
    'Something is broken in production right now: errors, outages, alerts, rollbacks, ' +
    'people investigating logs and dashboards under time pressure.',
  sections: [
    { key: 'impact', title: 'Impact', hint: 'Who or what is affected, and how badly.' },
    { key: 'timeline', title: 'Timeline', hint: 'What happened when, from detection onward.' },
    { key: 'hypotheses', title: 'Hypotheses', hint: 'Suspected causes, and what was checked.' },
    DECISIONS,
    ACTION_ITEMS,
  ],
  memoryKinds: ['corpus', 'meeting', 'decision', 'document'],
  lifecycle: true,
};
