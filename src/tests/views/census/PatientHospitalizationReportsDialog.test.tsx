// @vitest-environment jsdom
import { act, fireEvent, render as renderBare, screen, waitFor } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  download: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock('@/features/rayen-import/bridge/hospitalizationReportsBridge', () => ({
  requestRayenHospitalizationEpisodes: (...args: unknown[]) => mocks.list(...args),
  requestRayenHospitalizationDocument: (...args: unknown[]) => mocks.download(...args),
}));

import { PatientHospitalizationReportsDialog } from '@/features/census/components/PatientHospitalizationReportsDialog';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';
import { CensusTestHarness, createCensusTestUIValue } from '@/tests/support/censusTestHarness';

const ui = createCensusTestUIValue({ success: mocks.success, error: mocks.error });
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness ui={ui}>{children}</CensusTestHarness>
);
const render = (node: ReactElement) => renderBare(node, { wrapper });

describe('PatientHospitalizationReportsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue({
      ok: true,
      episodes: [
        { encId: '200', startDate: '2026-07-18', endDate: '', active: true },
        { encId: '100', startDate: '2025-05-01', endDate: '2025-05-05', active: false },
      ],
    });
    mocks.download.mockResolvedValue({ ok: true, opened: true });
  });

  it('reserves episode rows during lookup without a moving spinner', () => {
    mocks.list.mockImplementation(() => new Promise(() => undefined));
    render(
      <PatientHospitalizationReportsDialog
        isOpen
        onClose={vi.fn()}
        patientName="Paciente de prueba"
        patientRun="17.752.753-1"
      />
    );

    const placeholder = screen.getByTestId('reports-loading-content');
    expect(placeholder.parentElement).toHaveAttribute('aria-busy', 'true');
    expect(placeholder.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
    expect(placeholder.querySelector('.animate-spin')).toBeNull();
  });

  it('discards a late response after a patient change and retries only the visible patient', async () => {
    let finish!: (result: unknown) => void;
    mocks.list
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finish = resolve;
          })
      )
      .mockRejectedValueOnce(new Error('offline'));
    const props = { isOpen: true, onClose: vi.fn(), patientName: 'Caso A', patientRun: 'TEST-A' };
    const view = render(<PatientHospitalizationReportsDialog {...props} />);
    await waitFor(() => expect(mocks.list).toHaveBeenCalledOnce());
    view.rerender(
      <PatientHospitalizationReportsDialog {...props} patientName="Caso B" patientRun="TEST-B" />
    );
    const retry = await screen.findByRole('button', { name: 'Reintentar' });
    await act(async () => finish({ ok: false, error: 'Error anterior' }));
    expect(screen.queryByText('Error anterior')).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByText('18-07-2026 – hospitalización vigente')).toBeVisible();
    expect(mocks.list.mock.calls.map(([request]) => request.patientRun)).toEqual([
      'TEST-A',
      'TEST-B',
      'TEST-B',
    ]);
  });

  it('does not request episodes when the dialog closes before the bridge is ready', async () => {
    const view = render(
      <PatientHospitalizationReportsDialog
        isOpen
        onClose={vi.fn()}
        patientName="Caso A"
        patientRun="TEST-A"
      />
    );
    view.unmount();
    await vi.dynamicImportSettled();
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it('opens above the clinical side panel', () => {
    render(
      <PatientHospitalizationReportsDialog
        isOpen
        onClose={vi.fn()}
        patientName="Paciente de prueba"
        patientRun="17.752.753-1"
      />
    );

    const reports = screen.getByTestId('patient-hospitalization-reports-dialog');
    expect(reports.closest<HTMLElement>('.fixed.inset-0')).toHaveStyle({
      zIndex: String(LAYER_Z_INDEX.modal),
    });
    expect(LAYER_Z_INDEX.modal).toBeGreaterThan(LAYER_Z_INDEX.drawer);
  });

  it('lists multiple episodes and requests each document for the selected hospitalization', async () => {
    render(
      <PatientHospitalizationReportsDialog
        isOpen
        onClose={vi.fn()}
        patientName="Paciente de prueba"
        patientRun="17.752.753-1"
        currentEpisodeId="200"
        censusDate="2026-07-19"
      />
    );

    expect(await screen.findByText('18-07-2026 – hospitalización vigente')).toBeInTheDocument();
    expect(screen.getByText('01-05-2025 – 05-05-2025')).toBeInTheDocument();
    expect(screen.getByText('Episodio del censo')).toBeInTheDocument();
    expect(mocks.list).toHaveBeenCalledWith({
      patientName: 'Paciente de prueba',
      patientRun: '17.752.753-1',
      clinicalEpisodeId: '200',
      admissionDate: undefined,
      censusDate: '2026-07-19',
    });

    const epicrisisButtons = screen.getAllByRole('button', { name: 'Epicrisis médica' });
    fireEvent.click(epicrisisButtons[1]);
    await waitFor(() =>
      expect(mocks.download).toHaveBeenCalledWith({
        patientRun: '17.752.753-1',
        admissionDate: '2025-05-01',
        censusDate: '2026-07-19',
        clinicalEpisodeId: '100',
        documentType: 'epicrisis',
      })
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Epicrisis enfermería' })[0]).toBeEnabled()
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Epicrisis enfermería' })[0]);
    await waitFor(() =>
      expect(mocks.download).toHaveBeenCalledWith(
        expect.objectContaining({
          clinicalEpisodeId: '200',
          documentType: 'nursing-epicrisis',
          admissionDate: '2026-07-18',
        })
      )
    );
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Ficha completa' })[0]).toBeEnabled()
    );

    const historyButtons = screen.getAllByRole('button', { name: 'Ficha completa' });
    fireEvent.click(historyButtons[0]);
    await waitFor(() =>
      expect(mocks.download).toHaveBeenCalledWith({
        patientRun: '17.752.753-1',
        admissionDate: '2026-07-18',
        censusDate: '2026-07-19',
        clinicalEpisodeId: '200',
        documentType: 'history',
      })
    );
  });

  it.each([
    ['failed response', 'Eloísa no respondió.'],
    ['rejected request', 'Eloísa no entregó la lista de hospitalizaciones.'],
  ])('allows retry after %s', async (failure, message) => {
    if (failure === 'failed response')
      mocks.list.mockResolvedValueOnce({ ok: false, error: message });
    else mocks.list.mockRejectedValueOnce(new Error('Connection lost'));
    render(
      <PatientHospitalizationReportsDialog
        isOpen
        onClose={vi.fn()}
        patientName="Paciente de prueba"
        patientRun="17.752.753-1"
      />
    );

    expect(await screen.findByText(message)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findAllByRole('button', { name: 'Epicrisis médica' })).toHaveLength(2);
  });

  it('shows direct episode status as unknown and disables full history without an admission date', async () => {
    mocks.list.mockResolvedValueOnce({
      ok: true,
      episodes: [{ encId: '141814', startDate: '', endDate: '' }],
    });
    render(
      <PatientHospitalizationReportsDialog
        isOpen
        onClose={vi.fn()}
        patientName="RN sin RUN"
        patientRun=""
        currentEpisodeId="141814"
      />
    );

    expect(await screen.findByText('Fecha de ingreso no disponible')).toBeInTheDocument();
    expect(screen.queryByText('Vigente')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Epicrisis médica' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Ficha completa' })).toBeDisabled();
  });

  it('uses the census admission date only for the matching direct episode', async () => {
    mocks.list.mockResolvedValueOnce({
      ok: true,
      episodes: [{ encId: '141814', startDate: '', endDate: '' }],
    });
    render(
      <PatientHospitalizationReportsDialog
        isOpen
        onClose={vi.fn()}
        patientName="RN sin RUN"
        patientRun=""
        currentEpisodeId="141814"
        admissionDate="2026-07-20"
        censusDate="2026-07-21"
      />
    );

    expect(await screen.findByText('20-07-2026 – estado no verificado')).toBeInTheDocument();
    const historyButton = screen.getByRole('button', { name: 'Ficha completa' });
    expect(historyButton).toBeEnabled();

    fireEvent.click(historyButton);
    await waitFor(() =>
      expect(mocks.download).toHaveBeenCalledWith({
        patientRun: '',
        admissionDate: '2026-07-20',
        censusDate: '2026-07-21',
        clinicalEpisodeId: '141814',
        documentType: 'history',
      })
    );
  });

  it('does not inherit the current admission date for a historical episode without dates', async () => {
    mocks.list.mockResolvedValueOnce({
      ok: true,
      episodes: [
        { encId: '200', startDate: '', endDate: '' },
        { encId: '100', startDate: '', endDate: '' },
      ],
    });
    render(
      <PatientHospitalizationReportsDialog
        isOpen
        onClose={vi.fn()}
        patientName="Paciente de prueba"
        patientRun="17.752.753-1"
        currentEpisodeId="200"
        admissionDate="2026-07-20"
      />
    );

    expect(await screen.findByText('20-07-2026 – estado no verificado')).toBeInTheDocument();
    expect(screen.getByText('Fecha de ingreso no disponible')).toBeInTheDocument();
    const historyButtons = screen.getAllByRole('button', { name: 'Ficha completa' });
    expect(historyButtons[0]).toBeEnabled();
    expect(historyButtons[1]).toBeDisabled();

    const epicrisisButtons = screen.getAllByRole('button', { name: 'Epicrisis médica' });
    fireEvent.click(epicrisisButtons[1]);
    await waitFor(() =>
      expect(mocks.download).toHaveBeenCalledWith({
        patientRun: '17.752.753-1',
        clinicalEpisodeId: '100',
        documentType: 'epicrisis',
      })
    );
  });
});
