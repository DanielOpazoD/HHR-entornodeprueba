// @vitest-environment jsdom
import { confirmedReportInput } from '@/tests/services/cudyr/reportFixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, within, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { CudyrView } from '@/features/cudyr';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import { reportInput, reportPatient, reportRecord } from '@/tests/services/cudyr/reportFixtures';
import {
  CensusTestHarness,
  createCensusTestDailyRecordValue,
  createCensusTestUIValue,
} from '@/tests/support/censusTestHarness';
import {
  createAuthRender,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  ui: { setCurrentModule: vi.fn() },
  report: vi.fn(),
  recover: vi.fn(),
  recoveryWindow: vi.fn(),
  review: vi.fn(),
}));
vi.mock('@/features/cudyr/recovery/cudyrMonthlyRecoveryPlan', () => ({
  monthlyRecoveryWindow: (...args: unknown[]) => mocks.recoveryWindow(...args),
}));
vi.mock('@/features/cudyr/recovery/cudyrMonthlyRecovery', () => ({
  monthlyRecoveryWindow: () => ({ last: '2026-10-16' }),
  recoverCudyrMonthlyReports: (...args: unknown[]) => mocks.recover(...args),
}));
vi.unmock('@/context/AuthContext');

vi.mock('@/features/cudyr/hooks/useCudyrReport', () => ({ useCudyrReport: () => mocks.report() }));
vi.mock('@/features/cudyr/components/CudyrExclusionDialog', () => ({
  CudyrExclusionDialog: ({ row, canEdit }: { row: { patientName: string }; canEdit: boolean }) => {
    mocks.review({ row, canEdit });
    return <div role="dialog">Revisando {row.patientName}</div>;
  },
}));
const notifications = createCensusTestUIValue();
const dailyRecord = createCensusTestDailyRecordValue({ date: '2026-10-02' });
const wrapper = ({ children }: { children: ReactNode }) => (
  <CensusTestHarness ui={notifications} dailyRecord={dailyRecord}>
    {children}
  </CensusTestHarness>
);
const render = createAuthRender(
  createTestAuthValue({ role: 'admin', currentUser: createTestAuthUser({ uid: 'synthetic' }) }),
  wrapper
);
const fixture = () =>
  buildCudyrReport(
    confirmedReportInput({
      records: [
        reportRecord('2026-10-02', {
          R1: reportPatient(),
          H1C1: reportPatient({
            bedId: 'H1C1',
            clinicalEpisodeId: 'crib',
            bedMode: 'Cuna',
            patientName: 'RN sintético',
          }),
        }),
      ],
    })
  );
describe('CUDYR daily control', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.recoveryWindow.mockReturnValue({ last: '2026-10-16' });
    mocks.report.mockReturnValue({ data: fixture(), busy: false, error: '', load: mocks.load });
  });
  it('has one source-refresh action and rereads after confirmed recovery', async () => {
    mocks.recover.mockResolvedValue({
      pendingDays: 0,
      reports: [],
      recovered: 0,
      reused: 0,
      failures: [],
    });
    render(<CudyrView ui={mocks.ui} />);
    expect(screen.queryByRole('button', { name: 'Actualizar vista' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Completar y verificar mes' })
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Actualizar CUDYR' })).toHaveLength(1);
    mocks.load.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar CUDYR' }));
    await waitFor(() => expect(mocks.load).toHaveBeenCalledWith('2026-10-01', '2026-10-02', true));
    expect(mocks.recover).toHaveBeenCalledOnce();
    expect(screen.getByText(/Los turnos cerrados ya están verificados/)).toBeInTheDocument();
  });
  it('keeps an enabled Firebase retry when no night has closed', () => {
    mocks.recoveryWindow.mockReturnValue(null);
    render(<CudyrView ui={mocks.ui} />);
    mocks.load.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a leer datos' }));
    expect(mocks.load).toHaveBeenCalledWith('2026-10-01', '2026-10-02', false);
  });
  it('shows historical provenance without changing eligibility or compliance', () => {
    const data = fixture();
    data.rows.find(r => r.patientName === 'Paciente Sintético')!.monthlyEvidence = {
      reportId: 'source',
      sourceDate: '2026-10-03',
      checkedAt: '2026-10-08T18:00:00Z',
      state: 'found',
    };
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    expect(screen.getAllByText('100%')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Fuente del CUDYR de Paciente Sintético' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Resultado válido de Eloísa');
    expect(screen.getByRole('dialog')).toHaveTextContent('2026-10-03');
    expect(screen.getByRole('dialog')).toHaveTextContent('2026-10-02 · noche');
    expect(screen.getByRole('dialog')).toHaveTextContent('Día en Eloísa');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'Gestión de Camas → Informes → Categorización de riesgo dependencia'
    );
  });
  it('accepts an authentic HHR daily census without flagging pending confirmation, while keeping documentary reconstructions gated', () => {
    const data = fixture();
    data.coverage = data.coverage.filter(day => day.date === '2026-10-02');
    data.from = '2026-10-02';
    data.to = '2026-10-02';
    data.rows.forEach(row => {
      row.monthlyEvidence = {
        reportId: 'source',
        sourceDate: '2026-10-03',
        checkedAt: '2026-10-08T18:00:00Z',
        state: 'found',
      };
    });
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    const { rerender } = render(<CudyrView ui={mocks.ui} />);
    const summary = screen.getByLabelText('Estado del archivo CUDYR');
    expect(summary).toHaveTextContent('CUDYR verificados · 1/1 días');
    expect(summary).not.toHaveTextContent('Pacientes del censo por confirmar');
    expect(summary.closest('details')).not.toHaveAttribute('open');
    expect(screen.queryByText(/censos por cotejar/)).not.toBeInTheDocument();

    const reconstructed = structuredClone(data);
    reconstructed.coverage[0].documentaryReconstruction = {
      date: '2026-10-02',
      reason: 'Día reconstruido sin censo original',
      evidenceHashes: ['a'.repeat(64)],
    };
    mocks.report.mockReturnValue({ data: reconstructed, busy: false, error: '', load: mocks.load });
    rerender(<CudyrView ui={mocks.ui} />);
    expect(screen.getByLabelText('Estado del archivo CUDYR')).toHaveTextContent(
      'Pacientes del censo por confirmar'
    );
  });
  it('separates unlinked monthly report positives below the clinical bed table without losing review counts', () => {
    const data = fixture();
    data.rows.push({
      ...data.rows[0],
      key: 'monthly:archive:5:2026-10-02',
      clinicalEpisodeId: '',
      bedId: '',
      bedName: '',
      patientName: 'RN SIN ASOCIAR SINTETICO',
      contextSource: 'eloisa_monthly_report',
      eligibility: 'por_revisar',
      eligibilityReason: 'Paciente recuperado de Eloísa: falta su contexto censal.',
      warnings: ['Categoría oficial sin asociación clínica: identidad o turno ambiguo.'],
    });
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    const table = screen.getByRole('table', { name: /Medias:/ });
    expect(within(table).queryByText('RN SIN ASOCIAR SINTETICO')).not.toBeInTheDocument();
    const unlinked = screen.getByRole('region', { name: 'Evidencias de Eloísa sin asociar' });
    expect(within(unlinked).getByText('RN SIN ASOCIAR SINTETICO')).toBeInTheDocument();
    const filters = screen.getByRole('group', { name: 'Filtrar casos CUDYR' });
    expect(within(filters).getByRole('button', { name: /Por revisar 1/ })).toBeInTheDocument();
  });
  it('runs Actualizar CUDYR inline without opening a modal or showing 0/29 census counters', async () => {
    mocks.recover.mockResolvedValue({
      pendingDays: 1,
      remainingDays: ['2026-10-02'],
      reports: [],
      recovered: 1,
      reused: 0,
      failures: [],
      verification: 'documentary',
    });
    render(<CudyrView ui={mocks.ui} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar CUDYR' }));
    expect(await screen.findByText(/Queda 1 día sin verificar: 02-10-2026/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText(/Censos cotejados/)).not.toBeInTheDocument();
  });
  it('never announces success when failures exist even if remainingDays is empty (P2-6)', async () => {
    mocks.recover.mockResolvedValue({
      pendingDays: 1,
      remainingDays: [],
      reports: [],
      recovered: 0,
      reused: 0,
      failures: ['2026-10'],
      verification: 'documentary',
    });
    render(<CudyrView ui={mocks.ui} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar CUDYR' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/No se pudo completar/);
    expect(screen.queryByText(/quedaron verificados/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reintentar' })).toBeInTheDocument();
  });
  it('ignores stale aborted recovery completion after month switching A -> B -> A (P2-5)', async () => {
    let finishFirst!: (value: unknown) => void;
    let finishSecond!: (value: unknown) => void;
    mocks.recover
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishFirst = resolve;
          })
      )
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishSecond = resolve;
          })
      );
    const { rerender } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar CUDYR' }));
    expect(screen.getByRole('button', { name: 'Actualizando…' })).toBeDisabled();

    // Switch A -> B -> A while first request is still settling.
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-09-15" />);
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);

    fireEvent.click(screen.getByRole('button', { name: 'Actualizar CUDYR' }));
    expect(screen.getByRole('button', { name: 'Actualizando…' })).toBeDisabled();

    // First aborted request settles late; must NOT clear second operation's busy state or show stopped error.
    finishFirst({ pendingDays: 0, reports: [], recovered: 0, reused: 0, failures: [] });
    await Promise.resolve();
    expect(screen.getByRole('button', { name: 'Actualizando…' })).toBeDisabled();
    expect(screen.queryByText(/Actualización detenida/)).not.toBeInTheDocument();

    finishSecond({ pendingDays: 0, reports: [], recovered: 0, reused: 0, failures: [] });
    expect(await screen.findByText(/Los turnos cerrados ya están verificados/)).toBeInTheDocument();
  });
  it('labels confirmed absence without treating an incomplete query as unregistered', () => {
    const data = fixture();
    const own = data.rows.find(row => row.patientName === 'Paciente Sintético')!;
    own.evaluation = null;
    own.cudyrStatus = 'sin_registro_observado';
    const crib = data.rows.find(row => row.patientName === 'RN sintético')!;
    crib.evaluation = null;
    crib.cudyrStatus = 'sin_captura';
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    expect(
      within(screen.getByRole('row', { name: /Paciente Sintético/ })).getByText('No registrado')
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('row', { name: /RN sintético/ })).getByText('Verificación pendiente')
    ).toBeInTheDocument();
  });
  it('shows No aplica for an excluded open-window case without hiding recorded results', () => {
    const data = fixture();
    const crib = data.rows.find(row => row.patientName === 'RN sintético')!;
    crib.applicationPending = true;
    crib.evaluation = null;
    crib.cudyrStatus = 'sin_captura';
    const eligible = data.rows.find(row => row.patientName === 'Paciente Sintético')!;
    eligible.applicationPending = true;
    eligible.evaluation = null;
    eligible.cudyrStatus = 'sin_captura';
    data.rows.push({
      ...crib,
      key: 'recorded-crib',
      patientName: 'RN registrado',
      cudyrStatus: 'registrado',
      evaluation: fixture().rows[0].evaluation,
    });
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    expect(
      within(screen.getByRole('row', { name: /RN sintético/ })).getByText('No aplica')
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('row', { name: /RN sintético/ })).queryByText(
        'Pendiente de aplicación'
      )
    ).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('row', { name: /Paciente Sintético/ })).getByText(
        'Pendiente de aplicación'
      )
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('row', { name: /RN registrado/ })).getByText('Registrado')
    ).toBeInTheDocument();
  });
  it('shows cumulative eligible compliance and read-only totals without entry or bulk deletion controls', () => {
    render(<CudyrView ui={mocks.ui} />);
    expect(screen.getAllByText('100%')).toHaveLength(2);
    expect(screen.getByText('Cumplimiento del día')).toBeInTheDocument();
    expect(screen.getByText('RN sintético')).toBeInTheDocument();
    expect(screen.getByText('Cuna RN')).toBeInTheDocument();
    expect(
      screen.getByText(/1 CUDYR disponibles \/ 1 pacientes-día elegibles/)
    ).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'P. DEP' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Guardar CUDYR|Eliminar varios|Editar/ })
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });
  it('shows registration separately from pending and excluded eligibility', () => {
    const data = fixture();
    const pending = data.rows.find(row => row.patientName === 'Paciente Sintético')!;
    pending.eligibility = 'por_revisar';
    pending.applicationPending = true;
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    const row = screen.getByRole('row', { name: /Paciente Sintético/ });
    expect(within(row).getByText('Registrado')).toBeInTheDocument();
    expect(within(row).getByText('Elegibilidad pendiente')).toBeInTheDocument();
    const crib = screen.getByRole('row', { name: /RN sintético/ });
    expect(within(crib).getByText('Registrado')).toBeInTheDocument();
    expect(within(crib).getByText('Cuna RN')).toBeInTheDocument();
  });
  it('places the medico-surgical bed type beside the exact Eloísa name, without classifying CMA or cribs as media/intermedia', () => {
    const data = fixture();
    const hospital = data.rows.find(row => row.patientName === 'Paciente Sintético')!;
    const crib = data.rows.find(row => row.patientName === 'RN sintético')!;
    data.rows = [
      { ...hospital, bedName: 'R1', group: 'intermedia' },
      {
        ...hospital,
        key: 'neo',
        patientName: 'Caso media',
        bedName: 'Neo1',
        bedId: 'NEO1',
        group: 'media',
      },
      {
        ...hospital,
        key: 'cma',
        patientName: 'Caso CMA',
        bedName: 'CMA R1 Hospitalizados',
        modality: 'cma',
        eligibility: 'no_elegible',
      },
      {
        ...hospital,
        key: 'pabellon',
        patientName: 'Caso pabellón',
        bedName: 'Pabellón-R1 CMA',
        modality: 'cma',
        eligibility: 'no_elegible',
      },
      crib,
    ];
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    expect(
      within(screen.getByRole('table', { name: /Medias:/ }))
        .getAllByRole('columnheader')
        .slice(0, 3)
        .map(header => header.textContent)
    ).toEqual(['Cama · Eloísa', 'Tipo de cama', 'Paciente']);
    expect(
      within(screen.getByRole('row', { name: /Paciente Sintético/ })).getByText('Intermedia')
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('row', { name: /Caso media/ })).getByText('Media')
    ).toBeInTheDocument();
    for (const name of ['Caso CMA', 'Caso pabellón', 'RN sintético']) {
      const cells = within(screen.getByRole('row', { name: new RegExp(name) })).getAllByRole(
        'cell'
      );
      expect(cells[1]).toHaveTextContent('—');
    }
    expect(screen.getByText('CMA R1 Hospitalizados')).toBeInTheDocument();
    expect(screen.getByText('Pabellón-R1 CMA')).toBeInTheDocument();
  });
  it('keeps exclusions visible, allows patient review, and returns to census', () => {
    render(<CudyrView ui={mocks.ui} />);
    const filters = screen.getByRole('group', { name: 'Filtrar casos CUDYR' });
    expect(within(filters).getByRole('button', { name: /Todos 2/ })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(within(filters).getByRole('button', { name: /Elegibles 1/ })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: /Excluidos 1/ })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: /Por revisar 0/ })).toBeInTheDocument();
    fireEvent.click(within(filters).getByRole('button', { name: /Excluidos 1/ }));
    expect(screen.getByText('RN sintético')).toBeInTheDocument();
    expect(screen.queryByText('Paciente Sintético')).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole('button', { name: 'Agregar excepción manual de RN sintético' })
    );
    expect(screen.getByRole('dialog')).toHaveTextContent('RN sintético');
    fireEvent.click(screen.getByRole('button', { name: 'Volver al censo' }));
    expect(mocks.ui.setCurrentModule).toHaveBeenCalledWith('CENSUS');
  });
  it('keeps exception editing on a confirmed census episode when another archive row needs review', () => {
    const data = fixture();
    data.readIncomplete = false;
    data.issues = ['Un contexto documental requiere cotejo.'];
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Agregar excepción manual de Paciente Sintético' })
    );
    expect(mocks.review).toHaveBeenLastCalledWith({
      row: expect.objectContaining({ clinicalEpisodeId: 'synthetic-episode' }),
      canEdit: true,
    });
  });
  it('blocks downloads on incomplete exclusions and keeps read-only refresh without source writes', () => {
    mocks.report.mockReturnValue({
      data: { ...fixture(), issues: ['Exclusiones diarias: lectura incompleta.'] },
      busy: false,
      error: '',
      load: mocks.load,
    });
    render(<CudyrView ui={mocks.ui} readOnly />);
    expect(screen.getByRole('button', { name: 'Excel mensual' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Volver a leer datos' }));
    expect(mocks.load).toHaveBeenCalledWith('2026-10-01', '2026-10-02', false);
  });
  it('keeps today outside daily and monthly compliance while preserving past days', () => {
    const data = buildCudyrReport(
      confirmedReportInput({
        generatedAt: '2026-10-03T20:00:00-05:00',
        records: [reportRecord('2026-10-02'), reportRecord('2026-10-03')],
      })
    );
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} currentDate="2026-10-03" />);
    expect(screen.getAllByText('100%')).toHaveLength(1);
    expect(screen.getAllByText('Pendiente de aplicación').length).toBeGreaterThan(0);
    expect(
      screen.getByText(/1 CUDYR disponibles \/ 1 pacientes-día elegibles/)
    ).toBeInTheDocument();
  });
  it.each([
    ['2026-10-03', true],
    ['2026-10-02', false],
  ] as const)(
    'only blocks export when the failed census %s belongs to a closed day',
    (failedDate, enabled) => {
      const data = buildCudyrReport(
        reportInput({
          generatedAt: '2026-10-03T20:00:00-05:00',
          records: [reportRecord('2026-10-02')],
        })
      );
      data.coverage.find(day => day.date === failedDate)!.state = 'error';
      mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
      render(<CudyrView ui={mocks.ui} currentDate="2026-10-03" />);
      const download = screen.getByRole('button', { name: 'Excel mensual' });
      if (enabled) expect(download).toBeEnabled();
      else expect(download).toBeDisabled();
    }
  );
  it('shows yesterday progress before noon without including the day in closed monthly totals', () => {
    const data = fixture();
    data.generatedAt = '2026-10-03T09:00:00-05:00';
    data.rows.forEach(row => {
      row.applicationPending = true;
    });
    data.rows.push({
      ...data.rows.find(row => row.eligibility === 'elegible')!,
      key: 'missing',
      patientName: 'Sin resultado',
      cudyrStatus: 'sin_captura',
      evaluation: null,
    });
    data.rows.push({
      ...data.rows.find(row => row.eligibility === 'elegible')!,
      key: 'review',
      patientName: 'Contexto pendiente',
      eligibility: 'por_revisar',
    });
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    const daily = within(screen.getByRole('group', { name: 'Cumplimiento del día' }));
    expect(daily.getByText('50%')).toBeInTheDocument();
    expect(daily.getByText('1 / 2 elegibles')).toBeInTheDocument();
    expect(daily.getByLabelText('Verificación pendiente')).toBeInTheDocument();
    expect(screen.queryByText(/provisional/i)).not.toBeInTheDocument();
    expect(
      screen.getByText(/0 CUDYR disponibles \/ 0 pacientes-día elegibles/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Excluidos/ }));
    expect(daily.getByText('50%')).toBeInTheDocument();
  });
  it('does not invent 100 percent for a day containing only exclusions', () => {
    const data = fixture();
    data.rows = data.rows.filter(row => row.eligibility === 'no_elegible');
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    const daily = within(screen.getByRole('group', { name: 'Cumplimiento del día' }));
    expect(daily.getByText('—')).toBeInTheDocument();
    expect(daily.getByText(/0 \/ 0 elegibles/)).toBeInTheDocument();
  });
  it('hides confirmed system departures even in all/excluded filters, keeping manual exceptions visible', () => {
    const data = fixture();
    data.rows.push({
      ...data.rows[0],
      key: 'resolved',
      patientName: 'Salida confirmada',
      resolvedSystemDeparture: true,
      eligibility: 'no_elegible',
    });
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    expect(screen.queryByText('Salida confirmada')).not.toBeInTheDocument();
    expect(screen.getByText('RN sintético')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Excluidos/ }));
    expect(screen.queryByText('Salida confirmada')).not.toBeInTheDocument();
  });
  it('opens archived bed movements without loading again or changing an exclusion', () => {
    render(<CudyrView ui={mocks.ui} />);
    fireEvent.click(screen.getByRole('button', { name: 'Movimientos de Paciente Sintético' }));
    expect(screen.getByText('Primer ingreso registrado a Hospitalizados')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Entrada' })).toBeInTheDocument();
    expect(screen.getByText(/La lista puede estar incompleta/)).toBeInTheDocument();
    expect(mocks.load).not.toHaveBeenCalled();
  });
  it('keeps the cached table visible while verifying Firebase and disables unverified export', () => {
    mocks.report.mockReturnValue({ data: fixture(), busy: true, error: '', load: mocks.load });
    const { rerender } = render(<CudyrView ui={mocks.ui} />);
    expect(screen.getByText('Paciente Sintético')).toBeInTheDocument();
    expect(screen.getByText('Actualizando…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Excel mensual' })).toBeDisabled();
    mocks.report.mockReturnValue({
      data: fixture(),
      busy: false,
      error: 'Sin conexión',
      load: mocks.load,
    });
    rerender(<CudyrView ui={mocks.ui} />);
    expect(screen.getByText('Paciente Sintético')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Excel mensual' })).toBeDisabled();
  });
  it.each(['snapshot', 'incomplete', 'coverage', 'issues'])(
    'keeps %s data visible but unavailable for export',
    state => {
      const data = fixture();
      if (state === 'snapshot') data.readViewSnapshot = 'saved';
      if (state === 'incomplete') data.readIncomplete = true;
      if (state === 'issues') data.issues = ['Fuente pendiente'];
      if (state === 'coverage') data.coverage[0].state = 'error';
      mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
      render(<CudyrView ui={mocks.ui} />);
      expect(screen.getByText('Paciente Sintético')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Excel mensual' })).toBeDisabled();
    }
  );
  it('shows missing component scores as unknown instead of zero', () => {
    const data = fixture();
    const patient = data.rows.find(row => row.eligibility === 'elegible')!;
    patient.evaluation = {
      ...patient.evaluation!,
      dependencyScore: null,
      riskScore: undefined,
    };
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);
  });

  it('distinguishes A, B, C and D categories visually and pins the table header on scroll', () => {
    const data = fixture();
    const base = data.rows.find(row => row.eligibility === 'elegible')!;
    data.rows = [
      {
        ...base,
        key: 'a1',
        patientName: 'Paciente A',
        evaluation: { ...base.evaluation!, category: 'A1' },
      },
      {
        ...base,
        key: 'b2',
        patientName: 'Paciente B',
        evaluation: { ...base.evaluation!, category: 'B2' },
      },
      {
        ...base,
        key: 'c3',
        patientName: 'Paciente C',
        evaluation: { ...base.evaluation!, category: 'C3' },
      },
      {
        ...base,
        key: 'd1',
        patientName: 'Paciente D',
        evaluation: { ...base.evaluation!, category: 'D1' },
      },
    ];
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
    render(<CudyrView ui={mocks.ui} />);

    expect(screen.getByText('A1')).toHaveClass('bg-rose-50', 'text-rose-800');
    expect(screen.getByText('B2')).toHaveClass('bg-amber-50', 'text-amber-800');
    expect(screen.getByText('C3')).toHaveClass('bg-sky-50', 'text-sky-800');
    expect(screen.getByText('D1')).toHaveClass('bg-emerald-50', 'text-emerald-800');
    expect(screen.getByRole('table', { name: /Medias:/ }).querySelector('thead')).toHaveClass(
      'sticky',
      'top-0'
    );
  });

  it('shows immediate stopping feedback while waiting for an in-flight recovery save to settle', async () => {
    let resolvePending!: (value: {
      reports: [];
      recovered: number;
      reused: number;
      failures: string[];
      verification: 'documentary';
    }) => void;
    mocks.recover.mockImplementation(
      () =>
        new Promise(resolve => {
          resolvePending = resolve;
        })
    );
    render(<CudyrView ui={mocks.ui} />);
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar CUDYR' }));
    const stopBtn = await screen.findByRole('button', { name: 'Detener' });
    fireEvent.click(stopBtn);

    expect(screen.getByRole('button', { name: 'Deteniendo…' })).toBeDisabled();
    expect(
      screen.getByText(
        /Deteniendo: se espera la respuesta del guardado en curso antes de permitir otro intento\./
      )
    ).toBeInTheDocument();

    resolvePending({
      reports: [],
      recovered: 0,
      reused: 0,
      failures: [],
      verification: 'documentary',
    });
    expect(await screen.findByText(/Actualización detenida\./)).toBeInTheDocument();
  });

  it('retires the statistical explorer, exposes Egresados chip without altering compliance, and integrates Alta real inside Movements', () => {
    const data = fixture();
    data.rows.push({
      ...data.rows[0],
      key: 'departed-row',
      bedId: 'H2C1',
      bedName: 'H2C1',
      patientName: 'Paciente Egresado Sintético',
      clinicalEpisodeId: 'ep-departed',
      resolvedSystemDeparture: true,
      eligibility: 'no_elegible',
      eligibilityReason: 'Alta antes de medianoche.',
    });
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });

    const { rerender } = render(<CudyrView ui={mocks.ui} />);
    expect(
      screen.queryByRole('button', { name: 'Explorar reporte estadístico' })
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/Egresos: ver explorador/)).not.toBeInTheDocument();

    const filters = screen.getByRole('group', { name: 'Filtrar casos CUDYR' });
    expect(within(filters).getByRole('button', { name: /Todos 2/ })).toBeInTheDocument();
    expect(within(filters).getByRole('button', { name: /Egresados 1/ })).toBeInTheDocument();
    expect(screen.queryByText('Paciente Egresado Sintético')).not.toBeInTheDocument();

    fireEvent.click(within(filters).getByRole('button', { name: /Egresados 1/ }));
    expect(screen.getByText('Paciente Egresado Sintético')).toBeInTheDocument();
    expect(screen.queryByText('Paciente Sintético')).not.toBeInTheDocument();

    // Open Movements dialog -> Alta real section + edit action available for admin
    fireEvent.click(
      screen.getByRole('button', { name: 'Movimientos de Paciente Egresado Sintético' })
    );
    const movementsDialog = screen.getByRole('dialog');
    expect(movementsDialog).toHaveTextContent('Egreso y alta real');
    fireEvent.click(
      within(movementsDialog).getByRole('button', { name: 'Verificar o corregir alta real' })
    );
    expect(screen.getByTestId('cudyr-actual-discharge-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByTestId('cudyr-actual-discharge-dialog')).not.toBeInTheDocument();

    // Read-only screen must hide Alta real edit button inside Movements
    rerender(<CudyrView ui={mocks.ui} readOnly />);
    expect(
      screen.queryByRole('button', { name: 'Verificar o corregir alta real' })
    ).not.toBeInTheDocument();
  });
});

it('shows an approved reconstruction as official while retaining the original mismatch only in details', () => {
  const data = fixture();
  data.coverage.forEach(day => {
    day.censusVerification = {
      state: 'mismatch',
      missing: 1,
      extra: 1,
      reason: 'Diferencia histórica con informe Eloísa',
    };
    day.reconstructionApproval = {
      approvedAt: '2026-10-08T20:00:00Z',
      approvedBy: 'Responsable',
      reason: 'Reconstrucción aceptada',
    };
  });
  data.rows
    .filter(r => r.eligibility !== 'no_elegible')
    .forEach(row => {
      row.monthlyEvidence = {
        reportId: 'source',
        sourceDate: '2026-10-03',
        checkedAt: '2026-10-08T20:00:00Z',
        state: 'found',
      };
    });
  mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });
  render(<CudyrView ui={mocks.ui} />);
  expect(screen.getByText('Oficial · reparado')).toBeInTheDocument();
  expect(screen.queryByText('Pacientes del censo por confirmar')).not.toBeInTheDocument();
  expect(screen.getByText('Nota del cotejo original con Eloísa')).not.toBeVisible();
  expect(screen.getByText(/No elegibles del mes/)).toBeInTheDocument();
});
