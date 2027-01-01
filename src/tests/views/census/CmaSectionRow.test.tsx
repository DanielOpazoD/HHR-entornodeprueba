// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { CmaSectionRow } from '@/features/census/components/CmaSectionRow';
import { DataFactory } from '@/tests/factories/DataFactory';
import { CensusTestHarness, createCensusTestUIValue } from '@/tests/support/censusTestHarness';

const downloadReport = vi.hoisted(() => vi.fn().mockResolvedValue({ ok: true, opened: true }));
const ui = createCensusTestUIValue();
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness ui={ui}>{children}</CensusTestHarness>
);
const render = (node: ReactElement) => renderBare(node, { wrapper });
vi.mock('@/features/rayen-import/census-status', () => ({
  loadRayenHospitalizationBridge: vi.fn(async () => ({
    requestRayenStatisticalDischargeReport: downloadReport,
  })),
}));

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
  beforeEach(() => {
    vi.clearAllMocks();
  });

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

  it('renders harmonized date/time cells without inline intervention-type select', () => {
    const item = DataFactory.createMockCMA({
      id: 'cma-1',
      bedName: 'CMA R2',
      patientName: 'Paciente Test',
      dischargeTime: '11:00',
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

    expect(screen.getByText('CMA R2')).toBeInTheDocument();
    expect(screen.getByText('Paciente Test')).toBeInTheDocument();
    expect(screen.getByText('11:00')).toBeInTheDocument();
    expect(screen.getByText('30-04-2026')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });

  it.each([
    [
      'gestion_camas',
      {
        source: 'gestion_camas' as const,
        lineageId: 'synthetic-cma',
        syncRunId: 'synthetic-run',
        classifiedAt: '2026-04-30T12:00:00.000Z',
      },
      '900001',
      true,
    ],
    [
      'reclassified from gestion_camas',
      {
        source: 'reclassified' as const,
        lineageId: 'synthetic-cma',
        syncRunId: 'synthetic-run',
        previousMovementId: 'd-1',
        previousClassification: 'discharge' as const,
        classifiedAt: '2026-04-30T12:00:00.000Z',
      },
      '900002',
      true,
    ],
    [
      'manual',
      {
        source: 'manual' as const,
        lineageId: 'synthetic-cma',
        classifiedAt: '2026-04-30T12:00:00.000Z',
      },
      '900003',
      false,
    ],
  ])(
    'offers the Egreso PDF download button for %s CMA rows when backed by Gestión de Camas',
    async (_label, movementProvenance, clinicalEpisodeId, shouldShowButton) => {
      const item = DataFactory.createMockCMA({
        id: 'cma-egreso',
        patientName: 'Paciente CMA',
        clinicalEpisodeId,
        movementProvenance,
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

      const button = screen.queryByRole('button', { name: /Descargar PDF del egreso/i });
      if (shouldShowButton) {
        expect(button).toBeInTheDocument();
        expect(button).toHaveTextContent('Egreso');
        fireEvent.click(button!);
        await waitFor(() => expect(downloadReport).toHaveBeenCalledWith(clinicalEpisodeId));
      } else {
        expect(button).not.toBeInTheDocument();
      }
    }
  );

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
    fireEvent.click(screen.getByRole('menuitem', { name: /documentos clínicos/i }));

    expect(await screen.findByTestId('clinical-documents-modal')).toHaveTextContent(
      'Docs Paciente CMA Snapshot 33.333.333-3 ep_cma_case 2026-04-30 R3'
    );
  });

  it('flags CMA rows whose movementDate differs from the census date and offers Paciente no válido only for accredited episodes', () => {
    const onMarkInvalid = vi.fn().mockResolvedValue(undefined);
    const accreditedItem = DataFactory.createMockCMA({
      id: 'cma-off-day',
      movementDate: '2026-04-29',
      clinicalEpisodeId: 'ep_cma_accredited',
    });

    const { rerender } = render(
      <table>
        <tbody>
          <CmaSectionRow
            item={accreditedItem}
            recordDate="2026-04-30"
            onUpdate={vi.fn()}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            onConvertToDischarge={vi.fn()}
            onMarkInvalid={onMarkInvalid}
          />
        </tbody>
      </table>
    );

    expect(screen.getByTestId('movement-outside-export-day')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paciente no válido' }));
    expect(onMarkInvalid).toHaveBeenCalledWith(accreditedItem, 'ep_cma_accredited');

    const legacyItem = DataFactory.createMockCMA({
      id: 'cma-same-day',
      movementDate: '2026-04-30',
      clinicalEpisodeId: 'legacy_ep_shared',
    });
    rerender(
      <table>
        <tbody>
          <CmaSectionRow
            item={legacyItem}
            recordDate="2026-04-30"
            onUpdate={vi.fn()}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onDelete={vi.fn()}
            onConvertToDischarge={vi.fn()}
            onMarkInvalid={onMarkInvalid}
          />
        </tbody>
      </table>
    );
    expect(screen.queryByTestId('movement-outside-export-day')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    expect(screen.queryByRole('button', { name: 'Más opciones' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Paciente no válido' })).not.toBeInTheDocument();
  });
});
