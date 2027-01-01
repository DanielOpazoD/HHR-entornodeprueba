// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { TransferRow } from '@/features/census/components/TransferRow';
import { DataFactory } from '@/tests/factories/DataFactory';
import { CensusTestHarness, createCensusTestUIValue } from '@/tests/support/censusTestHarness';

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

describe('TransferRow', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(['900001', undefined, 'invalid'])(
    'offers the shared discharge download only for a valid episode (%s)',
    async clinicalEpisodeId => {
      const item = DataFactory.createMockTransfer({
        clinicalEpisodeId,
        movementProvenance: {
          source: 'gestion_camas',
          lineageId: 'synthetic-transfer',
          syncRunId: 'synthetic-run',
          classifiedAt: '2026-04-03T12:00:00.000Z',
        },
      });
      render(
        <table>
          <tbody>
            <TransferRow
              item={item}
              recordDate="2026-04-03"
              onUndo={vi.fn()}
              onEdit={vi.fn()}
              onDelete={vi.fn()}
            />
          </tbody>
        </table>
      );
      const button = screen.queryByRole('button', { name: /Descargar PDF del egreso/ });
      if (clinicalEpisodeId === '900001') {
        expect(button).toBeInTheDocument();
        fireEvent.click(button!);
        await waitFor(() => expect(downloadReport).toHaveBeenCalledWith('900001'));
      } else {
        expect(button).not.toBeInTheDocument();
      }
    }
  );

  it('renders transfer center/escort and dispatches actions', () => {
    vi.stubEnv('VITE_TRANSFER_PAPERWORK_PILOT', 'false');
    const item = DataFactory.createMockTransfer({
      id: 't1',
      patientName: 'Paciente Traslado',
      receivingCenter: 'Otro',
      receivingCenterOther: 'Clinica Demo',
      transferEscort: 'Enfermera Demo',
      evacuationMethod: 'Ambulancia',
    });
    const onUndo = vi.fn().mockResolvedValue(undefined);
    const onEdit = vi.fn();
    const onDelete = vi.fn().mockResolvedValue(undefined);

    render(
      <table>
        <tbody>
          <TransferRow
            item={item}
            recordDate="2026-02-14"
            onUndo={onUndo}
            onEdit={onEdit}
            onDelete={onDelete}
          />
        </tbody>
      </table>
    );

    expect(screen.getByText('Paciente Traslado')).toBeInTheDocument();
    expect(screen.getByText('Clinica Demo')).toBeInTheDocument();
    expect(screen.getByText(/Acompaña: Enfermera Demo/)).toBeInTheDocument();

    expect(screen.queryByTitle('Deshacer (Restaurar a Cama)')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    expect(screen.queryByRole('menuitem', { name: /formularios/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Deshacer (Restaurar a Cama)' }));

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Editar' }));

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Eliminar Registro' }));

    expect(onUndo).toHaveBeenCalledWith('t1');
    expect(onEdit).toHaveBeenCalledWith(item);
    expect(onDelete).toHaveBeenCalledWith('t1');
  });

  it.each(['MEDIA', 'INTERMEDIA'])('shows the transfer bed without its %s suffix', bedType => {
    const item = DataFactory.createMockTransfer({ bedName: 'R7', bedType });
    const original = structuredClone(item);
    render(
      <table>
        <tbody>
          <TransferRow
            item={item}
            recordDate="2026-02-14"
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onEdit={vi.fn()}
            onDelete={vi.fn().mockResolvedValue(undefined)}
          />
        </tbody>
      </table>
    );
    expect(screen.getAllByRole('cell')[0]).toHaveTextContent(/^R7$/);
    expect(screen.queryByText(`(${bedType})`)).not.toBeInTheDocument();
    expect(item).toEqual(original);
  });

  it('does not expose the IEEH action', () => {
    const item = DataFactory.createMockTransfer({
      id: 't2',
      patientName: 'Paciente Traslado',
      originalData: DataFactory.createMockPatient('bed1', {
        patientName: 'Paciente Traslado',
      }),
    });
    const onUndo = vi.fn().mockResolvedValue(undefined);
    const onEdit = vi.fn();
    const onDelete = vi.fn().mockResolvedValue(undefined);

    render(
      <table>
        <tbody>
          <TransferRow
            item={item}
            recordDate="2026-02-14"
            onUndo={onUndo}
            onEdit={onEdit}
            onDelete={onDelete}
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

  it('shows explicit missing values without modifying the transfer', () => {
    const item = DataFactory.createMockTransfer({
      patientName: 'Paciente Sintético',
      evacuationMethod: '',
      receivingCenter: 'Otro',
      receivingCenterOther: '',
      diagnosis: '',
    });
    const original = structuredClone(item);
    render(
      <table>
        <tbody>
          <TransferRow
            item={item}
            recordDate="2026-02-14"
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onEdit={vi.fn()}
            onDelete={vi.fn().mockResolvedValue(undefined)}
          />
        </tbody>
      </table>
    );
    expect(screen.getAllByText('Sin informar')).toHaveLength(3);
    expect(item).toEqual(original);
  });

  it('keeps epicrisis visible and omits transfer paperwork from executed transfer actions', async () => {
    vi.stubEnv('VITE_TRANSFER_PAPERWORK_PILOT', 'true');
    const item = DataFactory.createMockTransfer({
      patientName: 'Paciente Traslado',
      clinicalEpisodeId: '141337',
    });
    render(
      <table>
        <tbody>
          <TransferRow
            item={item}
            recordDate="2026-07-19"
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onEdit={vi.fn()}
            onDelete={vi.fn().mockResolvedValue(undefined)}
          />
        </tbody>
      </table>
    );
    expect(screen.queryByRole('button', { name: /formularios/i })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    expect(
      screen.queryByRole('menuitem', { name: 'Formularios de traslado' })
    ).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Ver epicrisis de Paciente Traslado' }));
    expect(await screen.findByTestId('hospitalization-reports-dialog')).toHaveTextContent('141337');
  });

  it('opens clinical documents, exposes Paciente no válido for accredited episodes, and flags off-day transfers', async () => {
    const onMarkInvalid = vi.fn().mockResolvedValue(undefined);
    const item = DataFactory.createMockTransfer({
      id: 't-parity',
      bedId: 'R4',
      patientName: 'Paciente Traslado Paridad',
      rut: '22.222.222-2',
      movementDate: '2026-07-18',
      time: '15:00',
      clinicalEpisodeId: 'ep_transfer_accredited',
      originalData: DataFactory.createMockPatient('R4', {
        patientName: 'Paciente Traslado Snapshot',
        rut: '22.222.222-2',
      }),
    });

    const { rerender } = render(
      <table>
        <tbody>
          <TransferRow
            item={item}
            recordDate="2026-07-19"
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onEdit={vi.fn()}
            onDelete={vi.fn().mockResolvedValue(undefined)}
            onConvertToHomeDischarge={vi.fn().mockResolvedValue(undefined)}
            onMarkInvalid={onMarkInvalid}
          />
        </tbody>
      </table>
    );

    expect(screen.getByTestId('movement-outside-export-day')).toBeInTheDocument();

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Documentos clínicos' }));
    expect(await screen.findByTestId('clinical-documents-modal')).toHaveTextContent(
      'Docs Paciente Traslado Snapshot 22.222.222-2 ep_transfer_accredited 2026-07-18 R4'
    );

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    fireEvent.click(screen.getByRole('button', { name: 'Más opciones' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Paciente no válido' }));
    expect(onMarkInvalid).toHaveBeenCalledWith(item, 'ep_transfer_accredited');

    rerender(
      <table>
        <tbody>
          <TransferRow
            item={{ ...item, id: 't-legacy', clinicalEpisodeId: 'legacy_ep_unaccredited' }}
            recordDate="2026-07-19"
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onEdit={vi.fn()}
            onDelete={vi.fn().mockResolvedValue(undefined)}
            onConvertToHomeDischarge={vi.fn().mockResolvedValue(undefined)}
            onMarkInvalid={onMarkInvalid}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByTitle('Abrir menú de acciones'));
    expect(screen.queryByRole('button', { name: 'Más opciones' })).not.toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Paciente no válido' })).not.toBeInTheDocument();
  });

  it('opens the Editar Traslado modal directly when clicking any editable transfer variable', () => {
    const onEdit = vi.fn();
    const item = DataFactory.createMockTransfer({
      id: 't-direct-edit',
      patientName: 'Paciente Edición Directa',
      diagnosis: 'Diagnóstico Sintético',
      evacuationMethod: 'Avión comercial',
      receivingCenter: 'Hospital Salvador',
      transferEscort: 'TENS',
      time: '',
    });

    render(
      <table>
        <tbody>
          <TransferRow
            item={item}
            recordDate="2026-07-19"
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onEdit={onEdit}
            onDelete={vi.fn().mockResolvedValue(undefined)}
          />
        </tbody>
      </table>
    );

    fireEvent.click(screen.getByRole('button', { name: 'Editar diagnóstico de traslado' }));
    fireEvent.click(screen.getByRole('button', { name: 'Editar medio de traslado' }));
    fireEvent.click(screen.getByRole('button', { name: 'Editar centro destino' }));
    fireEvent.click(screen.getByRole('button', { name: 'Editar acompañante de traslado' }));
    fireEvent.click(screen.getByTestId('transfer-incomplete-indicator'));
    fireEvent.click(screen.getByRole('button', { name: 'Editar fecha y hora de traslado' }));

    expect(onEdit).toHaveBeenCalledTimes(6);
    for (const call of onEdit.mock.calls) {
      expect(call[0]).toBe(item);
    }
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('renders transfer variables as static text when editing is disabled', () => {
    const onEdit = vi.fn();
    const item = DataFactory.createMockTransfer({
      id: 't-readonly',
      diagnosis: 'Diagnóstico Sintético',
      evacuationMethod: 'Avión comercial',
      receivingCenter: 'Hospital Salvador',
      transferEscort: 'TENS',
      time: '',
    });

    render(
      <table>
        <tbody>
          <TransferRow
            item={item}
            recordDate="2026-07-19"
            canEdit={false}
            onUndo={vi.fn().mockResolvedValue(undefined)}
            onEdit={onEdit}
            onDelete={vi.fn().mockResolvedValue(undefined)}
          />
        </tbody>
      </table>
    );

    expect(
      screen.queryByRole('button', { name: 'Editar medio de traslado' })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Editar centro destino' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Editar acompañante de traslado' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Editar fecha y hora de traslado' })
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('transfer-incomplete-indicator').tagName).toBe('DIV');
  });
});
