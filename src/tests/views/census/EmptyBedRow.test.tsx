// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EmptyBedRow } from '@/features/census/components/EmptyBedRow';
import { BedType } from '@/types/domain/beds';
import type { TableColumnConfig } from '@/context/TableConfigContext';

describe('EmptyBedRow', () => {
  const columns: TableColumnConfig = {
    actions: 42,
    bed: 96,
    type: 64,
    name: 190,
    access: 64,
    rut: 128,
    age: 56,
    diagnosis: 220,
    specialty: 112,
    status: 0,
    admission: 128,
    dmi: 0,
    scores: 0,
    cqx: 0,
    upc: 0,
  };

  it('opens only from the add-patient button, not from the row shell', () => {
    const onActivate = vi.fn();

    render(
      <table>
        <tbody>
          <EmptyBedRow
            bed={{ id: 'R4', name: 'R4', type: BedType.MEDIA, isCuna: false }}
            columns={columns}
            visibleColumnCount={9}
            onActivate={onActivate}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByText('R4'));
    expect(onActivate).not.toHaveBeenCalled();

    const addButton = screen.getByRole('button', { name: /agregar paciente/i });
    expect(addButton).toHaveClass('opacity-0', 'group-hover:opacity-100', 'focus:opacity-100');
    fireEvent.click(addButton);
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onActivate).toHaveBeenCalledWith('R4');
  });

  it('shows the bed as visually empty while a clear awaits remote confirmation', () => {
    const onActivate = vi.fn();

    render(
      <table>
        <tbody>
          <EmptyBedRow
            bed={{ id: 'R4', name: 'R4', type: BedType.MEDIA, isCuna: false }}
            columns={columns}
            visibleColumnCount={9}
            onActivate={onActivate}
            isPendingClear
          />
        </tbody>
      </table>
    );

    expect(screen.getByRole('status', { name: 'Guardando limpieza de la cama' })).toBeVisible();
    expect(screen.queryByText(/Confirmando limpieza/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /agregar paciente/i })).not.toBeInTheDocument();
    expect(screen.getByRole('row')).toHaveAttribute('aria-busy', 'true');
    expect(onActivate).not.toHaveBeenCalled();
  });
});
