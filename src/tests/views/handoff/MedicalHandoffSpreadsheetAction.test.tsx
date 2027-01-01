// @vitest-environment jsdom
import { fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MedicalHandoffSpreadsheetAction } from '@/features/handoff/components/MedicalHandoffSpreadsheetAction';
import { DataFactory } from '@/tests/factories/DataFactory';
import { CensusTestHarness, createCensusTestUIValue } from '@/tests/support/censusTestHarness';
import { BedType } from '@/types/domain/beds';
import * as spreadsheet from '@/features/handoff/controllers/medicalHandoffSpreadsheetController';

const success = vi.fn();
const error = vi.fn();

const ui = createCensusTestUIValue({ success, error });
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness ui={ui}>{children}</CensusTestHarness>
);
const render = (node: ReactElement) => renderBare(node, { wrapper });

const bed = { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false };
const patient = DataFactory.createMockPatient('R1', {
  patientName: 'Paciente Uno',
  pathology: 'Inicial',
});
const record = DataFactory.createMockDailyRecord('2026-08-07', { beds: { R1: patient } });
const props = { record, visibleBeds: [bed], professionalsCatalog: [] };

describe('MedicalHandoffSpreadsheetAction', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('creates the daily sheet and refreshes it when the census date changes', async () => {
    const replace = vi.fn();
    const pendingWindow = {
      closed: false,
      close: vi.fn(),
      document: { title: '' },
      location: { replace },
      opener: window,
    };
    const openWindow = vi.spyOn(window, 'open').mockReturnValue(pendingWindow as unknown as Window);
    const openSpreadsheet = vi.fn().mockResolvedValue({
      spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-id/edit',
      created: true,
      rowCount: 1,
      date: '2026-08-07',
      storageStatus: 'configured',
    });

    const buildRows = vi.spyOn(spreadsheet, 'buildMedicalHandoffSpreadsheetRows');
    const { rerender } = render(
      <MedicalHandoffSpreadsheetAction {...props} openSpreadsheet={openSpreadsheet} />
    );
    const edited = { ...record, beds: { R1: { ...patient, pathology: 'Editado' } } };
    rerender(
      <MedicalHandoffSpreadsheetAction
        {...props}
        record={edited}
        openSpreadsheet={openSpreadsheet}
      />
    );
    expect(buildRows).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /crear entrega de turno médica/i }));

    await waitFor(() =>
      expect(openSpreadsheet).toHaveBeenCalledWith({
        date: '2026-08-07',
        rows: [expect.objectContaining({ diagnosis: 'Editado', bed: 'R1' })],
      })
    );
    expect(replace).toHaveBeenCalledWith('https://docs.google.com/spreadsheets/d/sheet-id/edit');
    fireEvent.click(await screen.findByRole('button', { name: /abrir entrega de turno médica/i }));
    expect(buildRows).toHaveBeenCalledTimes(1);
    expect(openSpreadsheet).toHaveBeenCalledTimes(1);
    buildRows.mockRestore();
    expect(openWindow).toHaveBeenLastCalledWith(
      'https://docs.google.com/spreadsheets/d/sheet-id/edit',
      '_blank',
      'noopener,noreferrer'
    );

    rerender(
      <MedicalHandoffSpreadsheetAction
        {...props}
        record={{ ...record, date: '2026-08-08' }}
        openSpreadsheet={openSpreadsheet}
      />
    );
    expect(
      screen.getByRole('button', { name: /crear entrega de turno médica/i })
    ).toBeInTheDocument();
    openWindow.mockRestore();
  });

  it('reports a recovered institutional folder without exposing technical identifiers', async () => {
    const pendingWindow = {
      closed: false,
      close: vi.fn(),
      document: { title: '' },
      location: { replace: vi.fn() },
      opener: window,
    };
    const openWindow = vi.spyOn(window, 'open').mockReturnValue(pendingWindow as unknown as Window);

    render(
      <MedicalHandoffSpreadsheetAction
        {...props}
        openSpreadsheet={vi.fn().mockResolvedValue({
          spreadsheetUrl: 'https://docs.google.com/spreadsheets/d/sheet-id/edit',
          created: false,
          rowCount: 1,
          date: '2026-08-07',
          storageStatus: 'recovered',
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /crear entrega de turno médica/i }));

    await waitFor(() =>
      expect(success).toHaveBeenCalledWith(
        'Planilla recuperada',
        'HHR recuperó la carpeta institucional y dejó disponible la entrega médica.'
      )
    );
    expect(JSON.stringify(success.mock.calls)).not.toContain('folder-');
    openWindow.mockRestore();
  });

  it('is disabled when the census has no patients to export', () => {
    render(<MedicalHandoffSpreadsheetAction {...props} record={{ ...record, beds: {} }} />);

    expect(screen.getByRole('button', { name: /crear entrega de turno médica/i })).toBeDisabled();
  });

  it('ignores blocked, blank and hidden patients when enabling export', () => {
    render(
      <MedicalHandoffSpreadsheetAction
        {...props}
        visibleBeds={[bed, { ...bed, id: 'R2' }]}
        record={{
          ...record,
          beds: {
            R1: { ...patient, isBlocked: true },
            R2: { ...patient, patientName: '  ' },
            R3: patient,
          },
        }}
      />
    );
    expect(screen.getByRole('button')).toBeDisabled();
  });

  it('does not reuse a late response after a same-day edit', async () => {
    const openWindow = vi.spyOn(window, 'open').mockReturnValue(null);
    const openSpreadsheet = vi
      .fn()
      .mockResolvedValue({ spreadsheetUrl: 'https://example.invalid/previous' });
    const { rerender } = render(
      <MedicalHandoffSpreadsheetAction {...props} openSpreadsheet={openSpreadsheet} />
    );
    fireEvent.click(screen.getByRole('button'));
    rerender(
      <MedicalHandoffSpreadsheetAction
        {...props}
        record={{ ...record, beds: { R1: { ...patient, pathology: 'Nuevo' } } }}
        openSpreadsheet={openSpreadsheet}
      />
    );
    await waitFor(() => expect(screen.getByRole('button')).toBeEnabled());
    expect(screen.getByRole('button')).toHaveAccessibleName(/crear entrega de turno médica/i);
    openWindow.mockRestore();
  });

  it('does not call the backend when occupied beds and cribs exceed the row limit', () => {
    const openSpreadsheet = vi.fn();
    const visibleBeds = Array.from({ length: 41 }, (_, index) => ({ ...bed, id: String(index) }));
    const beds = Object.fromEntries(
      visibleBeds.map(({ id }) => [id, { ...patient, clinicalCrib: patient }])
    );

    render(
      <MedicalHandoffSpreadsheetAction
        {...props}
        visibleBeds={visibleBeds}
        record={{ ...record, beds }}
        openSpreadsheet={openSpreadsheet}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /crear entrega de turno médica/i }));

    expect(openSpreadsheet).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      'No se pudo preparar la planilla',
      expect.stringContaining('máximo de 80 filas')
    );
  });
});
