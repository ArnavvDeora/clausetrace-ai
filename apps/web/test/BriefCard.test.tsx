import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { Brief } from '@clausetrace/shared';
import { BriefCard } from '../src/panels/BriefCard.js';

const brief: Brief = {
  topic: 'Login rework',
  headline: 'Sessions are in Redis; refresh tokens are still open.',
  points: [{ text: 'Redis for sessions, one hour expiry', sources: [1] }],
  openQuestions: ['Do we need refresh tokens?'],
  notCovered: ['Rate limits for login'],
  suggestedAgenda: ['Rate limits for login', 'Refresh tokens'],
  sources: [{ n: 1, kind: 'summary', title: 'Auth service planning', date: '2026-10-14', meetingId: 'm1' }],
  generatedBy: 'llm',
};

describe('BriefCard', () => {
  it('shows where the team left off, with the meeting each point came from', () => {
    render(<BriefCard brief={brief} hasAgenda={false} onUseAgenda={async () => {}} />);
    expect(screen.getByText(brief.headline)).toBeInTheDocument();
    expect(screen.getByText('Redis for sessions, one hour expiry')).toBeInTheDocument();
    expect(screen.getByText('Auth service planning · 2026-10-14')).toBeInTheDocument();
    expect(screen.getByText('Do we need refresh tokens?')).toBeInTheDocument();
    // Not covered last time, and so first on the suggested agenda.
    expect(screen.getAllByText('Rate limits for login', { selector: 'li' })).toHaveLength(2);
  });

  it('adopts the suggested agenda when the meeting has none', () => {
    const onUseAgenda = vi.fn(async () => {});
    render(<BriefCard brief={brief} hasAgenda={false} onUseAgenda={onUseAgenda} />);
    fireEvent.click(screen.getByRole('button', { name: /use as agenda/i }));
    expect(onUseAgenda).toHaveBeenCalledWith(['Rate limits for login', 'Refresh tokens']);
  });

  it('does not offer to replace an agenda the room already has', () => {
    render(<BriefCard brief={brief} hasAgenda onUseAgenda={async () => {}} />);
    expect(screen.queryByRole('button', { name: /use as agenda/i })).not.toBeInTheDocument();
  });

  it('folds away once read', () => {
    render(<BriefCard brief={brief} hasAgenda onUseAgenda={async () => {}} />);
    fireEvent.click(screen.getByRole('button', { name: /hide brief/i }));
    expect(screen.queryByText('Redis for sessions, one hour expiry')).not.toBeInTheDocument();
    expect(screen.getByText(brief.headline)).toBeInTheDocument();
  });

  it('says plainly when there is nothing earlier', () => {
    render(
      <BriefCard
        brief={{ ...brief, headline: 'Nothing earlier on this yet.', points: [], openQuestions: [], notCovered: [], suggestedAgenda: [], sources: [], generatedBy: 'empty' }}
        hasAgenda={false}
        onUseAgenda={async () => {}}
      />,
    );
    expect(screen.getByText('Nothing earlier on this yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /use as agenda/i })).not.toBeInTheDocument();
  });

  it('lists open tasks per person, unassigned last, with due dates', () => {
    render(
      <BriefCard
        brief={{
          ...brief,
          openTasks: [
            { userId: 'u1', name: 'Asha', tasks: [{ id: 'a', title: 'Ship the login page', dueDate: '2026-12-05' }] },
            { userId: null, name: null, tasks: [{ id: 'b', title: 'Ask legal', dueDate: null }] },
          ],
        }}
        hasAgenda={false}
        onUseAgenda={async () => {}}
      />,
    );
    const section = screen.getByRole('region', { name: 'Open tasks' });
    expect(section).toHaveTextContent('Asha');
    expect(section).toHaveTextContent('Ship the login page · due 2026-12-05');
    expect(section).toHaveTextContent('Unassigned');
    expect(section).toHaveTextContent('Ask legal');
  });

  it('cites an attached document by its kind', () => {
    const withDoc: Brief = {
      ...brief,
      points: [{ text: 'The design doc sets 15-minute tokens.', sources: [1] }],
      sources: [{ n: 1, kind: 'document', title: 'auth.md', date: '2026-11-20', meetingId: null, docKind: 'design' }],
    };
    render(<BriefCard brief={withDoc} hasAgenda onUseAgenda={async () => {}} />);
    expect(screen.getByText('design doc \u00b7 auth.md')).toBeInTheDocument();
  });

  it('still shows a document source stored without a kind', () => {
    const old: Brief = {
      ...brief,
      sources: [{ n: 1, kind: 'document', title: 'old.md', date: '2026-11-20', meetingId: null }],
    };
    render(<BriefCard brief={old} hasAgenda onUseAgenda={async () => {}} />);
    expect(screen.getByText('document \u00b7 old.md')).toBeInTheDocument();
  });
});
