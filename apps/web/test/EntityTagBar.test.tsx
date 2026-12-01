import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EntityExtractedEvent, ServerEvent, TranscriptSegmentEvent } from '@clausetrace/shared';
import { applyEvent, useMeetingStore } from '../src/store/meetingStore.js';
import { EntityTagBar } from '../src/panels/EntityTagBar.js';
import { TranscriptPanel } from '../src/panels/TranscriptPanel.js';

const MEETING = '3f8a1c2e-0000-4000-8000-000000000011';

const seg = (segmentId: string, seq: string, speaker: string, text: string): TranscriptSegmentEvent => ({
  type: 'transcript:segment',
  meetingId: MEETING,
  seq,
  segmentId,
  speaker,
  text,
  isFinal: true,
  ts: '2026-08-09T14:32:10.000Z',
});

const entity = (
  entityType: EntityExtractedEvent['entityType'],
  value: string,
  mentions: Array<[string, number]>,
): EntityExtractedEvent => ({
  type: 'entity:extracted',
  meetingId: MEETING,
  seq: '9-0',
  entityId: `${entityType}:${value}`,
  entityType,
  value,
  confidence: 0.92,
  mentions: mentions.map(([segmentId, charStart]) => ({
    segmentId,
    charStart,
    charEnd: charStart + value.length,
    pos: 'NNP',
  })),
});

/** Seeds the store through the real reducer, as the socket would. */
function seed(): void {
  const events: ServerEvent[] = [
    seg('s1', '1-0', 'Priya', 'ERR_5011 is spiking on payment-svc'),
    seg('s2', '2-0', 'Arjun', 'can everyone hear me'),
    seg('s3', '3-0', 'Arjun', 'confirmed ERR_5011 again'),
    entity('ERROR_CODE', 'ERR_5011', [
      ['s1', 0],
      ['s3', 10],
    ]),
    entity('SERVICE_NAME', 'payment-svc', [['s1', 23]]),
  ];
  useMeetingStore.setState(events.reduce(applyEvent, useMeetingStore.getState()));
}

beforeEach(() => {
  useMeetingStore.getState().reset();
  // reset() keeps the reader's POS choice on purpose, so each test starts from it plainly.
  useMeetingStore.setState({ showPos: true });
});

describe('EntityTagBar', () => {
  it('says nothing has been named yet when empty', () => {
    render(<EntityTagBar />);
    expect(screen.getByText(/no entities yet/i)).toBeInTheDocument();
  });

  it('shows one pill per kind, with how many and how often', () => {
    seed();
    render(<EntityTagBar />);
    const pills = screen.getAllByTestId('entity-tag');
    expect(pills.map((p) => p.textContent)).toEqual(['!Errors1 (2)', '◆Services1 (1)']);
  });

  it('lists a kind’s entities with who said them and on how many lines', async () => {
    seed();
    render(<EntityTagBar />);
    await userEvent.click(screen.getByRole('button', { name: /errors/i }));
    const list = screen.getByRole('dialog', { name: /errors in this meeting/i });
    expect(list).toHaveTextContent('ERR_5011');
    expect(list).toHaveTextContent('Said by Priya, Arjun · 2 lines');
  });

  it('follows the chosen entity and closes the list', async () => {
    seed();
    render(<EntityTagBar />);
    await userEvent.click(screen.getByRole('button', { name: /errors/i }));
    await userEvent.click(screen.getByTestId('entity-chip'));
    expect(useMeetingStore.getState().focusedEntityId).toBe('ERROR_CODE:ERR_5011');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes on Escape', async () => {
    seed();
    render(<EntityTagBar />);
    await userEvent.click(screen.getByRole('button', { name: /errors/i }));
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('TranscriptPanel — following an entity', () => {
  it('steps through every line that names it, and wraps', async () => {
    seed();
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    render(<TranscriptPanel />);
    const nav = screen.getByTestId('entity-navigator');
    expect(nav).toHaveTextContent('ERR_50111/2');
    await userEvent.click(screen.getByRole('button', { name: /next mention/i }));
    expect(nav).toHaveTextContent('2/2');
    await userEvent.click(screen.getByRole('button', { name: /next mention/i }));
    expect(nav).toHaveTextContent('1/2');
    await userEvent.click(screen.getByRole('button', { name: /previous mention/i }));
    expect(nav).toHaveTextContent('2/2');
  });

  it('stops following from the navigator', async () => {
    seed();
    useMeetingStore.getState().focusEntity('ERROR_CODE:ERR_5011');
    render(<TranscriptPanel />);
    await userEvent.click(screen.getByRole('button', { name: /stop following/i }));
    expect(useMeetingStore.getState().focusedEntityId).toBeNull();
    expect(screen.queryByTestId('entity-navigator')).not.toBeInTheDocument();
  });

  it('follows an entity clicked inside a line', async () => {
    seed();
    render(<TranscriptPanel />);
    await userEvent.click(screen.getAllByTestId('entity-mention')[1]!);
    expect(useMeetingStore.getState().focusedEntityId).toBe('SERVICE_NAME:payment-svc');
  });
});

describe('TranscriptPanel — one speaker', () => {
  it('shows only the chosen speaker’s lines, and everyone again when cleared', async () => {
    seed();
    useMeetingStore.getState().filterSpeaker('Arjun');
    render(<TranscriptPanel />);
    expect(screen.getAllByTestId('segment-row')).toHaveLength(2);
    await userEvent.click(screen.getByRole('button', { name: /show everyone/i }));
    expect(screen.getAllByTestId('segment-row')).toHaveLength(3);
  });

  it('pressing the same speaker again clears the filter', () => {
    useMeetingStore.getState().filterSpeaker('Arjun');
    useMeetingStore.getState().filterSpeaker('Arjun');
    expect(useMeetingStore.getState().speakerFilter).toBeNull();
  });
});

describe('parts of speech', () => {
  it('shows the tag beside each entity in the transcript, and hides it on request', async () => {
    seed();
    render(
      <>
        <EntityTagBar />
        <TranscriptPanel />
      </>,
    );
    expect(screen.getAllByTestId('entity-pos').map((el) => el.textContent)).toEqual(['NNP', 'NNP', 'NNP']);
    await userEvent.click(screen.getByRole('button', { name: /pos tags: on/i }));
    expect(screen.queryByTestId('entity-pos')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /pos tags: off/i })).toHaveAttribute('aria-pressed', 'false');
  });

  it('keeps the tag out of the highlighted words themselves', () => {
    seed();
    render(<TranscriptPanel />);
    expect(screen.getAllByTestId('entity-mention')[0]).toHaveTextContent(/^ERR_5011$/);
  });

  it('names an entity’s usual tag in the list', async () => {
    seed();
    render(<EntityTagBar />);
    await userEvent.click(screen.getByRole('button', { name: /errors/i }));
    expect(screen.getByRole('dialog')).toHaveTextContent('POS: NNP');
  });

  it('offers no toggle when nothing is tagged, as from an older server', () => {
    useMeetingStore.setState({
      entities: [{ ...entity('ERROR_CODE', 'ERR_1', []), mentions: [] }],
    });
    render(<EntityTagBar />);
    expect(screen.queryByRole('button', { name: /pos tags/i })).not.toBeInTheDocument();
  });

  it('remembers the choice when the meeting changes', () => {
    useMeetingStore.getState().togglePos();
    useMeetingStore.getState().reset();
    expect(useMeetingStore.getState().showPos).toBe(false);
    useMeetingStore.getState().togglePos();
  });
});

describe('EntityTagBar: Call 1 types', () => {
  it('shows a plural pill with its own glyph for every new type', () => {
    const events: ServerEvent[] = [
      seg('s1', '1-0', 'Arnav', 'JWT p95 300 seconds user_id v2.4 t3.medium 502'),
      entity('TECH', 'JWT', [['s1', 0]]),
      entity('METRIC', 'p95', [['s1', 4]]),
      entity('QUANTITY', '300 seconds', [['s1', 8]]),
      entity('IDENTIFIER', 'user_id', [['s1', 20]]),
      entity('VERSION', 'v2.4', [['s1', 28]]),
      entity('INSTANCE', 't3.medium', [['s1', 33]]),
      entity('HTTP_STATUS', '502', [['s1', 43]]),
    ];
    useMeetingStore.setState(events.reduce(applyEvent, useMeetingStore.getState()));
    render(<EntityTagBar />);
    const labels = screen.getAllByTestId('entity-tag').map((p) => p.textContent?.replace(/\d.*$/, ''));
    expect(labels).toEqual(['⚙Tech', '_Identifiers', '≈Metrics', '#Quantities', 'vVersions', '▣Instances', '⇄HTTP statuses']);
  });
});
