// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BlockedBedsGrid } from '@/features/census/components/bed-manager/BlockedBedsGrid';

describe('BlockedBedsGrid', () => {
  it('calls onBedClick with selected bed payload', () => {
    const onBedClick = vi.fn();
    render(
      <BlockedBedsGrid
        beds={[
          { id: 'R1', name: 'R1', isBlocked: true, blockedReason: 'Mantención' },
          { id: 'R2', name: 'R2', isBlocked: false },
        ]}
        disabled={false}
        onBedClick={onBedClick}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: 'Gestionar cama R1: Bloqueada' }));
    expect(onBedClick).toHaveBeenCalledWith({
      id: 'R1',
      name: 'R1',
      isBlocked: true,
      blockedReason: 'Mantención',
    });
  });

  it('respects disabled state', () => {
    const onBedClick = vi.fn();
    render(
      <BlockedBedsGrid
        beds={[{ id: 'R3', name: 'R3', isBlocked: false }]}
        disabled={true}
        onBedClick={onBedClick}
      />
    );

    const button = screen.getByRole('button', { name: 'Gestionar cama R3: Disponible' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(onBedClick).not.toHaveBeenCalled();
  });

  it('marks occupied unblocked beds as Ocupada and disables blocking them', () => {
    const onBedClick = vi.fn();
    render(
      <BlockedBedsGrid
        beds={[
          { id: 'R1', name: 'R1', isBlocked: false, isOccupied: true },
          { id: 'R2', name: 'R2', isBlocked: true, isOccupied: true, blockedReason: 'Aislamiento' },
        ]}
        disabled={false}
        onBedClick={onBedClick}
      />
    );

    const occupiedBtn = screen.getByRole('button', { name: 'Gestionar cama R1: Ocupada' });
    expect(occupiedBtn).toBeDisabled();
    fireEvent.click(occupiedBtn);
    expect(onBedClick).not.toHaveBeenCalled();

    const blockedBtn = screen.getByRole('button', { name: 'Gestionar cama R2: Bloqueada' });
    expect(blockedBtn).not.toBeDisabled();
    fireEvent.click(blockedBtn);
    expect(onBedClick).toHaveBeenCalledTimes(1);
  });
});
