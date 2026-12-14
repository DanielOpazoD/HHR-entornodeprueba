// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import PizZip from 'pizzip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuditDocumentsResult } from '@/features/audit-documents/eloisa-history';
import type { MMRADExam } from '@/features/radiology/services/mmradService';

const mocks = vi.hoisted(() => ({
  audit: vi.fn(),
  auditCancel: vi.fn(),
  lab: vi.fn(),
  search: vi.fn(),
  checkDigit: vi.fn(),
  pdf: vi.fn(),
  download: vi.fn(),
  health: vi.fn(),
  joinGate: null as Promise<void> | null,
}));

vi.mock('@/features/audit-documents/eloisa-history', () => ({
  requestAuditDocuments: (...args: unknown[]) => mocks.audit(...args),
}));
vi.mock('@/features/rayen-import/clinical-panel', async importOriginal => ({
  ...(await importOriginal<typeof import('@/features/rayen-import/clinical-panel')>()),
  requestRayenExtensionHealth: (...args: unknown[]) => mocks.health(...args),
}));
vi.mock('@/features/laboratory/hospitalization-reports', () => ({
  useSyslabHospitalizationReports: (params: unknown) => mocks.lab(params),
}));
vi.mock('@/features/radiology/services/mmradService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/radiology/services/mmradService')>();
  return {
    ...actual,
    searchMMRADExams: (...args: unknown[]) => mocks.search(...args),
    searchMMRADCheckDigitExams: (...args: unknown[]) => mocks.checkDigit(...args),
    fetchMMRADPdfBlob: (...args: unknown[]) => mocks.pdf(...args),
  };
});
vi.mock('@/utils/downloadBlob', () => ({
  downloadBlob: (...args: unknown[]) => mocks.download(...args),
}));
// The real pdf-lib, behind a gate a test can hold to act while the PDF is being joined.
vi.mock('@/services/pdf/pdfLibRuntime', () => ({
  loadPdfLibGenerationRuntime: async () => {
    await mocks.joinGate;
    return import('pdf-lib');
  },
}));

import { ClinicalExplorerHeader } from '@/features/census/components/clinical-explorer/ClinicalExplorerHeader';
import { openMMRADExamListMemory } from '@/features/radiology/controllers/radiologyExamListMemory';
import { SESSION_OWNER_KEY } from '@/services/session/sessionOwnerKey';
import { setSessionGeneration } from '@/services/session/sessionStorageTransition';

import {
  HISTORY_NAME,
  RUT,
  configureDefaultExplorerDownloadMocks,
  ctExam,
  okRecord,
  openDialog,
  otherPatient,
  patient,
  readBytes,
  readDownloadedPdfWidths,
  renderHeader,
  syntheticPdf,
  xRay,
} from './clinicalExplorerDownload.testSupport';

const downloadedWidths = (): Promise<number[]> => readDownloadedPdfWidths(mocks.download);

const auditAnswers = (result: Promise<AuditDocumentsResult>) =>
  mocks.audit.mockReturnValue({ result, cancel: mocks.auditCancel });

describe('ClinicalExplorerDownloadDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    mocks.joinGate = null;
    // 01:30 on 7 November in Santiago is still 6 November at the hospital (TIME-02).
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-07T04:30:00Z'));
    await configureDefaultExplorerDownloadMocks(mocks);
  });

  afterEach(() => {
    act(() => setSessionGeneration(null));
    vi.useRealTimers();
  });

  it('offers every part, the stay range on the hospital calendar and one joined PDF', () => {
    renderHeader();
    const dialog = openDialog();
    for (const name of [/Ficha clínica/, /Exámenes de sangre/, /Informes de TAC/]) {
      expect(within(dialog).getByRole('checkbox', { name })).toBeChecked();
    }
    expect(within(dialog).getByLabelText('Exámenes desde')).toHaveValue('2026-11-01');
    expect(within(dialog).getByLabelText('Exámenes hasta')).toHaveValue('2026-11-06');
    expect(within(dialog).getByRole('radio', { name: 'Un PDF unido' })).toBeChecked();

    fireEvent.change(within(dialog).getByLabelText('Exámenes desde'), {
      target: { value: '2026-11-08' },
    });
    expect(
      within(dialog).getByText('La fecha «desde» es posterior a la fecha «hasta».')
    ).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Descargar' })).toBeDisabled();
  });

  it('joins the Eloísa record, the Syslab results and the CT report, in that order', async () => {
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    expect(mocks.download.mock.calls[0]?.[1]).toBe(
      'PACIENTE SINTETICO - Ficha examenes e informes TAC - 2026-11-06.pdf'
    );
    // Ficha (100), the A4 results page HHR writes (595), then the original CT PDF (300).
    expect(await downloadedWidths()).toEqual([100, 595, 300]);
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({
        // Only the stays that touch the admission day: the episode's is chosen from them.
        patients: [{ run: '123456785', dateFrom: '2026-11-01', dateTo: '2026-11-01' }],
        documentTypes: ['history'],
      })
    );
    expect(mocks.lab).toHaveBeenCalledWith(
      expect.objectContaining({ rut: RUT, episodeId: 'ep-1', admissionDate: '2026-11-01' })
    );
    expect(mocks.search).toHaveBeenCalledWith(
      expect.objectContaining({ rut: RUT, dateFrom: '2026-11-01' })
    );
    expect(mocks.pdf).toHaveBeenCalledTimes(1);
    expect(await within(dialog).findByRole('status')).toHaveTextContent(
      'Descargado como «PACIENTE SINTETICO - Ficha examenes e informes TAC - 2026-11-06.pdf».'
    );
  });

  it('says which part failed and why, and downloads the rest only when asked', async () => {
    auditAnswers(
      Promise.resolve({
        ok: false,
        error: 'La extensión Eloísa no respondió. Actualízala y recarga esta página.',
      })
    );
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Falta parte de lo pedido. Puedes descargar lo disponible o volver a intentarlo.'
    );
    const progress = within(dialog).getByRole('list', { name: 'Avance de la descarga' });
    expect(progress).toHaveTextContent(
      'La extensión Eloísa no respondió. Actualízala y recarga esta página.'
    );
    expect(progress).toHaveTextContent('1 informe del 01-11-2026 al 06-11-2026');
    expect(mocks.download).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar lo disponible' }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    expect(await downloadedWidths()).toEqual([595, 300]);
  });

  it('packs what was gathered in another format without asking the sources again', async () => {
    auditAnswers(Promise.resolve({ ok: false, error: 'La extensión Eloísa no respondió.' }));
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));
    await within(dialog).findByRole('alert');

    fireEvent.click(within(dialog).getByRole('radio', { name: 'Archivos separados (ZIP)' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar lo disponible' }));

    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const [blob, name] = mocks.download.mock.calls[0] as [Blob, string];
    expect(name).toMatch(/\.zip$/);
    expect(Object.keys(new PizZip(await readBytes(blob)).files)).toEqual([
      '2 PACIENTE SINTETICO - Examenes de laboratorio - 2026-11-01 a 2026-11-06.pdf',
      '3 PACIENTE SINTETICO - Informe TAC - 2026-11-03 - TC torax.pdf',
    ]);
    expect(mocks.audit).toHaveBeenCalledTimes(1);
    expect(mocks.search).toHaveBeenCalledTimes(1);
  });

  it('names the CT report that did not come and writes the one MMRAD has only as text', async () => {
    const textOnly: MMRADExam = {
      ...ctExam,
      nombre_examen: 'TC cerebro',
      fecha_examen: '02/11/2026 18:00',
      pdf_url: null,
      report: {
        title: 'TC de cerebro',
        technique: null,
        antecedentesClinicos: null,
        findings: 'Hallazgo sintético.',
        impression: 'Impresión sintética.',
      },
    };
    const missing: MMRADExam = {
      ...ctExam,
      nombre_examen: 'TC abdomen',
      fecha_examen: '05/11/2026 09:00',
      pdf_url: 'https://mmrad.example/pdf/missing',
    };
    mocks.search.mockResolvedValue({ rut: RUT, examenes: [missing, ctExam, textOnly] });
    mocks.pdf.mockImplementation(async (url: string) => {
      if (url.endsWith('missing')) throw new Error('No se pudo obtener el PDF original de MMRAD.');
      return new Blob([await syntheticPdf(300)], { type: 'application/pdf' });
    });
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Falta parte de lo pedido/);
    expect(within(dialog).getByRole('list', { name: 'Avance de la descarga' })).toHaveTextContent(
      'No se pudo descargar: TC abdomen (05-11-2026 09:00).'
    );
    // Only the CT studies with an original PDF are asked to MMRAD; the text one is written here.
    expect(mocks.pdf.mock.calls.map(call => call[0])).toEqual([
      'https://mmrad.example/pdf/synthetic',
      'https://mmrad.example/pdf/missing',
    ]);
    expect(mocks.download).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar lo disponible' }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    // Ficha, results, then the CT studies oldest first: the text report (A4) and the original.
    expect(await downloadedWidths()).toEqual([100, 595, 595, 300]);
  });

  it('tells a Syslab that asks for its session from one without reports', async () => {
    mocks.lab.mockReturnValue({
      phase: 'login-required',
      analysis: null,
      pending: 0,
      exams: [],
      pendingLinks: [],
      message: '',
      refreshing: false,
      progress: null,
    });
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Falta parte de lo pedido/);
    expect(within(dialog).getByRole('list', { name: 'Avance de la descarga' })).toHaveTextContent(
      'Syslab pide iniciar sesión.'
    );
    expect(mocks.download).not.toHaveBeenCalled();

    mocks.lab.mockReturnValue({
      phase: 'empty',
      analysis: null,
      pending: 0,
      exams: [],
      pendingLinks: [],
      message: '',
      refreshing: false,
      progress: null,
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Volver a intentar' }));
    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    expect(within(dialog).getByRole('list', { name: 'Avance de la descarga' })).toHaveTextContent(
      'Sin informes de Syslab del 01-11-2026 al 06-11-2026.'
    );
    expect(await downloadedWidths()).toEqual([100, 300]);
  });

  it('saves nothing when cancelled while the file is being joined', async () => {
    let open: () => void = () => undefined;
    mocks.joinGate = new Promise(resolve => (open = resolve));
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));
    expect(await within(dialog).findByText('Armando el archivo…')).toBeVisible();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    await act(async () => {
      open();
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(mocks.download).not.toHaveBeenCalled();
    expect(within(dialog).getByRole('button', { name: 'Descargar' })).toBeEnabled();
  });

  it('states a stay without CT and packs separate files when the ZIP is chosen', async () => {
    mocks.search.mockResolvedValue({ rut: RUT, examenes: [xRay] });
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Archivos separados (ZIP)' }));
    // Taken out and put back, the record still comes first.
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Ficha clínica/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Ficha clínica/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    const [blob, name] = mocks.download.mock.calls[0] as [Blob, string];
    expect(name).toBe('PACIENTE SINTETICO - Ficha examenes e informes TAC - 2026-11-06.zip');
    expect(Object.keys(new PizZip(await readBytes(blob)).files)).toEqual([
      `1 ${HISTORY_NAME}`,
      '2 PACIENTE SINTETICO - Examenes de laboratorio - 2026-11-01 a 2026-11-06.pdf',
    ]);
    const progress = within(dialog).getByRole('list', { name: 'Avance de la descarga' });
    expect(
      within(progress)
        .getAllByRole('listitem')
        .map(item => item.textContent)
    ).toEqual([
      expect.stringMatching(/^Ficha clínica/),
      expect.stringMatching(/^Exámenes de sangre/),
      expect.stringMatching(/^Informes de TAC · MMRADSin TAC en esta hospitalización\./),
    ]);
    expect(mocks.pdf).not.toHaveBeenCalled();
  });

  it('reports a failed MMRAD search as a failure, never as a stay without CT', async () => {
    // The session already remembers an empty check-digit answer for this stay: that proves nothing.
    localStorage.setItem(SESSION_OWNER_KEY, 'owner-synthetic');
    act(() => setSessionGeneration('session-a'));
    openMMRADExamListMemory({ rut: RUT, dateFrom: '2026-11-01', dateTo: '' }).remember({
      rut: RUT,
      examenes: [],
      check_digit_search: 'partial',
    });
    mocks.search.mockRejectedValue(new Error('Servidor MMRAD no disponible.'));
    mocks.checkDigit.mockResolvedValue({ rut: RUT, examenes: [], check_digit_search: 'partial' });
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Falta parte de lo pedido/);
    const progress = within(dialog).getByRole('list', { name: 'Avance de la descarga' });
    expect(progress).toHaveTextContent('MMRAD no respondió: Servidor MMRAD no disponible.');
    expect(progress).not.toHaveTextContent('Sin TAC');
    expect(mocks.download).not.toHaveBeenCalled();
    localStorage.removeItem(SESSION_OWNER_KEY);
  });

  it('reads Syslab from an earlier «desde» and leaves out the parts not chosen', async () => {
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Ficha clínica/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /Informes de TAC/ }));
    fireEvent.change(within(dialog).getByLabelText('Exámenes desde'), {
      target: { value: '2026-10-25' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

    await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
    expect(mocks.lab).toHaveBeenLastCalledWith(
      expect.objectContaining({ admissionDate: '2026-10-25' })
    );
    expect(mocks.audit).not.toHaveBeenCalled();
    expect(mocks.search).not.toHaveBeenCalled();
    expect(await downloadedWidths()).toEqual([595]);
  });

  it('stops the run on a session change: the extension is told to cancel and nothing is saved', async () => {
    let settle: (result: AuditDocumentsResult) => void = () => undefined;
    auditAnswers(new Promise(resolve => (settle = resolve)));
    mocks.auditCancel.mockImplementation(() => settle({ ok: false, cancelled: true }));
    act(() => setSessionGeneration('session-a'));
    renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));
    await waitFor(() => expect(mocks.audit).toHaveBeenCalledTimes(1));

    act(() => setSessionGeneration('session-b'));

    expect(mocks.auditCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('closes and stops when another patient is chosen, and does not reopen on return', async () => {
    auditAnswers(new Promise(() => undefined));
    const view = renderHeader();
    const dialog = openDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));
    await waitFor(() => expect(mocks.audit).toHaveBeenCalledTimes(1));

    view.rerender(
      <ClinicalExplorerHeader
        patient={otherPatient!}
        onRequestExams={vi.fn()}
        censusDate="2026-11-06"
        indicationDate={null}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.auditCancel).toHaveBeenCalledTimes(1);

    view.rerender(
      <ClinicalExplorerHeader
        patient={patient!}
        onRequestExams={vi.fn()}
        censusDate="2026-11-06"
        indicationDate={null}
      />
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  describe('one patient, one episode', () => {
    it('checks the extension version first and never starts an old one that saves on its own', async () => {
      mocks.health.mockResolvedValue({
        report: { version: '0.48.65', protocolVersion: 5, checkedAt: '2026-11-04T12:00:00Z' },
      });
      renderHeader();
      const dialog = openDialog();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

      expect(await within(dialog).findByRole('alert')).toBeVisible();
      expect(within(dialog).getByRole('list', { name: 'Avance de la descarga' })).toHaveTextContent(
        'La extensión Eloísa v0.48.65 no puede entregar la ficha a esta página. Actualízala a la versión 0.48.71 o superior para incluirla.'
      );
      expect(mocks.audit).not.toHaveBeenCalled();
      expect(mocks.download).not.toHaveBeenCalled();
    });

    it('leaves the record out when two stays start on the admission day, and says why', async () => {
      const zip = new PizZip();
      const second = HISTORY_NAME.replace('.pdf', ' (2).pdf');
      zip.file(
        '00 Resumen.csv',
        '\uFEFFRUT;Nombre;Ingreso;Egreso;Documento;Resultado;Archivo\r\n' +
          `12.345.678-5;PACIENTE SINTÉTICO;2026-11-01;En curso;Historial de hospitalización;Descargado;${HISTORY_NAME}\r\n` +
          `12.345.678-5;PACIENTE SINTÉTICO;2026-11-01;2026-11-04;Historial de hospitalización;Descargado;${second}\r\n`
      );
      zip.file(HISTORY_NAME, await syntheticPdf(100), { binary: true });
      zip.file(second, await syntheticPdf(110), { binary: true });
      const archive = new Blob([zip.generate({ type: 'uint8array' })], { type: 'application/zip' });
      auditAnswers(Promise.resolve({ ...(await okRecord()), archive }));
      renderHeader();
      const dialog = openDialog();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

      expect(await within(dialog).findByRole('alert')).toBeVisible();
      expect(within(dialog).getByRole('list', { name: 'Avance de la descarga' })).toHaveTextContent(
        /2 hospitalizaciones de este RUT que empiezan el 01-11-2026/
      );
      expect(mocks.download).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar lo disponible' }));
      await waitFor(() => expect(mocks.download).toHaveBeenCalledTimes(1));
      // Neither history goes in: only the lab results and the CT report.
      expect(await downloadedWidths()).toEqual([595, 300]);
    });

    it('stops and closes when the RUN of the patient in the bed is corrected mid-run', async () => {
      auditAnswers(new Promise(() => undefined));
      const view = renderHeader();
      const dialog = openDialog();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));
      await waitFor(() => expect(mocks.audit).toHaveBeenCalledTimes(1));

      const corrected = { ...patient!, data: { ...patient!.data, rut: '11.111.111-1' } };
      view.rerender(
        <ClinicalExplorerHeader
          patient={corrected}
          onRequestExams={vi.fn()}
          censusDate="2026-11-06"
          indicationDate={null}
        />
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(mocks.auditCancel).toHaveBeenCalledTimes(1);
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 20));
      });
      expect(mocks.download).not.toHaveBeenCalled();
    });

    it('never searches MMRAD without an admission day, so no other stay can come in', async () => {
      const withoutAdmission = { ...patient!, data: { ...patient!.data, admissionDate: '' } };
      renderHeader(withoutAdmission);
      const dialog = openDialog();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

      expect(await within(dialog).findByRole('alert')).toBeVisible();
      expect(within(dialog).getByRole('list', { name: 'Avance de la descarga' })).toHaveTextContent(
        'no se puede saber qué TAC son de esta hospitalización'
      );
      expect(mocks.search).not.toHaveBeenCalled();
      expect(mocks.pdf).not.toHaveBeenCalled();
      expect(mocks.download).not.toHaveBeenCalled();
    });

    it('leaves out CT studies after a past census day: they may belong to a later stay', async () => {
      render(
        <ClinicalExplorerHeader
          patient={patient!}
          onRequestExams={vi.fn()}
          censusDate="2026-11-02"
          indicationDate={null}
        />
      );
      const dialog = openDialog();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Descargar' }));

      expect(await within(dialog).findByRole('alert')).toBeVisible();
      expect(within(dialog).getByRole('list', { name: 'Avance de la descarga' })).toHaveTextContent(
        /Posteriores al 02-11-2026: TC tórax \(03-11-2026 10:15\)\. No van incluidos/
      );
      expect(mocks.pdf).not.toHaveBeenCalled();
      expect(mocks.download).not.toHaveBeenCalled();
    });
  });
});
