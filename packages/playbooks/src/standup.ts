import { ACTION_ITEMS, DECISIONS } from './sections.js';
import type { Playbook } from './types.js';

export const standup: Playbook = {
  id: 'standup',
  label: 'Standup',
  description:
    'A short round where each person says what they did, what they will do next, and ' +
    'what is blocking them.',
  sections: [
    { key: 'updates', title: 'Updates', hint: 'Per person: done, doing next.' },
    { key: 'blockers', title: 'Blockers', hint: 'What is stopping someone, and who can help.' },
    DECISIONS,
    ACTION_ITEMS,
  ],
  memoryKinds: ['meeting', 'decision'],
  lifecycle: false,
};
