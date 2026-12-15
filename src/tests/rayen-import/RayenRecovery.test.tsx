// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { DataFactory } from '@/tests/factories/DataFactory';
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
let record: DailyRecord, current: DailyRecord | null, user: string, role: string;
const patchRecord = vi.fn();
vi.mock('@/context/AuthContext', () => ({
  useAuth: () => ({ currentUser: { uid: user, displayName: 'Demo' }, role }),
}));
vi.mock('@/context/DailyRecordContext', () => ({
  useDailyRecordRecord: () => record,
  useDailyRecordRecordReader: () => () => current,
  useDailyRecordStability: () => ({ canEditField: () => true }),
  useDailyRecordPersistenceActions: () => ({ patchRecord }),
}));
const modal = () => <RayenRecoveryModal day={day} onClose={vi.fn()} />;
beforeEach(() => {
  patchRecord.mockReset();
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
  fireEvent.click(screen.getByText('Verifiqué los dispositivos actuales'));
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
  current = makeRecord();
  current.beds.R1 = patient('replaced');
  fireEvent.click(screen.getByText('Verifiqué los dispositivos actuales'));
  await screen.findByText(/No se confirmó/);
  user = 'B';
  view.rerender(modal());
  expect(screen.getByText('Verifiqué los dispositivos actuales')).toBeDisabled();
  user = 'A';
  role = 'viewer';
  view.rerender(modal());
  expect(screen.getByText('Verifiqué los dispositivos actuales')).toBeDisabled();
  expect(patchRecord).not.toHaveBeenCalled();
});
it('keeps the action available after a rejected remote write', async () => {
  patchRecord.mockRejectedValueOnce(new Error('conflict'));
  render(modal());
  fireEvent.click(screen.getByText('Verifiqué los dispositivos actuales'));
  await screen.findByText(/No se confirmó/);
  await waitFor(() =>
    expect(screen.getByText('Verifiqué los dispositivos actuales')).toBeEnabled()
  );
  expect(recoveryCases(record)).toHaveLength(1);
});
