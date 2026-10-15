import { brainstorm } from './brainstorm.js';
import { incident } from './incident.js';
import { planning } from './planning.js';
import { standup } from './standup.js';
import { PLAYBOOK_IDS, type Playbook, type PlaybookId } from './types.js';

export * from './types.js';

export const PLAYBOOKS: Readonly<Record<PlaybookId, Playbook>> = {
  incident,
  standup,
  planning,
  brainstorm,
};

export const DEFAULT_PLAYBOOK: PlaybookId = 'brainstorm';

export function isPlaybookId(value: string): value is PlaybookId {
  return (PLAYBOOK_IDS as readonly string[]).includes(value);
}

export function getPlaybook(id: string): Playbook {
  if (!isPlaybookId(id)) throw new Error(`unknown playbook: ${id}`);
  return PLAYBOOKS[id];
}
