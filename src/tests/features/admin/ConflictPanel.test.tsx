// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConflictPanel } from '@/features/admin/components/internal/ConflictPanel';
import type { Conflict } from '@/features/admin/hooks/usePatientAnalysis';

const sampleConflicts: Conflict[] = [
  {
    rut: '11.111.111-1',
    description: 'Múltiples nombres registrados',
    options: ['Paciente Alfa', 'Paciente Alfa Apellido'],
    records: [{ date: '2026-12-20', bedId: 'R1', name: 'Paciente Alfa' }],
  },
];

describe('ConflictPanel', () => {
  it('defaults to master-index-only resolution and requires explicit opt-in to rewrite history', () => {
    const onResolve = vi.fn();
    render(<ConflictPanel conflicts={sampleConflicts} onResolve={onResolve} />);

    const toggle = screen.getByRole('button', { name: /Solo índice maestro/i });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    fireEvent.click(screen.getByRole('button', { name: /Paciente Alfa Apellido/i }));
    expect(onResolve).toHaveBeenLastCalledWith('11.111.111-1', 'Paciente Alfa Apellido', false);

    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: /Incluir historial \(activo\)/i })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    fireEvent.click(screen.getByRole('button', { name: /Paciente Alfa Apellido/i }));
    expect(onResolve).toHaveBeenLastCalledWith('11.111.111-1', 'Paciente Alfa Apellido', true);
  });
});
