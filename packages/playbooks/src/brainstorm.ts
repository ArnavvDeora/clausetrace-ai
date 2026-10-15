import { ACTION_ITEMS, DECISIONS } from './sections.js';
import type { Playbook } from './types.js';

export const brainstorm: Playbook = {
  id: 'brainstorm',
  label: 'Brainstorm',
  description:
    'Open-ended discussion: ideas, topics and opinions without a fixed structure. The ' +
    'default for any meeting that is not clearly one of the others.',
  sections: [
    { key: 'topics', title: 'Topics', hint: 'What was talked about, one line each.' },
    { key: 'ideas', title: 'Ideas', hint: 'Suggestions worth keeping, credited to who said them.' },
    DECISIONS,
    ACTION_ITEMS,
  ],
  memoryKinds: ['meeting', 'decision', 'document'],
  lifecycle: false,
};
