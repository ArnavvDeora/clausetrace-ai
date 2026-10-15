import { ACTION_ITEMS, DECISIONS } from './sections.js';
import type { Playbook } from './types.js';

export const planning: Playbook = {
  id: 'planning',
  label: 'Planning',
  description:
    'The group weighs options and commits: scope, priorities, designs, owners and ' +
    'deadlines for upcoming work.',
  sections: [
    DECISIONS,
    ACTION_ITEMS,
    { key: 'open_questions', title: 'Open questions', hint: 'Raised and not yet answered.' },
    { key: 'discussion', title: 'Discussion', hint: 'The options considered and why.' },
  ],
  memoryKinds: ['meeting', 'decision', 'document'],
  lifecycle: false,
};
