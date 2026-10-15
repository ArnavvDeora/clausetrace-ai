export const PLAYBOOK_IDS = ['incident', 'standup', 'planning', 'brainstorm'] as const;
export type PlaybookId = (typeof PLAYBOOK_IDS)[number];

/** Where the memory hub may look while this kind of meeting runs. */
export type MemoryKind = 'corpus' | 'meeting' | 'decision' | 'document';

export interface NotesSection {
  key: string;
  title: string;
  /** Tells the notes engine what belongs in this section. */
  hint: string;
}

export interface Playbook {
  id: PlaybookId;
  label: string;
  /** Read by the type classifier: what this kind of meeting sounds like. */
  description: string;
  sections: readonly NotesSection[];
  memoryKinds: readonly MemoryKind[];
  /** Whether the meeting walks the incident lifecycle stepper. */
  lifecycle: boolean;
}
