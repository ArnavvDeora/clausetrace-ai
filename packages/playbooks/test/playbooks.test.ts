import { describe, it, expect } from 'vitest';
import {
  PLAYBOOK_IDS,
  PLAYBOOKS,
  DEFAULT_PLAYBOOK,
  getPlaybook,
  isPlaybookId,
} from '../src/index.js';

describe('playbooks', () => {
  it('declares the four meeting types', () => {
    expect([...PLAYBOOK_IDS]).toEqual(['incident', 'standup', 'planning', 'brainstorm']);
    expect(Object.keys(PLAYBOOKS).sort()).toEqual([...PLAYBOOK_IDS].sort());
  });

  it('keys every playbook by its own id', () => {
    for (const id of PLAYBOOK_IDS) expect(PLAYBOOKS[id].id).toBe(id);
  });

  it('gives each playbook a description the classifier can use, and notes sections', () => {
    for (const p of Object.values(PLAYBOOKS)) {
      expect(p.description.length).toBeGreaterThan(40);
      expect(p.sections.length).toBeGreaterThan(0);
      const keys = p.sections.map((s) => s.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it('records decisions and action items in every type of meeting', () => {
    for (const p of Object.values(PLAYBOOKS)) {
      const keys = p.sections.map((s) => s.key);
      expect(keys).toContain('decisions');
      expect(keys).toContain('action_items');
    }
  });

  it('searches the public post-mortem corpus only in incidents', () => {
    expect(PLAYBOOKS.incident.memoryKinds).toContain('corpus');
    for (const id of ['standup', 'planning', 'brainstorm'] as const) {
      expect(PLAYBOOKS[id].memoryKinds).not.toContain('corpus');
    }
  });

  it('walks the lifecycle stepper only in incidents', () => {
    expect(PLAYBOOKS.incident.lifecycle).toBe(true);
    expect(PLAYBOOKS.planning.lifecycle).toBe(false);
  });

  it('defaults to brainstorm', () => {
    expect(DEFAULT_PLAYBOOK).toBe('brainstorm');
  });

  it('validates and looks up ids', () => {
    expect(isPlaybookId('standup')).toBe(true);
    expect(isPlaybookId('retro')).toBe(false);
    expect(getPlaybook('planning').label).toBe('Planning');
    expect(() => getPlaybook('retro')).toThrow('unknown playbook: retro');
  });
});
