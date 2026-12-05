// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { CmaSectionRow } from '@/features/census/components/CmaSectionRow';
import { DataFactory } from '@/tests/factories/DataFactory';

vi.mock('@/features/census/components/PatientHospitalizationReportsDialog', () => ({
  PatientHospitalizationReportsDialog: ({
    isOpen,
    currentEpisodeId,
  }: {
    isOpen: boolean;
    currentEpisodeId?: string;
  }) =>
    isOpen ? <div data-testid="hospitalization-reports-dialog">{currentEpisodeId}</div> : null,
}));

vi.mock('@/features/clinical-documents', () => ({
  ClinicalDocumentsModal: ({
    isOpen,
    patient,
    currentDateString,
    bedId,
  }: {
    isOpen: boolean;
    patient: { patientName?: string; rut?: string; clinicalEpisodeId?: string };
    currentDateString: string;
    bedId: string;
  }) =>
    isOpen ? (
      <div data-testid="clinical-documents-modal">
        Docs {patient.patientName} {patient.rut} {patient.clinicalEpisodeId} {currentDateString}{' '}
        {bedId}
      </div>
    ) : null,
}));

describe('CmaSectionRow', () => {
  it('shows admission date beneath the identity and opens epicrisis from the CMA row', async () => {
    const item = DataFactory.createMockCMA({
      patientName: 'Paciente CMA',
      rut: 'A33206667',
      clinicalEpisodeId: '141338',
      originalData: DataFactory.createMockPatient('R1', { admissionDate: '2026-04-29' }),
    });
    render(
      <table>
        <tbody>
          <CmaSectionRow
            item={item}
            recordDate="2026-04-30"
            onUpdate={vi.fn()}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            onConvertToDischarge={vi.fn()}
          />
        </tbody>
      </table>
    );
    expect(screen.getByText('FI: 29-04-2026')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Ver epicrisis de Paciente CMA' }));
    expect(await screen.findByTestId('hospitalization-reports-dialog')).toHaveTextContent('141338');
  });

  it('renders item values and emits update callbacks', () => {
    const item = DataFactory.createMockCMA({
      id: 'cma-1',
      patientName: 'Paciente Test',
      dischargeTime: '11:00',
    });
    const onUpdate = vi.fn();

    render(
      <table>
        <tbody>
          <CmaSectionRow
            item={item}
            recordDate="2026-04-30"
            onUpdate={onUpdate}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            onConvertToDischarge={vi.fn()}
          />
        </tbody>
      </table>
    );

    expect(screen.getByText('Paciente Test')).toBeInTheDocument();

    fireEvent.change(screen.getByDisplayValue('11:00'), {
      target: { value: '12:15' },
    });
    expect(onUpdate).toHaveBeenCalledWith('cma-1', { dischargeTime: '12:15' });
  });

  it('uses fallback undo title when record has no original bed', () => {
    const item = DataFactory.createMockCMA({
      id: 'cma-2',
      originalBedId: undefined,
    });

    render(
      <table>
        <tbody>
          <CmaSectionRow
            item={item}
            recordDate="2026-04-30"
            onUpdate={vi.fn()}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            onConvertToDischarge={vi.fn()}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    expect(
      screen.getByRole('menuitem', { name: /Deshacer \(sin datos originales\)/i })
    ).toBeInTheDocument();
  });

  it('does not expose IEEH and preserves the shared actions menu', () => {
    const item = DataFactory.createMockCMA({
      id: 'cma-ieeh',
      dischargeTime: '19:45',
      originalBedId: 'R1',
      originalData: DataFactory.createMockPatient('R1', { patientName: 'Paciente CMA' }),
    });

    render(
      <table>
        <tbody>
          <CmaSectionRow
            item={item}
            recordDate="2026-04-30"
            onUpdate={vi.fn()}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            onConvertToDischarge={vi.fn()}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    expect(
      screen.queryByRole('menuitem', {
        name: /Generar Informe Estadístico de Egreso \(IEEH\)/i,
      })
    ).not.toBeInTheDocument();
  });

  it('sends the complete CMA item when delete is requested from the menu', () => {
    const item = DataFactory.createMockCMA({ id: 'cma-delete-row' });
    const onDelete = vi.fn();

    render(
      <table>
        <tbody>
          <CmaSectionRow
            item={item}
            recordDate="2026-04-30"
            onUpdate={vi.fn()}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={onDelete}
            onConvertToDischarge={vi.fn()}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /eliminar/i }));

    expect(onDelete).toHaveBeenCalledWith(item);
  });

  it('edits CMA data in an accessible dialog that closes with Escape', () => {
    const item = DataFactory.createMockCMA({ id: 'cma-edit', patientName: 'Paciente Test' });

    render(
      <table>
        <tbody>
          <CmaSectionRow
            item={item}
            recordDate="2026-04-30"
            onUpdate={vi.fn()}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            onConvertToDischarge={vi.fn()}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /editar datos cma/i }));
    const dialog = screen.getByRole('dialog', { name: /Editar datos CMA — Paciente Test/ });
    expect(dialog).toHaveTextContent('Diagnóstico de egreso');

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens clinical documents for a discharged CMA case from the shared menu', async () => {
    const item = DataFactory.createMockCMA({
      id: 'cma-docs',
      patientName: 'Paciente CMA',
      rut: '33.333.333-3',
      clinicalEpisodeId: 'ep_cma_case',
      originalBedId: 'R3',
      originalData: DataFactory.createMockPatient('R3', {
        patientName: 'Paciente CMA Snapshot',
        rut: '33.333.333-3',
        clinicalEpisodeId: 'ep_old_snapshot',
      }),
    });

    render(
      <table>
        <tbody>
          <CmaSectionRow
            item={item}
            recordDate="2026-04-30"
            onUpdate={vi.fn()}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            onConvertToDischarge={vi.fn()}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: /visualizar documentos clínicos/i }));

    expect(await screen.findByTestId('clinical-documents-modal')).toHaveTextContent(
      'Docs Paciente CMA Snapshot 33.333.333-3 ep_cma_case 2026-04-30 R3'
    );
  });
});
