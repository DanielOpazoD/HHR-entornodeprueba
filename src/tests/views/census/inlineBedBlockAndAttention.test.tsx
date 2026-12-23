// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BEDS } from '@/constants/beds';
import { DEFAULT_COLUMN_WIDTHS } from '@/context/TableConfigContext';
import { EmptyBedRow } from '@/features/census/components/EmptyBedRow';
import { PatientMainRowBlockedCell } from '@/features/census/components/patient-row/PatientMainRowBlockedCell';
import { CensusAttentionBar } from '@/features/census/components/CensusAttentionBar';
import { buildToggleBlockedBedPatches } from '@/hooks/controllers/bedManagementPatchController';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('inline bed blocking and calm attention bar', () => {
  it('blocks a regular empty bed inline using quick reason chips without touching patient admission', () => {
    const onActivate = vi.fn();
    const onBlockBed = vi.fn();
    const regularBed = BEDS.find(b => b.id === 'R2')!;

    render(
      <table>
        <tbody>
          <EmptyBedRow
            bed={regularBed}
            columns={DEFAULT_COLUMN_WIDTHS}
            visibleColumnCount={10}
            onActivate={onActivate}
            onBlockBed={onBlockBed}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Agregar paciente' }));
    expect(onActivate).toHaveBeenCalledWith('R2');

    fireEvent.click(screen.getByRole('button', { name: 'Bloquear cama R2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(onBlockBed).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Aislamiento' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }));
    expect(onBlockBed).toHaveBeenCalledWith('R2', 'Aislamiento');
  });

  it('omits inline blocking on extra beds and read-only rows', () => {
    const extraBed = BEDS.find(b => b.id === 'BOX1')!;
    render(
      <table>
        <tbody>
          <EmptyBedRow
            bed={extraBed}
            columns={DEFAULT_COLUMN_WIDTHS}
            visibleColumnCount={10}
            onActivate={vi.fn()}
            onBlockBed={vi.fn()}
          />
        </tbody>
      </table>
    );
    expect(screen.queryByRole('button', { name: /bloquear cama/i })).not.toBeInTheDocument();
  });

  it('edits blocked reason inline and unblocks directly on blocked rows', () => {
    const onUpdateBlockedReason = vi.fn();
    const onUnblockBed = vi.fn();

    render(
      <table>
        <tbody>
          <tr>
            <PatientMainRowBlockedCell
              bedName="R1"
              blockedReason="Mantención"
              canEdit
              onUpdateBlockedReason={onUpdateBlockedReason}
              onUnblockBed={onUnblockBed}
            />
          </tr>
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Editar motivo de bloqueo de cama R1' }));
    fireEvent.click(screen.getByRole('button', { name: 'Aseo terminal' }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
    expect(onUpdateBlockedReason).toHaveBeenCalledWith('Aseo terminal');

    fireEvent.click(screen.getByRole('button', { name: 'Desbloquear cama R1' }));
    expect(onUnblockBed).toHaveBeenCalledTimes(1);
  });

  it('keeps Enter to save, Escape to cancel and the validation error inline in the shared editor', () => {
    const onBlockBed = vi.fn();
    const parentKeyDown = vi.fn();
    const regularBed = BEDS.find(b => b.id === 'R2')!;

    render(
      <div onKeyDown={parentKeyDown}>
        <table>
          <tbody>
            <EmptyBedRow
              bed={regularBed}
              columns={DEFAULT_COLUMN_WIDTHS}
              visibleColumnCount={10}
              onActivate={vi.fn()}
              onBlockBed={onBlockBed}
            />
          </tbody>
        </table>
      </div>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Bloquear cama R2' }));
    const field = screen.getByRole('textbox', { name: 'Motivo de bloqueo para cama R2' });
    expect(field).toHaveFocus();

    fireEvent.keyDown(field, { key: 'Enter' });
    const requiredMessage = 'El motivo es requerido para bloquear una cama';
    expect(screen.getByRole('alert')).toHaveTextContent(requiredMessage);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(requiredMessage);

    fireEvent.change(field, { target: { value: 'Aislamiento' } });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(parentKeyDown).not.toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' }));
    expect(onBlockBed).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Bloquear cama R2' }));
    const reopened = screen.getByRole('textbox', { name: 'Motivo de bloqueo para cama R2' });
    expect(reopened).toHaveValue('');
    fireEvent.change(reopened, { target: { value: '  Mantención  ' } });
    fireEvent.keyDown(reopened, { key: 'Enter' });
    expect(onBlockBed).toHaveBeenCalledWith('R2', 'Mantención');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('shows one plain blocked label with its actions behind the shared reveal', () => {
    const onUpdateBlockedReason = vi.fn();
    const blockedCell = (blockedReason?: string) => (
      <table>
        <tbody>
          <tr>
            <PatientMainRowBlockedCell
              bedName="R1"
              blockedReason={blockedReason}
              canEdit
              onUpdateBlockedReason={onUpdateBlockedReason}
              onUnblockBed={vi.fn()}
            />
          </tr>
        </tbody>
      </table>
    );
    const { rerender } = render(blockedCell('Mantención'));

    expect(screen.getByText('Bloqueada · Mantención')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Desbloquear cama R1' }).parentElement).toHaveClass(
      'hhr-reveal'
    );

    fireEvent.click(screen.getByRole('button', { name: 'Editar motivo de bloqueo de cama R1' }));
    const field = screen.getByRole('textbox', { name: 'Editar motivo de bloqueo de cama R1' });
    expect(field).toHaveValue('Mantención');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onUpdateBlockedReason).not.toHaveBeenCalled();
    expect(screen.getByText('Bloqueada · Mantención')).toBeInTheDocument();

    rerender(blockedCell('  '));
    expect(screen.getByText('Bloqueada')).toBeInTheDocument();
  });

  it('never unblocks a bed concurrently blocked by another user when an explicit reason is given', () => {
    const record = DataFactory.createMockDailyRecord('2026-07-01', {
      beds: {
        R2: DataFactory.createMockPatient('R2', {
          patientName: '',
          isBlocked: true,
          blockedReason: 'Mantención',
        }),
      },
    });
    const patch = buildToggleBlockedBedPatches(record, 'R2', 'Aislamiento');
    expect(patch).toEqual({
      'beds.R2.isBlocked': true,
      'beds.R2.blockedReason': 'Aislamiento',
    });
  });

  it('renders CensusAttentionBar neutrally without amber highlight when 0 scales are due', () => {
    render(<CensusAttentionBar compact beds={{}} censusIsoDay="2026-07-01" activeFilter="all" />);
    const button = screen.getByTestId('census-attention-filter-scale');
    expect(button).toHaveClass('text-slate-400', 'border-transparent');
    expect(button.querySelector('svg')).toHaveClass('text-slate-400');
  });

  it('keeps persistent duration:0 warnings protected from transient toast eviction', async () => {
    const { selectNotificationSlot } = await import('@/context/ui/uiContextController');
    const persistent = {
      id: 'n-1',
      type: 'warning' as const,
      title: 'Edición pendiente no aplicada',
      duration: 0,
    };
    const transient1 = { id: 'n-2', type: 'info' as const, title: 'Info 1', duration: 5000 };
    const transient2 = { id: 'n-3', type: 'info' as const, title: 'Info 2', duration: 5000 };
    const slot = selectNotificationSlot([persistent, transient1, transient2], {
      type: 'info',
      title: 'Info 3',
    });
    expect(slot?.removedId).toBe('n-2');
    expect(slot?.visible.map(item => item.id)).toContain('n-1');
  });
});
