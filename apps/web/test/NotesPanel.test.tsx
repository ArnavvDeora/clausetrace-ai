import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { NotesPanel } from '../src/panels/NotesPanel.js';
import { useMeetingStore, emptyState } from '../src/store/meetingStore.js';

beforeEach(() => useMeetingStore.setState(emptyState()));

describe('NotesPanel', () => {
  it('shows the playbook’s sections with their bullets and owners', () => {
    useMeetingStore.setState({
      meetingType: { type: 'planning', source: 'ai', confidence: 0.9, reason: null },
      notes: {
        version: 2,
        sections: {
          decisions: [{ text: 'Use Postgres', segmentIds: ['s1'] }],
          action_items: [{ text: 'Write the migration', segmentIds: ['s2'], owner: 'Priya' }],
          open_questions: [],
          discussion: [],
        },
      },
    });
    render(<NotesPanel />);
    expect(screen.getByText('Decisions')).toBeInTheDocument();
    expect(screen.getByText('Use Postgres')).toBeInTheDocument();
    expect(screen.getByText('Write the migration')).toBeInTheDocument();
    expect(screen.getByText('Priya')).toBeInTheDocument();
    // A section with nothing in it yet is noise, not structure.
    expect(screen.queryByText('Open questions')).not.toBeInTheDocument();
  });

  it('says what it is waiting for before the first update', () => {
    render(<NotesPanel />);
    expect(screen.getByText(/notes appear here as the meeting talks/i)).toBeInTheDocument();
  });
});
