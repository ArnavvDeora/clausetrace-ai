import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Recommendation } from '@clausetrace/shared';
import { applyEvent, useMeetingStore } from '../src/store/meetingStore.js';
import { Recommendations } from '../src/panels/Recommendations.js';

const MEETING = '3f8a1c2e-0000-4000-8000-000000000021';

const ADVICE: Recommendation = {
  id: 'r-a',
  kind: 'advice',
  text: 'Archive the logs to cold storage instead of deleting them.',
  segmentIds: ['s1', 's2'],
};
const AGENDA: Recommendation = {
  id: 'r-b',
  kind: 'agenda',
  text: 'Nobody has checked the retention policy yet.',
  segmentIds: ['s1'],
  agendaItem: 'Retention policy check',
};
const STATE: Recommendation = {
  id: 'r-c',
  kind: 'state',
  text: 'The patch is rolling out.',
  segmentIds: ['s2'],
  state: 'MITIGATING',
};

function arrive(items: Recommendation[]): void {
  useMeetingStore.setState(
    applyEvent(useMeetingStore.getState(), {
      type: 'recommendations:update',
      meetingId: MEETING,
      seq: '1-0',
      items,
    }),
  );
}

beforeEach(() => {
  useMeetingStore.getState().reset();
});

describe('Recommendations', () => {
  it('shows nothing until there is something to recommend', () => {
    const { container } = render(<Recommendations onAddAgenda={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows each recommendation with what kind it is', () => {
    arrive([ADVICE, AGENDA, STATE]);
    render(<Recommendations onAddAgenda={vi.fn()} onSetState={vi.fn(() => true)} />);
    const cards = screen.getAllByTestId('recommendation');
    expect(cards).toHaveLength(3);
    expect(cards[0]).toHaveTextContent('Advice');
    expect(cards[0]).toHaveTextContent(ADVICE.text);
  });

  it('offers no button on advice, which is read rather than applied', () => {
    arrive([ADVICE]);
    render(<Recommendations onAddAgenda={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /add|move|file/i })).not.toBeInTheDocument();
  });

  it('adds the recommended agenda item, then says so', async () => {
    arrive([AGENDA]);
    const add = vi.fn(async () => undefined);
    render(<Recommendations onAddAgenda={add} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add "Retention policy check"' }));
    expect(add).toHaveBeenCalledWith('Retention policy check');
    expect(await screen.findByText('Applied')).toBeInTheDocument();
  });

  it('moves the incident to the recommended state', async () => {
    arrive([STATE]);
    const setState = vi.fn(() => true);
    render(<Recommendations onAddAgenda={vi.fn()} onSetState={setState} />);
    await userEvent.click(screen.getByRole('button', { name: 'Move to Mitigating' }));
    expect(setState).toHaveBeenCalledWith('MITIGATING');
  });

  it('offers a retry when the action fails, instead of claiming it worked', async () => {
    arrive([STATE]);
    render(<Recommendations onAddAgenda={vi.fn()} onSetState={() => false} />);
    await userEvent.click(screen.getByRole('button', { name: 'Move to Mitigating' }));
    expect(await screen.findByRole('button', { name: /retry: move to mitigating/i })).toBeInTheDocument();
    expect(screen.queryByText('Applied')).not.toBeInTheDocument();
  });

  it('has no state button outside an incident', () => {
    arrive([STATE]);
    render(<Recommendations onAddAgenda={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /move to/i })).not.toBeInTheDocument();
  });

  it('sets a recommendation aside for this reader, and keeps it aside across updates', async () => {
    arrive([ADVICE, AGENDA]);
    render(<Recommendations onAddAgenda={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: `Dismiss: ${ADVICE.text}` }));
    expect(screen.getAllByTestId('recommendation')).toHaveLength(1);
    arrive([ADVICE, AGENDA]);
    expect(screen.getAllByTestId('recommendation')).toHaveLength(1);
  });

  it('lights up the lines a recommendation rests on', async () => {
    arrive([ADVICE]);
    render(<Recommendations onAddAgenda={vi.fn()} />);
    await userEvent.click(screen.getByRole("button", { name: /why this/i }));
    expect(useMeetingStore.getState().highlightedSegmentIds).toEqual(['s1', 's2']);
  });

  it('offers to file the action items nobody has filed yet, when GitHub is set up', async () => {
    useMeetingStore.setState({
      notes: {
        version: 1,
        sections: {
          action_items: [
            { text: 'Patch retry.ts', segmentIds: ['s1'] },
            { text: 'Add pool alert', segmentIds: ['s2'] },
          ],
        },
      },
    });
    const fileAll = vi.fn(async () => undefined);
    const { rerender } = render(<Recommendations onAddAgenda={vi.fn()} onFileAll={fileAll} />);
    await userEvent.click(screen.getByRole('button', { name: 'File 2 issues' }));
    expect(fileAll).toHaveBeenCalledTimes(1);

    rerender(<Recommendations onAddAgenda={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /file/i })).not.toBeInTheDocument();
  });

  it('shows which document passage a suggestion rests on', () => {
    arrive([{ ...ADVICE, cites: { docId: 'k1', label: 'design doc \u00b7 Tokens' } }]);
    render(<Recommendations onAddAgenda={vi.fn()} />);
    expect(screen.getByText('From design doc \u00b7 Tokens')).toBeInTheDocument();
  });
});
