import { describe, it, expect, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Sidebar } from '../src/shell/Sidebar.js';
import { useSession, type Role } from '../src/session.js';

const props = {
  route: { view: 'home' } as const,
  open: true,
  onToggleOpen: () => undefined,
  meetings: [],
  documentCount: 0,
  theme: 'dark' as const,
  onToggleTheme: () => undefined,
};
const signedInAs = (role: Role): void =>
  useSession.setState({ status: 'user', role, user: { id: 'u1', email: 'mo@acme.dev', name: 'Mo' }, team: { id: 'o1', name: 'Acme' } });

afterEach(() => {
  useSession.setState({ status: 'open', role: null, user: null, team: null });
});

describe('Sidebar', () => {
  it('shows who is signed in, with their role and team', () => {
    signedInAs('member');
    render(<Sidebar {...props} />);
    const profile = screen.getByRole('link', { name: 'My profile' });
    expect(profile).toHaveTextContent('Mo');
    expect(profile).toHaveTextContent('Member · Acme');
    expect(screen.queryByRole('link', { name: 'Team' })).toBeNull();
  });

  it('offers the Team page to Owners and Admins', () => {
    signedInAs('admin');
    render(<Sidebar {...props} />);
    expect(screen.getByRole('link', { name: 'Team' })).toHaveAttribute('href', '/?view=team');
  });

  it('shows no account outside a signed-in session', () => {
    render(<Sidebar {...props} />);
    expect(screen.queryByRole('link', { name: 'My profile' })).toBeNull();
  });
});
