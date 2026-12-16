/** @vitest-environment jsdom */
import '../../setup';
import { describe, it, expect, vi } from 'vitest';
import { screen, fireEvent } from '@testing-library/react';
import { HandoffPatientTable } from '@/features/handoff/components/HandoffPatientTable';
import { render } from '../../integration/setup';
import { BEDS } from '@/constants/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { DataFactory } from '@/tests/factories/DataFactory';

describe('HandoffPatientTable', () => {
  const mockRecord: DailyRecord = DataFactory.createMockDailyRecord('2025-01-01', {
    beds: {
      R1: DataFactory.createMockPatient('R1', {
        patientName: 'Patient 1',
        clinicalEvents: [
          { id: 'e1', name: 'Cirugía P1', date: '2025-01-01', note: '', createdAt: '' },
        ],
      }),
      R2: DataFactory.createMockPatient('R2', { patientName: 'Patient 2' }),
    },
  });

  const defaultProps = {
    visibleBeds: BEDS.filter(b => b.id === 'R1' || b.id === 'R2'),
    record: mockRecord,
    noteField: 'handoffNoteDayShift' as const,
    onNoteChange: vi.fn(),
    clinicalEventActions: {
      onAdd: vi.fn(),
      onUpdate: vi.fn(),
      onDelete: vi.fn(),
    },
    tableHeaderClass: 'bg-slate-50',
    readOnly: false,
    shouldShowPatient: () => true,
  };

  it('toggles global expansion state when header button is clicked', () => {
    render(<HandoffPatientTable {...defaultProps} />);

    // Inicialmente el evento no debería estar visible
    expect(screen.queryByText('Cirugía P1')).not.toBeInTheDocument();

    // Botón de expansión global
    const globalExpandBtn = screen.getByTitle(/Expandir todos los eventos/i);
    fireEvent.click(globalExpandBtn);

    // Ahora debería aparecer el evento
    expect(screen.getByText('Cirugía P1')).toBeInTheDocument();

    // Botón de colapso global
    const globalCollapseBtn = screen.getByTitle(/Colapsar todos los eventos/i);
    fireEvent.click(globalCollapseBtn);

    expect(screen.queryByText('Cirugía P1')).not.toBeInTheDocument();
  });

  it('shows a blocked bed with its reason in the nursing handoff', () => {
    const blockedRecord: DailyRecord = DataFactory.createMockDailyRecord('2025-01-01', {
      beds: {
        R1: DataFactory.createMockPatient('R1', {
          patientName: 'Paciente bloqueado',
          isBlocked: true,
          blockedReason: 'Aislamiento',
        }),
        R2: DataFactory.createMockPatient('R2', { patientName: 'Paciente visible' }),
      },
    });

    render(<HandoffPatientTable {...defaultProps} record={blockedRecord} />);

    expect(screen.getByText('BLOQUEADA:')).toBeInTheDocument();
    expect(screen.getByText(/Aislamiento/)).toBeInTheDocument();
    expect(screen.getByText('Paciente visible')).toBeInTheDocument();
  });
  it('uses the same visibility decision for the rows and empty shift message', () => {
    const visible = vi.fn(() => false);
    const { rerender } = render(
      <HandoffPatientTable {...defaultProps} shouldShowPatient={visible} />
    );
    expect(screen.getByText(/No hay pacientes registrados/)).toBeInTheDocument();
    expect(screen.queryByText('Patient 1')).not.toBeInTheDocument();
    rerender(<HandoffPatientTable {...defaultProps} shouldShowPatient={id => id === 'R1'} />);
    expect(screen.queryByText(/No hay pacientes registrados/)).not.toBeInTheDocument();
  });
});
