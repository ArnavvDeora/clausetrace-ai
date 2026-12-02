import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { TranscriptSegmentEvent } from '@clausetrace/shared';
import { useMeetingStore } from '../src/store/meetingStore.js';
import { useSession } from '../src/session.js';
import { TranscriptPanel, MAX_RENDERED_SEGMENTS } from '../src/panels/TranscriptPanel.js';

const ev = (
  segmentId: string,
  seq: string,
  text: string,
  isFinal: boolean,
): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  meetingId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq,
  segmentId,
  speaker: 'Priya',
  text,
  isFinal,
  ts: '2026-08-09T14:32:10.000Z',
});

beforeEach(() => {
  useMeetingStore.getState().reset();
});

describe('TranscriptPanel', () => {
  it('shows the empty state when no segments have arrived', () => {
    render(<TranscriptPanel />);
    expect(screen.getByText(/no transcript yet/i)).toBeInTheDocument();
  });

  it('renders segment text and speaker after a flush', () => {
    useMeetingStore.getState().enqueue(ev('a', '100-0', 'checkout is down', true));
    useMeetingStore.getState().flush();
    render(<TranscriptPanel />);
    expect(screen.getByText('checkout is down')).toBeInTheDocument();
    expect(screen.getByText('Priya')).toBeInTheDocument();
  });

  it('marks interim segments so they are visually distinguishable', () => {
    useMeetingStore.getState().enqueue(ev('a', '100-0', 'chec…', false));
    useMeetingStore.getState().flush();
    render(<TranscriptPanel />);
    // Highlighting wraps text in its own span, so the interim marker lives on the
    // enclosing segment rather than on the text node itself.
    expect(screen.getByText('chec…').closest('[data-testid="segment-text"]')).toHaveAttribute(
      'data-interim',
      'true',
    );
  });

  it('renders segments in seq order', () => {
    useMeetingStore.getState().enqueue(ev('b', '102-0', 'second', true));
    useMeetingStore.getState().enqueue(ev('a', '101-0', 'first', true));
    useMeetingStore.getState().flush();
    render(<TranscriptPanel />);
    const rendered = screen.getAllByTestId('segment-text').map((n) => n.textContent);
    expect(rendered).toEqual(['first', 'second']);
  });

  it('offers an Admin "Who is …?" beside a speaker who is not a member yet', () => {
    useSession.setState({ status: 'user', role: 'admin', members: [] });
    useMeetingStore.getState().enqueue(ev('a', '100-0', 'checkout is down', true));
    useMeetingStore.getState().flush();
    render(<TranscriptPanel />);
    expect(screen.getByRole('button', { name: 'Who is Priya?' })).toBeInTheDocument();
    cleanup();
    useSession.setState({ status: 'open', role: null, members: null });
  });
});

describe('TranscriptPanel — highlighting and windowing', () => {
  it('highlights a mention the server reported', () => {
    useMeetingStore.getState().enqueue(ev('s-1', '1-0', 'saw ERR_5011 today', true));
    useMeetingStore.getState().flush();
    useMeetingStore.setState({
      mentionsBySegment: {
        's-1': [
          {
            segmentId: 's-1',
            charStart: 4,
            charEnd: 12,
            entityType: 'ERROR_CODE',
            entityId: 'ERROR_CODE:ERR_5011',
          },
        ],
      },
    });

    render(<TranscriptPanel />);

    expect(screen.getByTestId('entity-mention')).toHaveTextContent('ERR_5011');
  });

  it('renders a segment with no mentions as plain text', () => {
    useMeetingStore.getState().enqueue(ev('s-1', '1-0', 'nothing notable here', true));
    useMeetingStore.getState().flush();

    render(<TranscriptPanel />);

    expect(screen.queryByTestId('entity-mention')).not.toBeInTheDocument();
    expect(screen.getByText('nothing notable here')).toBeInTheDocument();
  });

  it('renders at most the window size', () => {
    for (let i = 0; i < MAX_RENDERED_SEGMENTS + 25; i++) {
      useMeetingStore.getState().enqueue(ev(`s-${i}`, `${1000 + i}-0`, `line ${i}`, true));
    }
    useMeetingStore.getState().flush();

    render(<TranscriptPanel />);

    expect(screen.getAllByTestId('segment-text')).toHaveLength(MAX_RENDERED_SEGMENTS);
  });

  it('keeps the most recent segments, not the oldest', () => {
    for (let i = 0; i < MAX_RENDERED_SEGMENTS + 5; i++) {
      useMeetingStore.getState().enqueue(ev(`s-${i}`, `${1000 + i}-0`, `line ${i}`, true));
    }
    useMeetingStore.getState().flush();

    render(<TranscriptPanel />);

    expect(screen.getByText(`line ${MAX_RENDERED_SEGMENTS + 4}`)).toBeInTheDocument();
    expect(screen.queryByText('line 0')).not.toBeInTheDocument();
  });

  it('offers to load earlier lines only when some are hidden', () => {
    useMeetingStore.getState().enqueue(ev('s-1', '1-0', 'only line', true));
    useMeetingStore.getState().flush();

    render(<TranscriptPanel />);

    expect(screen.queryByRole('button', { name: /load earlier/i })).not.toBeInTheDocument();
  });

  it('reveals the earlier lines when asked', async () => {
    for (let i = 0; i < MAX_RENDERED_SEGMENTS + 5; i++) {
      useMeetingStore.getState().enqueue(ev(`s-${i}`, `${1000 + i}-0`, `line ${i}`, true));
    }
    useMeetingStore.getState().flush();

    render(<TranscriptPanel />);
    await userEvent.click(screen.getByRole('button', { name: /load earlier/i }));

    expect(screen.getByText('line 0')).toBeInTheDocument();
  });
});

describe('TranscriptPanel — under focus', () => {
  const withMentions = (): void => {
    useMeetingStore.setState({
      segments: [
        ev('s1', '1-0', 'payment-svc is throwing ERR_5011', true),
        ev('s2', '2-0', 'can everyone hear me', true),
      ],
      mentionsBySegment: {
        s1: [
          {
            segmentId: 's1',
            charStart: 24,
            charEnd: 32,
            entityType: 'ERROR_CODE',
            entityId: 'ERROR_CODE:ERR_5011',
          },
        ],
      },
      entities: [],
    });
  };

  it('dims a segment that does not mention the focused entity', () => {
    withMentions();
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    render(<TranscriptPanel />);

    const rows = screen.getAllByTestId('segment-row');
    expect(rows[0]).toHaveAttribute('data-dimmed', 'false');
    expect(rows[1]).toHaveAttribute('data-dimmed', 'true');
  });

  it('dims nothing when nothing is focused', () => {
    withMentions();
    render(<TranscriptPanel />);

    for (const row of screen.getAllByTestId('segment-row')) {
      expect(row).toHaveAttribute('data-dimmed', 'false');
    }
  });

  it('keeps every word on screen, because the sentence around an error is the point', () => {
    // Dimming rather than filtering: an engineer looking at ERR_5011 wants the line
    // before it, which a filter hides and a dim keeps one glance away.
    withMentions();
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    render(<TranscriptPanel />);

    expect(screen.getAllByTestId('segment-text')).toHaveLength(2);
    expect(screen.getByText(/can everyone hear me/)).toBeInTheDocument();
  });

  it('marks the mentions of the focused entity, and only those', () => {
    useMeetingStore.setState({
      segments: [ev('s1', '1-0', 'payment-svc is throwing ERR_5011', true)],
      mentionsBySegment: {
        s1: [
          {
            segmentId: 's1',
            charStart: 0,
            charEnd: 11,
            entityType: 'SERVICE_NAME',
            entityId: 'SERVICE_NAME:payment-svc',
          },
          {
            segmentId: 's1',
            charStart: 24,
            charEnd: 32,
            entityType: 'ERROR_CODE',
            entityId: 'ERROR_CODE:ERR_5011',
          },
        ],
      },
    });
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    render(<TranscriptPanel />);

    const focused = screen.getAllByTestId('entity-mention').filter(
      (el) => el.getAttribute('data-focused') === 'true',
    );
    expect(focused.map((el) => el.textContent)).toEqual(['ERR_5011']);
  });
});

describe('TranscriptPanel — announced to a screen reader', () => {
  it('is a log, which is what a list that grows at the end is', () => {
    // Without a live region a screen-reader user learns nothing new arrived. role=log
    // is the one that means "additions at the end", which is exactly a transcript.
    useMeetingStore.setState({ segments: [ev('s1', '1-0', 'checkout is down', true)] });
    render(<TranscriptPanel />);
    expect(screen.getByRole('log')).toBeInTheDocument();
  });

  it('announces politely, so a new segment never interrupts', () => {
    // assertive would talk over the engineer mid-sentence, every few seconds, for the
    // length of the meeting.
    useMeetingStore.setState({ segments: [ev('s1', '1-0', 'checkout is down', true)] });
    render(<TranscriptPanel />);
    expect(screen.getByRole('log')).toHaveAttribute('aria-live', 'polite');
  });
});

describe('TranscriptPanel citations', () => {
  it('marks the lines a note cites', () => {
    useMeetingStore.getState().enqueue(ev('s1', '100-0', 'first line', true));
    useMeetingStore.getState().enqueue(ev('s2', '101-0', 'second line', true));
    useMeetingStore.getState().flush();
    useMeetingStore.setState({ highlightedSegmentIds: ['s2'] });
    render(<TranscriptPanel />);
    const rows = screen.getAllByTestId('segment-row');
    expect(rows.map((r) => r.getAttribute('data-highlighted'))).toEqual(['false', 'true']);
  });
});

describe('TranscriptPanel follows the conversation', () => {
  function geometry(el: HTMLElement, g: { scrollHeight: number; clientHeight: number; scrollTop: number }) {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: g.scrollHeight });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: g.clientHeight });
    el.scrollTop = g.scrollTop;
  }

  it('scrolls to the newest line when the reader is at the bottom', () => {
    useMeetingStore.getState().enqueue(ev('s1', '100-0', 'first', true));
    useMeetingStore.getState().flush();
    const { rerender } = render(<TranscriptPanel />);
    const scroller = screen.getByRole('log').parentElement!;
    geometry(scroller, { scrollHeight: 1000, clientHeight: 400, scrollTop: 590 });
    useMeetingStore.getState().enqueue(ev('s2', '101-0', 'second', true));
    useMeetingStore.getState().flush();
    rerender(<TranscriptPanel />);
    expect(scroller.scrollTop).toBe(1000);
  });

  it('leaves the reader alone when they have scrolled up to reread', () => {
    useMeetingStore.getState().enqueue(ev('s1', '100-0', 'first', true));
    useMeetingStore.getState().flush();
    const { rerender } = render(<TranscriptPanel />);
    const scroller = screen.getByRole('log').parentElement!;
    geometry(scroller, { scrollHeight: 1000, clientHeight: 400, scrollTop: 100 });
    useMeetingStore.getState().enqueue(ev('s2', '101-0', 'second', true));
    useMeetingStore.getState().flush();
    rerender(<TranscriptPanel />);
    expect(scroller.scrollTop).toBe(100);
  });
});

const evAt = (
  segmentId: string,
  seq: string,
  text: string,
  speaker: string,
  sec: number,
): TranscriptSegmentEvent => ({
  ...ev(segmentId, seq, text, true),
  speaker,
  ts: new Date(Date.UTC(2026, 11, 1, 10, 0, sec)).toISOString(),
});

function load(events: TranscriptSegmentEvent[]): void {
  for (const e of events) useMeetingStore.getState().enqueue(e);
  useMeetingStore.getState().flush();
}

describe('TranscriptPanel: line tags (CT-09)', () => {
  const lines = [
    evAt('a', '1-0', 'Should we also put Redis in front of it?', 'Arnav', 0),
    evAt('b', '2-0', "Let's decide: one hour for access tokens.", 'Riya', 20),
    evAt('c', '3-0', "I'll do the refresh token flow by Friday.", 'Riya', 40),
    evAt('d', '4-0', 'the checkout is really slow', 'Kabir', 60),
    evAt('e', '5-0', 'Okay, hi everyone', 'Arnav', 80),
  ];

  it('shows a pill with text, not colour alone, on tagged lines and none on plain info', () => {
    load(lines);
    render(<TranscriptPanel />);
    const pills = screen.getAllByTestId('line-tag').map((n) => n.textContent);
    expect(pills).toEqual(['Question', 'Decision', 'Action', 'Issue']);
  });

  it('filters the transcript to one kind and back to all', async () => {
    load(lines);
    render(<TranscriptPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Decisions/ }));
    expect(screen.getAllByTestId('segment-text').map((n) => n.textContent)).toHaveLength(1);
    expect(screen.getByText(/one hour for access tokens/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'All' }));
    expect(screen.getAllByTestId('segment-text')).toHaveLength(5);
  });

  it('counts each kind on its filter button', () => {
    load(lines);
    render(<TranscriptPanel />);
    expect(screen.getByRole('button', { name: /^Questions\s*1$/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Fixes\s*0$/ })).toBeInTheDocument();
  });
});

describe('TranscriptPanel: merged cards and time (CT-14)', () => {
  it('merges same-speaker final lines within 5 s into one card, keeping a row per line', () => {
    load([
      evAt('a', '1-0', 'first thought', 'Riya', 0),
      evAt('b', '2-0', 'second thought', 'Riya', 3),
      evAt('c', '3-0', 'someone else', 'Kabir', 4),
    ]);
    render(<TranscriptPanel />);
    expect(screen.getAllByTestId('segment-card')).toHaveLength(2);
    expect(screen.getAllByTestId('segment-row')).toHaveLength(3);
  });

  it('prints the time only when it moves by more than a minute, with the full time on hover', () => {
    load([
      evAt('a', '1-0', 'one', 'Riya', 0),
      evAt('b', '2-0', 'two', 'Kabir', 30),
      evAt('c', '3-0', 'three', 'Riya', 90),
    ]);
    const { container } = render(<TranscriptPanel />);
    const times = container.querySelectorAll('time');
    expect(times).toHaveLength(2);
    expect(times[0]?.getAttribute('title')).toMatch(/\d{1,2}:\d{2}:\d{2}/);
  });
});

describe('TranscriptPanel: Jump to live (CT-14)', () => {
  it('appears after scrolling up and returns the reader to the newest line', () => {
    load([evAt('a', '1-0', 'one', 'Riya', 0), evAt('b', '2-0', 'two', 'Kabir', 30)]);
    render(<TranscriptPanel />);
    expect(screen.queryByRole('button', { name: /jump to live/i })).not.toBeInTheDocument();

    const scroller = screen.getByRole('log').parentElement as HTMLElement;
    Object.defineProperty(scroller, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 400 });
    scroller.scrollTop = 100;
    fireEvent.scroll(scroller);

    const button = screen.getByRole('button', { name: /jump to live/i });
    fireEvent.click(button);
    expect(screen.queryByRole('button', { name: /jump to live/i })).not.toBeInTheDocument();
  });
});

describe('TranscriptPanel: filters and citations', () => {
  it('resets the line filter when a note cites a line, so the line is visible', async () => {
    load([
      evAt('a', '1-0', 'Should we use Redis?', 'Arnav', 0),
      evAt('b', '2-0', 'Okay, hi everyone', 'Riya', 30),
    ]);
    render(<TranscriptPanel />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Questions/ }));
    expect(screen.queryByText('Okay, hi everyone')).not.toBeInTheDocument();
    act(() => useMeetingStore.getState().highlightSegments(['b']));
    expect(await screen.findByText('Okay, hi everyone')).toBeInTheDocument();
  });

  it('does not count an interim line in the tag counts', () => {
    useMeetingStore.getState().enqueue({ ...evAt('a', '1-0', 'Should we use Redis?', 'Arnav', 0), isFinal: false });
    useMeetingStore.getState().flush();
    render(<TranscriptPanel />);
    expect(screen.getByRole('button', { name: /^Questions\s*0$/ })).toBeInTheDocument();
  });
});
