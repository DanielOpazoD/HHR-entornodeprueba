// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { CudyrView } from '@/features/cudyr';
import { CudyrMovementsDialog } from '@/features/cudyr/components/CudyrMovementsDialog';
import { buildCudyrReport } from '@/services/cudyr/cudyrReportModel';
import { canCorrectCudyrRowDischarge } from '@/services/cudyr/cudyrReportFacts';
import { correctCudyrDischarge } from '@/features/cudyr/services/cudyrDischargeService';
import { cudyrReportCache } from '@/features/cudyr/services/cudyrReportCache';
import { sliceCudyrReportDataset } from '@/services/cudyr/cudyrMonthProjectionService';
import { defaultAuthRuntime } from '@/services/firebase-runtime/authRuntime';
import {
  confirmedReportInput,
  reportObservation,
  reportPatient,
  reportRecord,
} from '@/tests/services/cudyr/reportFixtures';
import { admitSyntheticSession, clearSyntheticSession } from '@/tests/utils/syntheticSession';
import {
  createAuthRender,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  ui: { setCurrentModule: vi.fn() },
  report: vi.fn(),
  requireVerification: vi.fn(),
}));

vi.mock('@/features/cudyr/recovery/cudyrMonthlyRecoveryPlan', () => ({
  monthlyRecoveryWindow: () => ({ last: '2026-10-16' }),
}));
vi.mock('@/features/cudyr/recovery/cudyrMonthlyRecovery', () => ({
  monthlyRecoveryWindow: () => ({ last: '2026-10-16' }),
  recoverCudyrMonthlyReports: vi.fn(),
}));
const DailyRecordWrapper = ({ children }: { children: React.ReactNode }) => (
  <DailyRecordProvider value={createCensusTestDailyRecordValue({ date: '2026-10-02' })}>
    {children}
  </DailyRecordProvider>
);
vi.unmock('@/context/AuthContext');
const render = createAuthRender(
  createTestAuthValue({
    role: 'admin',
    currentUser: createTestAuthUser({ uid: 'synthetic-admin' }),
  }),
  DailyRecordWrapper
);
vi.mock('@/features/cudyr/hooks/useCudyrReport', () => ({
  useCudyrReport: () => mocks.report(),
}));
vi.mock('@/features/cudyr/services/cudyrDischargeService', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/cudyr/services/cudyrDischargeService')>();
  return {
    ...actual,
    correctCudyrDischarge: vi.fn(),
  };
});
vi.mock('@/features/cudyr/services/cudyrReportCache', async importOriginal => {
  const actual =
    await importOriginal<typeof import('@/features/cudyr/services/cudyrReportCache')>();
  return {
    ...actual,
    cudyrReportCache: vi.fn(() => ({
      requireVerification: mocks.requireVerification,
    })),
  };
});

const buildDataset = (date = '2026-10-02') =>
  buildCudyrReport(
    confirmedReportInput({
      from: date.slice(0, 7) + '-01',
      to: date,
      records: [
        reportRecord(date, {
          R1: reportPatient({ bedId: 'R1', clinicalEpisodeId: 'ep-r1' }),
        }),
      ],
    })
  );

describe('CUDYR Movements & Alta real regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(defaultAuthRuntime, 'getCurrentUser').mockReturnValue({
      uid: 'synthetic-admin',
    } as never);
    admitSyntheticSession('user:synthetic-admin', 'gen-1');
    mocks.report.mockReturnValue({
      data: buildDataset('2026-10-02'),
      busy: false,
      error: '',
      load: mocks.load,
    });
  });

  afterEach(() => {
    cleanup();
    clearSyntheticSession();
    vi.restoreAllMocks();
  });

  it('reloads the live selected date (never stale Oct 2) when a delayed save completes after switching to Oct 3', async () => {
    let resolveSave!: (value: unknown) => void;
    vi.mocked(correctCudyrDischarge).mockImplementationOnce(
      request =>
        new Promise(resolve => {
          resolveSave = () =>
            resolve({
              success: true,
              persisted: true,
              correction: {
                schemaVersion: 1,
                clinicalEpisodeId: request.clinicalEpisodeId,
                operationId: request.operationId,
                revision: 1,
                actualDischarge: request.actualDischarge,
                reason: request.reason,
                authorityDate: request.authorityDate,
                admissionDate: '2026-09-20',
                sourceContexts: [],
                updatedAt: '2026-10-05T12:00:00Z',
                updatedBy: { uid: 'synthetic', email: 's@example.test', name: 'S', role: 'admin' },
              },
            });
        })
    );

    const oct2 = buildDataset('2026-10-02');
    const oct3 = buildDataset('2026-10-03');
    mocks.report.mockReturnValue({ data: oct2, busy: false, error: '', load: mocks.load });

    const { rerender } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    fireEvent.click(screen.getByRole('button', { name: 'Movimientos de Paciente Sintético' }));
    fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));
    fireEvent.change(screen.getByLabelText('Fecha real de alta'), {
      target: { value: '2026-10-02' },
    });
    fireEvent.change(screen.getByLabelText('Motivo y respaldo de la corrección'), {
      target: { value: 'Salida confirmada en ficha sintética' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar alta real' }));

    // Navigate to Oct 3 while Oct 2 save is still in flight.
    mocks.report.mockReturnValue({ data: oct3, busy: false, error: '', load: mocks.load });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-03" />);
    expect(screen.queryByTestId('cudyr-actual-discharge-dialog')).not.toBeInTheDocument();

    mocks.load.mockClear();
    await act(async () => {
      resolveSave(undefined);
      await Promise.resolve();
    });

    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.load).toHaveBeenCalledWith('2026-10-01', '2026-10-03', false);
  });

  it('reloads live September and invalidates cache when a delayed Oct 2 save settles after switching to September', async () => {
    let resolveSave!: (value: unknown) => void;
    vi.mocked(correctCudyrDischarge).mockImplementationOnce(
      request =>
        new Promise(resolve => {
          resolveSave = () =>
            resolve({
              success: true,
              persisted: true,
              correction: {
                schemaVersion: 1,
                clinicalEpisodeId: request.clinicalEpisodeId,
                operationId: request.operationId,
                revision: 1,
                actualDischarge: request.actualDischarge,
                reason: request.reason,
                authorityDate: request.authorityDate,
                admissionDate: '2026-09-20',
                sourceContexts: [],
                updatedAt: '2026-10-05T12:00:00Z',
                updatedBy: { uid: 'synthetic', email: 's@example.test', name: 'S', role: 'admin' },
              },
            });
        })
    );

    const oct2 = buildDataset('2026-10-02');
    const sep15 = buildDataset('2026-09-15');
    mocks.report.mockReturnValue({ data: oct2, busy: false, error: '', load: mocks.load });

    const { rerender } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    fireEvent.click(screen.getByRole('button', { name: 'Movimientos de Paciente Sintético' }));
    fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));
    fireEvent.change(screen.getByLabelText('Fecha real de alta'), {
      target: { value: '2026-10-02' },
    });
    fireEvent.change(screen.getByLabelText('Motivo y respaldo de la corrección'), {
      target: { value: 'Salida confirmada antes de cambio de mes' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar alta real' }));

    mocks.report.mockReturnValue({ data: sep15, busy: false, error: '', load: mocks.load });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-09-15" />);
    mocks.load.mockClear();

    await act(async () => {
      resolveSave(undefined);
      await Promise.resolve();
    });

    expect(cudyrReportCache).toHaveBeenCalled();
    expect(mocks.requireVerification).toHaveBeenCalledTimes(1);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.load).toHaveBeenCalledWith('2026-09-01', '2026-09-15', false);
  });

  it('does not trigger an obsolete reload when the user leaves CUDYR before a save settles', async () => {
    let resolveSave!: (value: unknown) => void;
    vi.mocked(correctCudyrDischarge).mockImplementationOnce(
      request =>
        new Promise(resolve => {
          resolveSave = () =>
            resolve({
              success: true,
              persisted: true,
              correction: {
                schemaVersion: 1,
                clinicalEpisodeId: request.clinicalEpisodeId,
                operationId: request.operationId,
                revision: 1,
                actualDischarge: request.actualDischarge,
                reason: request.reason,
                authorityDate: request.authorityDate,
                admissionDate: '2026-09-20',
                sourceContexts: [],
                updatedAt: '2026-10-05T12:00:00Z',
                updatedBy: { uid: 'synthetic', email: 's@example.test', name: 'S', role: 'admin' },
              },
            });
        })
    );

    const { unmount } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    fireEvent.click(screen.getByRole('button', { name: 'Movimientos de Paciente Sintético' }));
    fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));
    fireEvent.change(screen.getByLabelText('Fecha real de alta'), {
      target: { value: '2026-10-02' },
    });
    fireEvent.change(screen.getByLabelText('Motivo y respaldo de la corrección'), {
      target: { value: 'Salida antes de abandonar CUDYR' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar alta real' }));

    unmount();
    mocks.load.mockClear();

    await act(async () => {
      resolveSave(undefined);
      await Promise.resolve();
    });

    expect(mocks.requireVerification).toHaveBeenCalledWith({ notifyConsumers: true });
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it('preserves another patient exclusion draft on the same date when an earlier Oct 2 discharge save resolves', async () => {
    let resolveSave!: (value: unknown) => void;
    vi.mocked(correctCudyrDischarge).mockImplementationOnce(
      request =>
        new Promise(resolve => {
          resolveSave = () =>
            resolve({
              success: true,
              persisted: true,
              correction: {
                schemaVersion: 1,
                clinicalEpisodeId: request.clinicalEpisodeId,
                operationId: request.operationId,
                revision: 1,
                actualDischarge: request.actualDischarge,
                reason: request.reason,
                authorityDate: request.authorityDate,
                admissionDate: '2026-09-20',
                sourceContexts: [],
                updatedAt: '2026-10-05T12:00:00Z',
                updatedBy: {
                  uid: 'synthetic-admin',
                  email: 's@example.test',
                  name: 'S',
                  role: 'admin',
                },
              },
            });
        })
    );

    const oct2 = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-01',
        to: '2026-10-02',
        records: [
          reportRecord('2026-10-02', {
            R1: reportPatient({
              bedId: 'R1',
              clinicalEpisodeId: 'ep-r1',
              patientName: 'Paciente Uno',
            }),
            R2: reportPatient({
              bedId: 'R2',
              clinicalEpisodeId: 'ep-r2',
              patientName: 'Paciente Dos',
            }),
          }),
        ],
      })
    );
    const oct3 = buildDataset('2026-10-03');
    mocks.report.mockReturnValue({ data: oct2, busy: false, error: '', load: mocks.load });

    const { rerender } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    fireEvent.click(screen.getByRole('button', { name: 'Movimientos de Paciente Uno' }));
    fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));
    fireEvent.change(screen.getByLabelText('Fecha real de alta'), {
      target: { value: '2026-10-02' },
    });
    fireEvent.change(screen.getByLabelText('Motivo y respaldo de la corrección'), {
      target: { value: 'Salida de Paciente Uno' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar alta real' }));

    // Navigate away and return to Oct 2, then open an exclusion draft for Paciente Dos.
    mocks.report.mockReturnValue({ data: oct3, busy: false, error: '', load: mocks.load });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-03" />);
    mocks.report.mockReturnValue({ data: oct2, busy: false, error: '', load: mocks.load });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);

    fireEvent.click(
      screen.getByRole('button', { name: 'Agregar excepción manual de Paciente Dos' })
    );
    fireEvent.change(screen.getByLabelText(/Motivo de exclusión/), {
      target: { value: 'other_clinical' },
    });
    fireEvent.change(screen.getByLabelText(/Observación breve/), {
      target: { value: 'Borrador de Paciente Dos intacto' },
    });

    await act(async () => {
      resolveSave(undefined);
      await Promise.resolve();
    });

    expect(screen.getByLabelText(/Observación breve/)).toHaveValue(
      'Borrador de Paciente Dos intacto'
    );
  });

  it('preserves an open Oct 3 Exclusion draft when a transient busy reload runs', () => {
    const oct3 = buildDataset('2026-10-03');
    mocks.report.mockReturnValue({ data: oct3, busy: false, error: '', load: mocks.load });

    const { rerender } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-03" />);
    fireEvent.click(
      screen.getByRole('button', { name: 'Agregar excepción manual de Paciente Sintético' })
    );
    fireEvent.change(screen.getByLabelText(/Motivo de exclusión/), {
      target: { value: 'other_clinical' },
    });
    fireEvent.change(screen.getByLabelText(/Observación breve/), {
      target: { value: 'Nota clínica en curso de Oct 3' },
    });
    expect(screen.getByRole('button', { name: 'Guardar excepción' })).toBeEnabled();

    mocks.report.mockReturnValue({
      data: structuredClone(oct3),
      busy: true,
      error: '',
      load: mocks.load,
    });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-03" />);

    expect(screen.getByLabelText(/Observación breve/)).toHaveValue(
      'Nota clínica en curso de Oct 3'
    );
    expect(screen.getByRole('button', { name: 'Guardar excepción' })).toBeDisabled();

    mocks.report.mockReturnValue({
      data: structuredClone(oct3),
      busy: false,
      error: '',
      load: mocks.load,
    });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-03" />);

    expect(screen.getByLabelText(/Observación breve/)).toHaveValue(
      'Nota clínica en curso de Oct 3'
    );
    expect(screen.getByRole('button', { name: 'Guardar excepción' })).toBeEnabled();
  });

  it('preserves Alta real draft across a transient background refresh while temporarily disabling submission', () => {
    const data = buildDataset('2026-10-02');
    mocks.report.mockReturnValue({ data, busy: false, error: '', load: mocks.load });

    const { rerender } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    fireEvent.click(screen.getByRole('button', { name: 'Movimientos de Paciente Sintético' }));
    fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));

    fireEvent.change(screen.getByLabelText('Fecha real de alta'), {
      target: { value: '2026-10-01' },
    });
    fireEvent.change(screen.getByLabelText('Motivo y respaldo de la corrección'), {
      target: { value: 'Borrador en curso durante refresco' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Guardar alta real' })).toBeEnabled();

    // Background refresh toggles busy: true with a cloned report payload.
    mocks.report.mockReturnValue({
      data: structuredClone(data),
      busy: true,
      error: '',
      load: mocks.load,
    });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);

    expect(screen.getByTestId('cudyr-actual-discharge-dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('Fecha real de alta')).toHaveValue('2026-10-01');
    expect(screen.getByLabelText('Motivo y respaldo de la corrección')).toHaveValue(
      'Borrador en curso durante refresco'
    );
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByRole('button', { name: 'Guardar alta real' })).toBeDisabled();

    // Background refresh settles: draft remains intact and submit is enabled again.
    mocks.report.mockReturnValue({
      data: structuredClone(data),
      busy: false,
      error: '',
      load: mocks.load,
    });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    expect(screen.getByLabelText('Fecha real de alta')).toHaveValue('2026-10-01');
    expect(screen.getByLabelText('Motivo y respaldo de la corrección')).toHaveValue(
      'Borrador en curso durante refresco'
    );
    expect(screen.getByRole('button', { name: 'Guardar alta real' })).toBeEnabled();
  });

  it('hides Alta real correction for archived rows absent from authoritative census while preserving valid cross-day references', () => {
    const baseRow = buildDataset('2026-10-02').rows[0];

    // Archived-only same-day row absent from daily census: invalid target.
    const archivedAbsent = {
      ...baseRow,
      date: '2026-10-02',
      authorityDate: '2026-10-02',
      episodeInDailyCensus: false,
      resolvedSystemDeparture: true,
    };
    expect(canCorrectCudyrRowDischarge(archivedAbsent)).toBe(false);

    // Valid same-day census row.
    expect(canCorrectCudyrRowDischarge({ ...baseRow, episodeInDailyCensus: true })).toBe(true);

    // Valid cross-day reference backed by authorityDate row in allRows.
    const crossDay = {
      ...baseRow,
      date: '2026-10-02',
      authorityDate: '2026-10-03',
      episodeInDailyCensus: false,
    };
    const nextDayAuthoritative = {
      ...baseRow,
      key: '2026-10-03:episode:ep-r1',
      date: '2026-10-03',
      authorityDate: '2026-10-03',
      episodeInDailyCensus: true,
    };
    expect(
      canCorrectCudyrRowDischarge(crossDay, {
        allRows: [crossDay, nextDayAuthoritative],
        coverage: [{ date: '2026-10-03', state: 'disponible' }],
      })
    ).toBe(true);

    // Cross-day reference without precomputed eligibility fails closed when authorityDate is sliced out.
    expect(
      canCorrectCudyrRowDischarge(
        { ...crossDay, dischargeCorrectionEligible: undefined },
        {
          allRows: [crossDay],
          coverage: [{ date: '2026-10-02', state: 'disponible' }],
        }
      )
    ).toBe(false);

    // Real month-to-date slicing preserves valid cross-day authority and rejects invalid ones.
    const nextDayObs = reportObservation({
      censusDate: '2026-10-02',
      captureCensusDate: '2026-10-03',
    });
    const validFull = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-01',
        to: '2026-10-03',
        records: [
          reportRecord('2026-10-03', { R1: reportPatient({ admissionDate: '2026-09-20' }) }),
        ],
        observations: [nextDayObs],
      })
    );
    const validSliced = sliceCudyrReportDataset(validFull, '2026-10-01', '2026-10-02');
    expect(
      canCorrectCudyrRowDischarge(validSliced.rows[0], {
        allRows: validSliced.rows,
        coverage: validSliced.coverage,
      })
    ).toBe(true);

    const missingAuthorityFull = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-01',
        to: '2026-10-03',
        records: [],
        observations: [nextDayObs],
      })
    );
    const missingAuthoritySliced = sliceCudyrReportDataset(
      missingAuthorityFull,
      '2026-10-01',
      '2026-10-02'
    );
    expect(
      canCorrectCudyrRowDischarge(missingAuthoritySliced.rows[0], {
        allRows: missingAuthoritySliced.rows,
        coverage: missingAuthoritySliced.coverage,
      })
    ).toBe(false);

    const blankAdmissionFull = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-01',
        to: '2026-10-03',
        records: [reportRecord('2026-10-03', { R1: reportPatient({ admissionDate: '' }) })],
        observations: [nextDayObs],
      })
    );
    const blankAdmissionSliced = sliceCudyrReportDataset(
      blankAdmissionFull,
      '2026-10-01',
      '2026-10-02'
    );
    expect(
      canCorrectCudyrRowDischarge(blankAdmissionSliced.rows[0], {
        allRows: blankAdmissionSliced.rows,
        coverage: blankAdmissionSliced.coverage,
      })
    ).toBe(false);

    const conflictingAdmissionFull = buildCudyrReport(
      confirmedReportInput({
        from: '2026-10-01',
        to: '2026-10-03',
        records: [
          reportRecord('2026-10-03', {
            R1: reportPatient({ admissionDate: '2026-09-20' }),
            R2: reportPatient({ bedId: 'R2', admissionDate: '2026-09-21' }),
          }),
        ],
        observations: [nextDayObs],
      })
    );
    const conflictingAdmissionSliced = sliceCudyrReportDataset(
      conflictingAdmissionFull,
      '2026-10-01',
      '2026-10-02'
    );
    expect(
      canCorrectCudyrRowDischarge(conflictingAdmissionSliced.rows[0], {
        allRows: conflictingAdmissionSliced.rows,
        coverage: conflictingAdmissionSliced.coverage,
      })
    ).toBe(false);

    // Invalid cross-day reference when authorityDate was loaded and lacks the episode.
    expect(
      canCorrectCudyrRowDischarge(crossDay, {
        allRows: [crossDay],
        coverage: [{ date: '2026-10-03', state: 'disponible' }],
      })
    ).toBe(false);

    // Documentary-only context sources must never offer correction.
    expect(
      canCorrectCudyrRowDischarge({ ...baseRow, contextSource: 'eloisa_monthly_report' })
    ).toBe(false);
    expect(
      canCorrectCudyrRowDischarge({ ...baseRow, contextSource: 'verified_documentary_context' })
    ).toBe(false);

    // Derived legacy_ep_* hashes must never offer correction (can collide across patients).
    expect(
      canCorrectCudyrRowDischarge({
        ...baseRow,
        clinicalEpisodeId: 'legacy_ep_shared',
        episodeInDailyCensus: true,
      })
    ).toBe(false);

    // Missing or conflicting admission chronology must never offer correction.
    expect(canCorrectCudyrRowDischarge({ ...baseRow, admissionDate: '' })).toBe(false);
    expect(canCorrectCudyrRowDischarge({ ...baseRow, admissionEvidenceConflict: true })).toBe(
      false
    );

    // Documentary-only cross-day candidate with undefined census membership must be rejected.
    expect(
      canCorrectCudyrRowDischarge(crossDay, {
        allRows: [
          crossDay,
          {
            ...nextDayAuthoritative,
            episodeInDailyCensus: undefined,
            contextSource: 'eloisa_monthly_report',
          },
        ],
        coverage: [{ date: '2026-10-03', state: 'disponible' }],
      })
    ).toBe(false);
    expect(
      canCorrectCudyrRowDischarge(crossDay, {
        allRows: [crossDay, { ...nextDayAuthoritative, admissionDate: '' }],
        coverage: [{ date: '2026-10-03', state: 'disponible' }],
      })
    ).toBe(false);
    expect(
      canCorrectCudyrRowDischarge(crossDay, {
        allRows: [crossDay, { ...nextDayAuthoritative, admissionEvidenceConflict: true }],
        coverage: [{ date: '2026-10-03', state: 'disponible' }],
      })
    ).toBe(false);

    // UI hides edit action for archivedAbsent row while keeping read-only Egreso y alta real section.
    const { rerender } = render(
      <CudyrMovementsDialog
        row={archivedAbsent}
        canOpenDischarge
        canSubmitDischarge
        onClose={() => {}}
      />
    );
    expect(screen.getByRole('dialog')).toHaveTextContent('Egreso y alta real');
    expect(
      screen.queryByRole('button', { name: 'Verificar o corregir alta real' })
    ).not.toBeInTheDocument();

    // UI shows edit action for valid cross-day reference.
    rerender(
      <CudyrMovementsDialog
        row={crossDay}
        allRows={[crossDay, nextDayAuthoritative]}
        coverage={[{ date: '2026-10-03', state: 'disponible', lastSyncedAt: '', runId: '' }]}
        canOpenDischarge
        canSubmitDischarge
        onClose={() => {}}
      />
    );
    expect(
      screen.getByRole('button', { name: 'Verificar o corregir alta real' })
    ).toBeInTheDocument();
  });

  it('restores keyboard focus to the original table trigger after Escape from Alta real -> Movimientos and after saving', async () => {
    vi.mocked(correctCudyrDischarge)
      .mockReset()
      .mockImplementationOnce(async request => ({
        success: true,
        persisted: true,
        correction: {
          schemaVersion: 1,
          clinicalEpisodeId: request.clinicalEpisodeId,
          operationId: request.operationId,
          revision: 1,
          actualDischarge: request.actualDischarge,
          reason: request.reason,
          authorityDate: request.authorityDate,
          admissionDate: '2026-09-20',
          sourceContexts: [],
          updatedAt: '2026-10-05T12:00:00Z',
          updatedBy: { uid: 'synthetic', email: 's@example.test', name: 'S', role: 'admin' },
        },
      }));

    render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    const trigger = screen.getByRole('button', { name: 'Movimientos de Paciente Sintético' });
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));
    const altaDialog = screen.getByTestId('cudyr-actual-discharge-dialog');
    fireEvent.keyDown(altaDialog, { key: 'Escape' });

    const movementsDialog = screen.getByRole('dialog');
    expect(within(movementsDialog).getByText('Movimientos de camas')).toBeInTheDocument();
    fireEvent.keyDown(movementsDialog, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    // Re-open, save Alta real, and confirm focus also returns to the trigger.
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));
    fireEvent.change(screen.getByLabelText('Fecha real de alta'), {
      target: { value: '2026-10-02' },
    });
    fireEvent.change(screen.getByLabelText('Motivo y respaldo de la corrección'), {
      target: { value: 'Verificación completada' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar alta real' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('moves keyboard focus to a stable table fallback when saving from Elegibles removes the row', async () => {
    vi.mocked(correctCudyrDischarge)
      .mockReset()
      .mockImplementationOnce(async request => ({
        success: true,
        persisted: true,
        correction: {
          schemaVersion: 1,
          clinicalEpisodeId: request.clinicalEpisodeId,
          operationId: request.operationId,
          revision: 1,
          actualDischarge: request.actualDischarge,
          reason: request.reason,
          authorityDate: request.authorityDate,
          admissionDate: '2026-09-20',
          sourceContexts: [],
          updatedAt: '2026-10-05T12:00:00Z',
          updatedBy: { uid: 'synthetic', email: 's@example.test', name: 'S', role: 'admin' },
        },
      }));

    const initial = buildDataset('2026-10-02');
    mocks.report.mockReturnValue({ data: initial, busy: false, error: '', load: mocks.load });

    const { rerender } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    const filters = screen.getByRole('group', { name: 'Filtrar casos CUDYR' });
    fireEvent.click(within(filters).getByRole('button', { name: /Elegibles 1/ }));

    const trigger = screen.getByRole('button', { name: 'Movimientos de Paciente Sintético' });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: 'Verificar o corregir alta real' }));
    fireEvent.change(screen.getByLabelText('Fecha real de alta'), {
      target: { value: '2026-10-02' },
    });
    fireEvent.change(screen.getByLabelText('Motivo y respaldo de la corrección'), {
      target: { value: 'Salida antes del corte desde Elegibles' },
    });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar alta real' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Simulate reload moving the patient from Elegibles to Excluidos so the trigger disappears.
    const updated = structuredClone(initial);
    updated.rows[0].eligibility = 'no_elegible';
    mocks.report.mockReturnValue({ data: updated, busy: false, error: '', load: mocks.load });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);

    await waitFor(() => {
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).toBe(screen.getByLabelText('Tabla de control diario CUDYR'));
    });
  });

  it('clears obsolete selection, restores fallback focus on automatic row removal, and never reopens unprompted', async () => {
    const initial = buildDataset('2026-10-02');
    mocks.report.mockReturnValue({ data: initial, busy: false, error: '', load: mocks.load });

    const { rerender } = render(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    fireEvent.click(screen.getByRole('button', { name: 'Movimientos de Paciente Sintético' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Movimientos de camas');

    // Background refresh removes the row completely from allRows.
    const empty = { ...structuredClone(initial), rows: [] };
    mocks.report.mockReturnValue({ data: empty, busy: false, error: '', load: mocks.load });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByLabelText('Tabla de control diario CUDYR'));
    });

    // Restoring the row on a subsequent refresh must NOT reopen Movimientos unprompted.
    mocks.report.mockReturnValue({
      data: structuredClone(initial),
      busy: false,
      error: '',
      load: mocks.load,
    });
    rerender(<CudyrView ui={mocks.ui} currentDate="2026-10-02" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
