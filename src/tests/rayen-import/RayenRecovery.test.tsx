// @vitest-environment jsdom
import React from 'react';
import * as recoveryModule from '@/features/rayen-import/domain/rayenRecoveryCases';
import { setAcknowledgedDailyRecordQueryData } from '@/hooks/controllers/dailyRecordConfirmedCacheController';
import * as movementModule from '@/features/rayen-import/workflow/movementReview';
import * as historyModule from '@/features/rayen-import/domain/reviewHistory';
import { DailyRecordProvider } from '@/context/DailyRecordContext';
import { createRepositoryContainer, RepositoryProvider } from '@/context/RepositoryContext';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { resolveClinicalStageResult } from '@/features/rayen-import/domain/clinicalStageResolution';
import { buildRayenSyncCoverage } from '@/features/rayen-import/workflow/rayenSyncHistory';
import { rebuildClinicalEnrichmentOperations } from '@/features/rayen-import/workflow/rebuildClinicalEnrichmentOperations';
import { mergePatientDevices } from '@/services/repositories/conflictResolutionDeviceMergeUtils';
import { DataFactory } from '@/tests/factories/DataFactory';
import { createMockDailyRecordRepositoryPort } from '@/tests/factories/dailyRecordPortMocks';
import {
  recoveryCases,
  occupancyKey,
  syncIncidenceCounts,
} from '@/features/rayen-import/domain/rayenRecoveryCases';
import { RayenRecoveryModal } from '@/features/rayen-import/components/RayenRecoveryModal';
import { RayenSyncHistoryModal } from '@/features/rayen-import/components/RayenSyncHistoryModal';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenSyncCoverageIssue, RayenSyncEvent } from '@/types/domain/rayenSync';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import {
  createAuthRender,
  createTestAuthUser,
  createTestAuthValue,
} from '@/tests/support/authTestContext';
import { createCensusTestDailyRecordValue } from '@/tests/support/censusTestHarness';
import type { UserRole } from '@/types/authRoleTypes';

const day = getClinicalCalendarDateISO();
const patient = (episode: string) =>
  DataFactory.createMockPatient('R1', {
    clinicalEpisodeId: episode,
    patientName: 'Demo',
    devices: ['VVP'],
  });
const issue = (
  source: RayenSyncCoverageIssue['source'] = 'devices',
  episode = 'one'
): RayenSyncCoverageIssue => ({
  source,
  reason: 'source_timeout',
  bedId: 'R1',
  diagnostic: { clinicalEpisodeId: episode, censusDate: day },
});
const makeRecord = (issues = [issue()]) => {
  const at = day + 'T12:00:00Z';
  const coverage = {
    total: 1,
    completed: 0,
    errors: 1,
    sourceErrors: issues.length,
    issues,
    completedAt: at,
  };
  const event: RayenSyncEvent = {
    id: 'run',
    startedAt: at,
    sourceDate: day,
    status: 'partial',
    by: 'Demo',
    coverage,
  };
  return DataFactory.createMockDailyRecord(day, {
    beds: { R1: patient('one') },
    rayenSync: { at, by: 'Demo', status: 'partial', runId: 'run', coverage },
    rayenSyncHistory: [event],
  });
};
let record: DailyRecord, current: DailyRecord | null, user: string, role: UserRole;
const patchRecord = vi.fn();
const save = vi.fn();
const localState = vi.fn();
const readRemote = vi.fn(async () => current);
vi.mock('@tanstack/react-query', async importOriginal => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({}),
}));
vi.mock('@/hooks/controllers/dailyRecordConfirmedCacheController', () => ({
  setAcknowledgedDailyRecordQueryData: vi.fn(),
}));
vi.mock('@/hooks/controllers/dailyRecordFreshnessGateController', () => ({
  markDailyRecordRemoteConfirmed: vi.fn(),
}));
vi.mock('@/hooks/useBedAudit', () => ({ useBedAudit: () => ({ auditPatientMovement: vi.fn() }) }));
vi.unmock('@/context/AuthContext');
const ProvidersWrapper = ({ children }: { children: React.ReactNode }) => (
  <RepositoryProvider
    value={createRepositoryContainer({
      dailyRecord: createMockDailyRecordRepositoryPort({
        getAuthoritativeForDate: readRemote,
        getLocalForDateWithMeta: localState,
        save,
      }),
    })}
  >
    <DailyRecordProvider
      value={createCensusTestDailyRecordValue({
        record: current,
        stabilityRules: { canPerformActions: true, canEditField: () => true },
        overrides: { patchRecord },
      })}
    >
      {children}
    </DailyRecordProvider>
  </RepositoryProvider>
);
const render = createAuthRender(
  () =>
    createTestAuthValue({
      currentUser: createTestAuthUser({ uid: user, displayName: 'Demo' }),
      role,
    }),
  ProvidersWrapper
);
const click = (text: string) => fireEvent.click(screen.getByText(text));
const verify = () => {
  click('Revisar dispositivos');
  click('Sí');
  click('No, ninguno más');
};
const modal = (onReviewExit?: recoveryModule.ReviewExit) => (
  <RayenRecoveryModal
    record={record}
    cases={recoveryCases(record)}
    onClose={vi.fn()}
    onReviewExit={onReviewExit}
  />
);
beforeEach(() => {
  patchRecord.mockReset();
  readRemote.mockClear();
  localState.mockReset().mockResolvedValue({ writeState: 'none' });
  save
    .mockReset()
    .mockImplementation(async (day: DailyRecord) => ({ state: 'confirmed', confirmedRecord: day }));
  user = 'A';
  role = 'nurse_hospital';
  current = record = makeRecord();
});
it('does not turn other clinical sources, technical and permission failures into work for the shift', () => {
  const r = makeRecord([
    issue('vitals'),
    issue('fluid_balance'),
    issue('patch'),
    issue('cudyr'),
    issue('scales'),
    issue('staffing'),
    issue('bed_history'),
    { ...issue(), cause: 'permission_denied' },
    { ...issue(), diagnostic: undefined },
  ]);
  expect(recoveryCases(r)).toEqual([]);
  render(<RayenSyncHistoryModal isOpen history={r.rayenSyncHistory!} onClose={vi.fn()} />);
  expect(
    screen.queryByText(
      /Reporte técnico|Código técnico|CUDYR|Signos vitales|Copiar resumen|por completar/i
    )
  ).toBeNull();
  expect(screen.getByText('Lectura parcial')).toBeVisible();
});
it('counts each cause once per attempt for administrators', () => {
  const r = makeRecord([issue(), issue()]);
  expect(syncIncidenceCounts(r.rayenSyncHistory!)).toEqual([
    { cause: 'devices / source_timeout', count: 1, last: day + 'T12:00:00Z' },
  ]);
  expect(recoveryCases(r)).toHaveLength(1);
});
it('only offers a movement for the local occupant captured during the synchronization', () => {
  const r = makeRecord([issue('vitals')]);
  const key = occupancyKey(r.beds.R1!);
  r.rayenSyncHistory![0]!.structuralReview = {
    historicalCorrectionsPending: false,
    historicalCorrectionsRequireFreshCapture: false,
    isolatedConflicts: 3,
    issues: [
      {
        reason: 'principal-bed-collision',
        bedId: 'R1',
        occupancyKey: key,
        diagnostic: { clinicalEpisodeId: 'two' },
      },
      { reason: 'unverified-report-row', bedId: 'R1', occupancyKey: key },
      { reason: 'structural-write-rejected', bedId: 'R1', occupancyKey: key },
    ],
  };
  expect(recoveryCases(r).map(c => c.kind)).toEqual(['bed', 'discharge']);
  r.beds.R1 = patient('two');
  expect(recoveryCases(r)).toEqual([]);
});
it('never falls back to a reused bed, a duplicate episode or another date', () => {
  record.beds.R1 = patient('other');
  expect(recoveryCases(record)).toEqual([]);
  record.beds.R1 = patient('one');
  record.beds.R2 = patient('one');
  expect(recoveryCases(record)).toEqual([]);
  record.beds.R2 = patient('two');
  record.date = '2001-01-01';
  expect(recoveryCases(record)).toEqual([]);
});
it('confirms the exact crib and day, without changing clinical data or completing the import', async () => {
  const r = makeRecord([issue('devices', 'baby')]);
  r.beds.R1!.clinicalCrib = patient('baby');
  current = record = r;
  render(modal());
  verify();
  click('Confirmar dispositivos vigentes');
  await screen.findByText(/Revisión guardada/);
  expect(patchRecord).toHaveBeenCalledWith(
    {
      'beds.R1.clinicalCrib.deviceReview': expect.objectContaining({
        actorId: 'A',
        episode: 'baby',
        day,
      }),
    },
    { consistency: 'remote_confirmed', requireAtomicCas: true, baseRecord: r }
  );
  r.beds.R1!.clinicalCrib.deviceReview =
    patchRecord.mock.calls[0]![0]['beds.R1.clinicalCrib.deviceReview'];
  expect(recoveryCases(r)).toEqual([]);
  expect(r.rayenSync?.status).toBe('partial');
  r.rayenSync!.runId = 'next';
  expect(recoveryCases(r)).toEqual([]);
  r.beds.R1!.clinicalCrib.devices = ['CVC'];
  expect(recoveryCases(r)).toHaveLength(1);
});
it('blocks a stale episode, a changed session and a read-only role', async () => {
  const view = render(modal());
  verify();
  current = makeRecord();
  current.beds.R1 = patient('replaced');
  view.rerender(modal());
  click('Confirmar dispositivos vigentes');
  await screen.findByText(/No se confirmó/);
  user = 'B';
  view.rerender(modal());
  expect(screen.getByText('Confirmar dispositivos vigentes')).toBeDisabled();
  user = 'A';
  role = 'viewer';
  view.rerender(modal());
  expect(screen.getByText('Confirmar dispositivos vigentes')).toBeDisabled();
  expect(patchRecord).not.toHaveBeenCalled();
});
it('keeps the action available after a rejected remote write', async () => {
  patchRecord.mockRejectedValueOnce(new Error('conflict'));
  render(modal());
  verify();
  click('Confirmar dispositivos vigentes');
  await screen.findByText(/No se confirmó/);
  await waitFor(() => expect(screen.getByText('Confirmar dispositivos vigentes')).toBeEnabled());
  expect(recoveryCases(record)).toHaveLength(1);
});
it('defers uncertain answers without a write and requires explicit confirmation even when empty', async () => {
  const view = render(modal());
  click('Revisar dispositivos');
  click('No lo sé');
  expect(screen.queryByText('Confirmar dispositivos vigentes')).toBeNull();
  click('Resolver después');
  expect(patchRecord).not.toHaveBeenCalled();
  record.beds.R1!.devices = [];
  view.rerender(modal());
  click('Revisar dispositivos');
  click('No, ninguno más');
  expect(patchRecord).not.toHaveBeenCalled();
  click('Confirmar sin dispositivos');
  await screen.findByText(/Revisión guardada/);
  expect(patchRecord.mock.calls[0]![0]['beds.R1.deviceReview'].active).toEqual([]);
});
it('retires and replaces a Foley in one atomic confirmation, leaving the old history intact', async () => {
  const p = record.beds.R1!;
  p.devices = ['CUP'];
  p.deviceDetails = { CUP: { installationDate: day } };
  render(modal());
  click('Revisar dispositivos');
  click('No');
  expect(screen.getByText('Ayer')).toBeDisabled();
  click('Otra fecha');
  fireEvent.change(screen.getByLabelText('Fecha de retiro'), { target: { value: '2001-01-01' } });
  expect(screen.queryByText('Sí, agregar dispositivo')).toBeNull();
  click('Hoy');
  click('Sí, agregar dispositivo');
  fireEvent.change(screen.getByLabelText('Dispositivo'), { target: { value: 'CUP' } });
  fireEvent.change(screen.getByLabelText('Fecha de instalación'), { target: { value: day } });
  click('Agregar');
  expect(patchRecord).not.toHaveBeenCalled();
  click('Confirmar dispositivos vigentes');
  await screen.findByText(/Revisión guardada/);
  expect(patchRecord).toHaveBeenCalledTimes(1);
  const patch = patchRecord.mock.calls[0]![0];
  expect(patch['beds.R1.deviceInstanceHistory']).toMatchObject([
    { type: 'CUP', status: 'Removed', removedBy: 'A', removalDate: day, removalSource: 'manual' },
    { type: 'CUP', status: 'Active', recordedBy: 'A', installationDate: day, source: 'manual' },
  ]);
  expect(patch['beds.R1.devices']).toEqual(['CUP']);
  expect(patch['beds.R1.deviceReview'].active).toEqual([{ type: 'CUP', installationDate: day }]);
  Object.assign(p, ...Object.entries(patch).map(([k, v]) => ({ [k.split('.').pop()!]: v })));
  expect(recoveryCases(record)).toHaveLength(0);
});
it('does not invent dates for unknown retirement or installation', async () => {
  render(modal());
  click('Revisar dispositivos');
  click('No');
  click('Fecha desconocida');
  click('No, ninguno más');
  click('Confirmar sin dispositivos');
  await screen.findByText(/Revisión guardada/);
  const patch = patchRecord.mock.calls[0]![0];
  const removed = patch['beds.R1.deviceInstanceHistory'][0];
  expect(removed).toMatchObject({
    status: 'Removed',
    installationDate: '',
    removalSource: 'manual',
  });
  expect(removed).not.toHaveProperty('removalDate');
  expect(removed).not.toHaveProperty('removalTime');
  expect(mergePatientDevices(['VVP'], [], {}, [removed], false)).toEqual([]);
  expect(patch['beds.R1.devices']).toEqual([]);
});
it('reopens only on a different device conflict and blocks stale enrichment even after a receipt-only write', async () => {
  const base = structuredClone(record);
  const conflict = (evidence: string) =>
    buildRayenSyncCoverage(
      1,
      [
        {
          bedId: 'R1',
          clinicalEpisodeId: 'one',
          source: 'devices',
          reason: 'structural_conflict',
          message: '',
          deviceConflict: { summary: 'CVC', evidence },
        },
      ],
      day + 'T15:00:00Z',
      record
    );
  record.rayenSync!.coverage = conflict('first');
  render(modal());
  expect(screen.getByText('Eloísa · CVC')).toBeVisible();
  verify();
  click('Confirmar dispositivos vigentes');
  await screen.findByText(/Revisión guardada/);
  record.beds.R1!.deviceReview = patchRecord.mock.calls[0]![0]['beds.R1.deviceReview'];
  record.rayenSync!.runId = 'next';
  expect(recoveryCases(record)).toHaveLength(0);
  record.rayenSync!.coverage = conflict('different');
  expect(recoveryCases(record)).toHaveLength(1);
  expect(() =>
    rebuildClinicalEnrichmentOperations({
      baseRecord: base,
      currentRecord: record,
      operations: [
        {
          target: { censusDate: day, bedId: 'R1', clinicalEpisodeId: 'one' },
          patch: { 'beds.R1.devices': [] },
        },
      ],
    })
  ).toThrow(/campo clínico/);
});
it('keeps Resolver available on a device-only retry with one patient, without hiding permission failures', () => {
  const error = {
    bedId: 'R1',
    clinicalEpisodeId: 'one',
    source: 'devices' as const,
    reason: 'source_timeout' as const,
    message: '',
  };
  const summary = { total: 1, patched: 0, errors: [error] };
  expect(resolveClinicalStageResult(record, record, undefined, summary, false).status).toBe(
    'partial'
  );
  expect(
    resolveClinicalStageResult(
      record,
      record,
      undefined,
      { ...summary, errors: [{ ...error, cause: 'permission_denied' }] },
      false
    ).status
  ).toBe('failed');
});

const movementRecord = (reportedBedId?: string) => {
  current = record = makeRecord([]);
  record.beds.R1!.admissionDate = day;
  record.beds.R2 = createEmptyPatient('R2');
  record.rayenSyncHistory![0]!.structuralReview = {
    historicalCorrectionsPending: false,
    historicalCorrectionsRequireFreshCapture: false,
    isolatedConflicts: 0,
    movementChecks: [{ bedId: 'R1', occupancyKey: occupancyKey(record.beds.R1!), reportedBedId }],
  };
};
it('opens the next pending question only after saving and never confirms it implicitly', async () => {
  movementRecord();
  record.rayenSync!.coverage!.issues = [issue()];
  let release!: () => void;
  patchRecord.mockImplementationOnce(
    () =>
      new Promise<void>(resolve => {
        release = resolve;
      })
  );
  const view = render(modal());
  verify();
  click('Confirmar dispositivos vigentes');
  await waitFor(() => expect(patchRecord).toHaveBeenCalledTimes(1));
  expect(screen.getByText('Guardando…')).toBeVisible();
  expect(screen.queryByText('¿Sigue hospitalizado?')).toBeNull();
  record.beds.R1!.deviceReview = patchRecord.mock.calls[0]![0]['beds.R1.deviceReview'];
  view.rerender(modal());
  release();
  await screen.findByText(/Revisión guardada/);
  expect(await screen.findByText('¿Sigue hospitalizado?')).toBeVisible();
  click('Resolver después');
  expect(screen.getByText('Revisar egreso')).toBeVisible();
  expect(patchRecord).toHaveBeenCalledTimes(1);
});

it('records hospitalization only on confirmation and reopens a new report for that episode', async () => {
  movementRecord();
  render(modal());
  click('Revisar egreso');
  click('Sigue en R1');
  click('Resolver después');
  expect(patchRecord).not.toHaveBeenCalled();
  click('Revisar egreso');
  click('Sigue en R1');
  click('Confirmar que sigue en R1');
  await waitFor(() => expect(patchRecord).toHaveBeenCalledTimes(1));
  const receipt = patchRecord.mock.calls[0]![0]['beds.R1.dischargeReview'];
  expect(receipt).toMatchObject({ actorId: 'A', episode: 'one', answer: 'hospitalized', day });
  record.beds.R1!.dischargeReview = receipt;
  const event = record.rayenSyncHistory![0]!;
  record.rayenSync!.runId = event.id = 'other';
  event.status = 'complete';
  event.startedAt = day + 'T23:59:59Z';
  expect(recoveryCases(record)).toEqual([]);
  event.structuralReview!.issues = [
    {
      reason: 'unverified-report-row',
      bedId: 'R1',
      occupancyKey: occupancyKey(record.beds.R1!),
      diagnostic: { sourceTimestamp: day + 'T15:12:00Z' },
    },
  ];
  expect(recoveryCases(record).map(c => c.kind)).toEqual(['discharge']);
});
const selectFreeBed = () => {
  const view = render(modal());
  click('Revisar ubicación');
  click('Está en otra cama');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'R2' } });
  return view;
};
it('computes bed choices once while selecting, then rechecks before saving', async () => {
  movementRecord('R2');
  const options = vi.spyOn(movementModule, 'movementOptions');
  try {
    const view = selectFreeBed();
    expect(options).toHaveBeenCalledTimes(1);
    current = { ...record, beds: { ...record.beds, R2: patient('other') } };
    view.rerender(modal());
    click('Confirmar cambio de R1 a R2');
    await screen.findByText(/No se confirmó el cambio de cama/);
    expect(save).not.toHaveBeenCalled();
    expect(patchRecord).not.toHaveBeenCalled();
  } finally {
    options.mockRestore();
  }
});

it('moves only to an empty regular bed in one confirmed structural save, including the answer', async () => {
  movementRecord('R2');
  record.beds.R3 = { ...createEmptyPatient('R3'), isBlocked: true };
  record.beds.R4 = patient('other');
  render(modal());
  click('Revisar ubicación');
  click('Está en otra cama');
  expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual([
    'Selecciona una cama libre',
    'R2',
  ]);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'R2' } });
  click('Confirmar cambio de R1 a R2');
  await screen.findByText(/Revisión guardada/);
  expect(patchRecord).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledTimes(1);
  expect(readRemote).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({
      beds: expect.objectContaining({
        R1: expect.objectContaining({ patientName: '' }),
        R2: expect.objectContaining({
          bedId: 'R2',
          clinicalEpisodeId: 'one',
          devices: ['VVP'],
          bedReview: expect.objectContaining({
            fromBedId: 'R1',
            confirmedBedId: 'R2',
            actorId: 'A',
          }),
        }),
      }),
    }),
    record.lastUpdated,
    expect.objectContaining({
      baseRecord: record,
      requireConfirmedRecord: true,
      rayenStructuralWriteGuard: true,
    })
  );
});
it.each(['active', 'conflict', 'failed', 'queued'])(
  'leaves a %s local change intact before moving',
  async writeState => {
    movementRecord('R2');
    localState.mockResolvedValue(
      writeState === 'queued'
        ? { writeState: 'none', hasPendingWritesForDate: true }
        : { writeState }
    );
    selectFreeBed();
    click('Confirmar cambio de R1 a R2');
    await screen.findByText(/No se confirmó el cambio de cama/);
    expect(readRemote).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(patchRecord).not.toHaveBeenCalled();
  }
);
it('requires a fresh selection if the other patient changes during an exchange', () => {
  movementRecord('R2');
  record.beds.R1!.rut = '12345678-5';
  record.beds.R2 = { ...patient('two'), bedId: 'R2', rut: '10000131-4' };
  const view = render(modal());
  click('Revisar ubicación');
  click('Intercambiar camas');
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'R2' } });
  expect(screen.getByText('Confirmar intercambio')).toBeVisible();
  current = record = {
    ...record,
    beds: { ...record.beds, R2: { ...record.beds.R2!, clinicalEpisodeId: 'three' } },
  };
  view.rerender(modal());
  expect(screen.queryByText('Confirmar intercambio')).toBeNull();
  expect(screen.getByText(/La ocupación cambió/)).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  expect(patchRecord).not.toHaveBeenCalled();
});
it.each([
  ['Alta', 'discharge'],
  ['Traslado a otro centro', 'transfer'],
  ['Egreso CMA', 'cma'],
])('defers %s to the guarded census form without an early receipt', async (label, action) => {
  movementRecord();
  const onReviewExit = vi.fn();
  const view = render(modal(onReviewExit));
  click('Revisar egreso');
  click('Ya egresó');
  click(label);
  await waitFor(() =>
    expect(onReviewExit).toHaveBeenCalledWith(action, 'R1', record.beds.R1, expect.any(Function))
  );
  const guard = onReviewExit.mock.calls[0]![3];
  expect(guard()).toBe(true);
  current = { ...record, beds: { R1: patient('new') } };
  view.rerender(modal(onReviewExit));
  expect(guard()).toBe(false);
  expect(patchRecord).not.toHaveBeenCalled();
});
it('never offers a joint discharge or a move for mother and crib', () => {
  movementRecord();
  record.beds.R1!.clinicalCrib = patient('baby');
  record.rayenSyncHistory![0]!.structuralReview!.movementChecks![0]!.occupancyKey = occupancyKey(
    record.beds.R1!
  );
  render(modal());
  click('Revisar egreso');
  expect(screen.queryByText('Ya egresó')).toBeNull();
  expect(screen.getByText(/por separado/)).toBeVisible();
});
it('keeps a confirmed location across runs and asks again only for a different reported bed', async () => {
  movementRecord('R2');
  render(modal());
  click('Revisar ubicación');
  click('Sigue en R1');
  click('Confirmar que sigue en R1');
  await waitFor(() => expect(patchRecord).toHaveBeenCalledTimes(1));
  record.beds.R1!.bedReview = patchRecord.mock.calls[0]![0]['beds.R1.bedReview'];
  const event = record.rayenSyncHistory![0]!;
  record.rayenSync!.runId = event.id = 'repeated';
  event.status = 'complete';
  event.startedAt = day + 'T23:59:59Z';
  expect(recoveryCases(record)).toEqual([]);
  event.structuralReview!.movementChecks![0]!.reportedBedId = 'R3';
  expect(recoveryCases(record).map(c => c.incoming)).toEqual(['Cama R3']);
});

it('offers a seven-day report only to administrators on request', async () => {
  const history = record.rayenSyncHistory!;
  const view = render(
    <RayenSyncHistoryModal isOpen history={history} targetDate={day} onClose={vi.fn()} />
  );
  expect(screen.queryByText(/últimos 7 días/)).toBeNull();
  role = 'admin';
  view.rerender(
    <RayenSyncHistoryModal isOpen isAdmin history={history} targetDate={day} onClose={vi.fn()} />
  );
  click('Ver incidencias de los últimos 7 días');
  expect(await screen.findByText(/1 de 7 días con historial/)).toBeTruthy();
  role = 'nurse_hospital';
  view.rerender(
    <RayenSyncHistoryModal isOpen history={history} targetDate={day} onClose={vi.fn()} />
  );
  expect(screen.queryByText(/días con historial/)).toBeNull();
});

it('requires an explicit match and re-entry before correcting an episode document', async () => {
  movementRecord();
  record.beds.R1!.rut = '12345678-5';
  record.rayenSyncHistory![0]!.structuralReview!.issues = [
    {
      bedId: 'R1',
      reason: 'unconfirmed-principal-bed',
      diagnostic: {
        clinicalEpisodeId: 'one',
        source: 'identity',
        document: '100001314',
        patientName: 'Demo',
      },
    },
  ];
  render(modal());
  click('Verificar identidad');
  const submit = screen.getByText('Confirmar RUT en HHR') as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '100001314' } });
  expect(submit.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(submit);
  await waitFor(() => expect(patchRecord).toHaveBeenCalledTimes(1));
  expect(patchRecord.mock.calls[0]![0]).toMatchObject({
    'beds.R1.rut': '10.000.131-4',
    'beds.R1.documentManualOverride': true,
    'beds.R1.identityReview': { actorId: 'A', episode: 'one' },
  });
});

it('omite el historial oculto al responder y lo reconstruye si desaparece el pendiente', () => {
  const history = vi.spyOn(historyModule, 'reviewHistory');
  const cases = vi.spyOn(recoveryModule, 'recoveryCases');
  try {
    const view = render(modal());
    verify();
    expect(cases).toHaveBeenCalledTimes(1);
    view.rerender(modal());
    expect(history).toHaveBeenCalledTimes(1);
    current = record = makeRecord([]);
    view.rerender(modal());
    expect(history).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('Revisar dispositivos')).toBeNull();
  } finally {
    cases.mockRestore();
    history.mockRestore();
  }
});

it.each(['cache', 'stale', 'queued'])('never resubmits a movement after %s', async failure => {
  movementRecord('R2');
  if (failure === 'cache')
    vi.mocked(setAcknowledgedDailyRecordQueryData).mockRejectedValueOnce(new Error('local'));
  if (failure === 'stale')
    save.mockImplementationOnce(async confirmedRecord => ({
      state: 'confirmed',
      confirmedRecord,
      localCopy: 'stale',
    }));
  if (failure === 'queued') save.mockResolvedValueOnce({ state: 'local', savedHere: true });
  selectFreeBed();
  click('Confirmar cambio de R1 a R2');
  await screen.findByText(
    failure === 'queued' ? /pendiente de confirmación/ : /Cambio de cama confirmado/
  );
  expect(screen.queryByText(/Confirmar cambio de R1/)).toBeNull();
  const action = screen.getByRole('button', { name: 'Revisar ubicación' });
  expect(action).toBeDisabled();
  fireEvent.click(action);
  expect(save).toHaveBeenCalledOnce();
  expect(patchRecord).not.toHaveBeenCalled();
});
