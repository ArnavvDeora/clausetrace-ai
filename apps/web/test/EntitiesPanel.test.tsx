import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EntityExtractedEvent } from '@clausetrace/shared';
import { useIncidentStore } from '../src/store/incidentStore.js';
import { EntitiesPanel } from '../src/panels/EntitiesPanel.js';

const entity = (
  entityId: string,
  entityType: EntityExtractedEvent['entityType'],
  value: string,
): EntityExtractedEvent => ({
  type: 'entity:extracted',
  incidentId: '3f8a1c2e-0000-4000-8000-000000000011',
  seq: '1-0',
  entityId,
  entityType,
  value,
  confidence: 0.9,
  mentions: [],
});

beforeEach(() => {
  useIncidentStore.getState().reset();
});

describe('EntitiesPanel', () => {
  it('says nothing has been extracted yet when empty', () => {
    render(<EntitiesPanel />);
    expect(screen.getByText(/no entities yet/i)).toBeInTheDocument();
  });

  it('renders a chip per entity', () => {
    useIncidentStore.setState({
      entities: [
        entity('e-1', 'ERROR_CODE', 'ERR_5011'),
        entity('e-2', 'SERVICE_NAME', 'payment-svc'),
      ],
    });
    render(<EntitiesPanel />);
    expect(screen.getAllByTestId('entity-chip')).toHaveLength(2);
  });

  it('groups chips by type', () => {
    useIncidentStore.setState({
      entities: [entity('e-1', 'ERROR_CODE', 'ERR_5011'), entity('e-2', 'ERROR_CODE', 'HTTP-503')],
    });
    render(<EntitiesPanel />);
    expect(screen.getByText('Error code')).toBeInTheDocument();
  });

  it('carries a glyph on every chip, never colour alone', () => {
    useIncidentStore.setState({ entities: [entity('e-1', 'ERROR_CODE', 'ERR_5011')] });
    render(<EntitiesPanel />);
    expect(screen.getByTestId('entity-chip')).toHaveTextContent('!');
  });

  it('counts the entities in the panel header', () => {
    useIncidentStore.setState({
      entities: [
        entity('e-1', 'ERROR_CODE', 'ERR_5011'),
        entity('e-2', 'FILE_PATH', 'src/db/pool.ts'),
      ],
    });
    render(<EntitiesPanel />);
    expect(screen.getByText('Entities · 2')).toBeInTheDocument();
  });

  it('keeps a stable group order as entities arrive', () => {
    useIncidentStore.setState({ entities: [entity('e-1', 'SERVICE_NAME', 'payment-svc')] });
    const { rerender } = render(<EntitiesPanel />);
    useIncidentStore.setState({
      entities: [entity('e-1', 'SERVICE_NAME', 'payment-svc'), entity('e-2', 'ERROR_CODE', 'ERR_1')],
    });
    rerender(<EntitiesPanel />);
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    // Error code is declared before Service in the style table, so it stays first.
    expect(headings).toEqual(['Error code', 'Service']);
  });
});

describe('EntitiesPanel — focus', () => {
  beforeEach(() => {
    useIncidentStore.getState().reset();
    useIncidentStore.setState({
      entities: [
        entity('ERROR_CODE:ERR_5011', 'ERROR_CODE', 'ERR_5011'),
        entity('SERVICE_NAME:payment-svc', 'SERVICE_NAME', 'payment-svc'),
      ],
    });
  });

  it('makes every chip a button, because every chip does something now', () => {
    render(<EntitiesPanel />);
    expect(screen.getAllByRole('button')).toHaveLength(2);
  });

  it('focuses the entity that was clicked', async () => {
    render(<EntitiesPanel />);
    await userEvent.click(screen.getByRole('button', { name: /ERR_5011/ }));
    expect(useIncidentStore.getState().focusedEntityId).toBe('ERROR_CODE:ERR_5011');
  });

  it('marks the focused chip as pressed, so the state is visible', async () => {
    render(<EntitiesPanel />);
    const chip = screen.getByRole('button', { name: /ERR_5011/ });
    await userEvent.click(chip);
    expect(chip).toHaveAttribute('aria-pressed', 'true');
  });

  it('clears the focus when the same chip is clicked again', async () => {
    render(<EntitiesPanel />);
    const chip = screen.getByRole('button', { name: /ERR_5011/ });
    await userEvent.click(chip);
    await userEvent.click(chip);
    expect(useIncidentStore.getState().focusedEntityId).toBeNull();
  });

  it('leaves the other chips unpressed', async () => {
    render(<EntitiesPanel />);
    await userEvent.click(screen.getByRole('button', { name: /ERR_5011/ }));
    expect(screen.getByRole('button', { name: /payment-svc/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });
});
