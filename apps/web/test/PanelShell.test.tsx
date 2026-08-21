import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PanelShell } from '../src/components/PanelShell.js';

describe('PanelShell', () => {
  it('renders its children when ready', () => {
    render(
      <PanelShell title="Seen before" status="ready" emptyMessage="none">
        <p>a match</p>
      </PanelShell>,
    );
    expect(screen.getByText('a match')).toBeInTheDocument();
  });

  it('shows the empty message instead of children when empty', () => {
    render(
      <PanelShell title="Seen before" status="empty" emptyMessage="No similar incidents yet.">
        <p>a match</p>
      </PanelShell>,
    );
    expect(screen.getByText('No similar incidents yet.')).toBeInTheDocument();
    expect(screen.queryByText('a match')).not.toBeInTheDocument();
  });

  it('shows a loading indicator', () => {
    render(
      <PanelShell title="Seen before" status="loading" emptyMessage="none">
        <p>a match</p>
      </PanelShell>,
    );
    expect(screen.getByTestId('panel-loading')).toBeInTheDocument();
  });

  it('shows the error message when errored', () => {
    render(
      <PanelShell
        title="Seen before"
        status="error"
        emptyMessage="none"
        errorMessage="Retrieval is unavailable."
      >
        <p>a match</p>
      </PanelShell>,
    );
    expect(screen.getByText('Retrieval is unavailable.')).toBeInTheDocument();
  });

  it('still renders children when degraded, with a banner naming the reduction', () => {
    // Degraded means worse results, not no results — hiding them would be a lie in
    // the other direction.
    render(
      <PanelShell title="Entities" status="degraded" emptyMessage="none">
        <p>a chip</p>
      </PanelShell>,
    );
    expect(screen.getByText('a chip')).toBeInTheDocument();
    expect(screen.getByTestId('panel-degraded')).toBeInTheDocument();
  });

  it('still renders children when stale, marked as stale', () => {
    render(
      <PanelShell title="Entities" status="stale" emptyMessage="none">
        <p>a chip</p>
      </PanelShell>,
    );
    expect(screen.getByText('a chip')).toBeInTheDocument();
    expect(screen.getByTestId('panel-stale')).toBeInTheDocument();
  });

  it('shows the count in the header when given one', () => {
    render(
      <PanelShell title="Entities" status="ready" count={7} emptyMessage="none">
        <p>a chip</p>
      </PanelShell>,
    );
    expect(screen.getByText('Entities · 7')).toBeInTheDocument();
  });

  it('names the panel for assistive technology', () => {
    render(
      <PanelShell title="Seen before" status="ready" emptyMessage="none">
        <p>a match</p>
      </PanelShell>,
    );
    expect(screen.getByLabelText('Seen before')).toBeInTheDocument();
  });
});
