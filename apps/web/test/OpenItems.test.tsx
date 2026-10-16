import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { OpenItems } from '../src/panels/OpenItems.js';

const items = [
  {
    id: 'a1',
    text: 'Write the session store',
    owner: 'Dev',
    meetingId: 'm1',
    meetingTitle: 'Auth planning',
    createdAt: '2026-10-03T09:00:00.000Z',
  },
];

describe('OpenItems', () => {
  it('lists what earlier meetings left open, with who owns it', () => {
    render(<OpenItems items={items} onDone={async () => {}} />);
    expect(screen.getByText('Write the session store')).toBeInTheDocument();
    expect(screen.getByText('Dev · Auth planning')).toBeInTheDocument();
  });

  it('marks an item done and removes it', async () => {
    const onDone = vi.fn(async () => {});
    render(<OpenItems items={items} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: /mark done/i }));
    await waitFor(() =>
      expect(screen.queryByText('Write the session store')).not.toBeInTheDocument(),
    );
    expect(onDone).toHaveBeenCalledWith('a1');
  });

  it('renders nothing when nothing is open', () => {
    const { container } = render(<OpenItems items={[]} onDone={async () => {}} />);
    expect(container).toBeEmptyDOMElement();
  });
});
