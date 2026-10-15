import type { NotesSection } from './types.js';

// Every meeting can decide things and hand out work, and memory is built from both.
export const DECISIONS: NotesSection = {
  key: 'decisions',
  title: 'Decisions',
  hint: 'What the group agreed, stated as the decision itself.',
};

export const ACTION_ITEMS: NotesSection = {
  key: 'action_items',
  title: 'Action items',
  hint: 'Who will do what, and by when if a date was said.',
};
