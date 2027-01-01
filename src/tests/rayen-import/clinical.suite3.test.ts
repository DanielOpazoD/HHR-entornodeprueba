import '~/eloisa-extension/clinico/clinical-day-runtime.js';
import '~/eloisa-extension/clinico/clinical-history-coverage.js';
import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { EgresoReportRow } from '@/features/rayen-import/contracts/egresoReport';
import type {
  RayenCensusSnapshot,
  RayenEncounter,
} from '@/features/rayen-import/contracts/rayenSnapshot';
import { resolveAllMaternalHospitalize } from './clinicalCribDischargePromotion.fixtures';
import { applyCensusImportDiff } from '@/features/rayen-import/domain/applyCensusImportDiff';
import { applyEgresoReport } from '@/features/rayen-import/domain/applyEgresoReport';
import { resolveClinicalEnrichmentBatchPolicyForRun } from '@/features/rayen-import/domain/clinicalEnrichmentBatchMode';
import { clinicalCensusDayInRapaNui } from '@/features/rayen-import/domain/historicalCensusSync';
import { countRayenSyncIssueCauses } from '@/features/rayen-import/workflow/rayenSyncHistory';
import { mergeClinicalDeviceRead } from '@/features/rayen-import/domain/mergeClinicalDeviceRead';
import { reconcileCensus } from '@/features/rayen-import/domain/reconcileCensus';
import { rayenToPatientData } from '@/features/rayen-import/mapping/rayenToPatientData';
import { buildInitializedDayRecord } from '@/services/repositories/dailyRecordInitializationSupport';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DeviceInstance } from '@/types/domain/devices';
import { Specialty } from '@/types/domain/patientClassification';
import { CHILEAN_HOLIDAYS } from '@/utils/chileanHolidays';
import { applyPatches } from '@/utils/patchUtils';
import { describe, expect, it, vi } from 'vitest';

describe('clinicalCribSnapshotOmission', () => {
  const REFERENCE = new Date('2026-07-08T12:00:00-06:00');

  const mother: RayenEncounter = {
    encounterId: 'MOTHER',
    run: '100001314',
    firstGivenName: 'Ana',
    firstFamilyName: 'Perez',
    birthDate: '1980-01-01',
    service: 'Área Médico Quirúrgica Indiferenciada',
    room: 'H5',
    bed: 'C1',
    admissionDatetime: '2026-07-08T10:00:00-06:00',
    diagnosis: 'Control',
  };

  const child: RayenEncounter = {
    ...mother,
    encounterId: 'NEWBORN',
    run: '',
    firstGivenName: 'RN de Ana',
    birthDate: '2026-07-08',
    room: 'Cunas',
    bed: 'CH5C1',
    clinicalCribParentBedId: 'H5C1',
  };

  const seed = (encounter: RayenEncounter) => rayenToPatientData(encounter, REFERENCE).patient;
  const clinicalCribSeed = (encounter: RayenEncounter) => ({
    ...seed(encounter),
    specialty: Specialty.PEDIATRIA,
    identityStatus: 'provisional' as const,
  });

  const record: DailyRecord = {
    date: '2026-07-08',
    beds: { H5C1: { ...seed(mother), clinicalCrib: clinicalCribSeed(child) } },
    discharges: [],
    transfers: [],
    cma: [],
    lastUpdated: '',
    activeExtraBeds: [],
  };

  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-07-08T20:00:00-06:00',
    facilityId: 1342,
    encounters: [mother],
  };

  const motherDischarge: EgresoReportRow = {
    encounterId: mother.encounterId,
    run: mother.run,
    patientName: 'Ana Perez',
    bedLabel: 'H5C1',
    servicio: mother.service ?? '',
    edad: '40',
    destino: 'Domicilio',
    motivo: 'Alta hospitalaria',
    fechaEgreso: '08-07-2026 12:00',
  };

  describe('clinical crib snapshot omission', () => {
    it('retains a promoted newborn when verified bed enrichment is temporarily unavailable', () => {
      const promoted = { ...clinicalCribSeed(child), bedId: 'H5C1', bedMode: 'Cuna' as const };
      const current: DailyRecord = { ...record, beds: { H5C1: promoted } };
      const unenrichedChild = { ...child, clinicalCribParentBedId: undefined };
      const diff = reconcileCensus(
        current,
        { ...snapshot, encounters: [unenrichedChild] },
        {
          reference: REFERENCE,
        }
      );

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.admissions).toHaveLength(0);
      expect(diff.summary.unchanged).toBe(1);
    });

    it('retains a known crib when verified bed enrichment is temporarily unavailable', () => {
      const unenrichedChild = { ...child, clinicalCribParentBedId: undefined };
      const diff = reconcileCensus(
        record,
        { ...snapshot, encounters: [mother, unenrichedChild] },
        {
          reference: REFERENCE,
        }
      );

      expect(diff.conflicts).toHaveLength(0);
      expect(diff.admissions).toHaveLength(0);
      expect(diff.updates).toHaveLength(0);
      expect(diff.summary.unchanged).toBe(2);
    });

    it('carries an unenriched known crib with its principal patient move', () => {
      const priorMother = { ...mother, room: 'H4' };
      const current: DailyRecord = {
        ...record,
        beds: { H4C1: { ...seed(priorMother), clinicalCrib: clinicalCribSeed(child) } },
      };
      const unenrichedChild = { ...child, clinicalCribParentBedId: undefined };
      const diff = reconcileCensus(
        current,
        {
          ...snapshot,
          encounters: [mother, unenrichedChild],
        },
        { reference: REFERENCE }
      );
      const applied = applyCensusImportDiff(current, diff, {
        idFactory: () => 'unenriched-parent-move',
        now: REFERENCE,
        syncRunId: 'unenriched-parent-move',
      });

      expect(diff.conflicts).toHaveLength(0);
      expect(applied.record.beds.H5C1.clinicalCrib).toMatchObject({ clinicalEpisodeId: 'NEWBORN' });
    });

    it('retains and promotes the nested newborn when one snapshot omits it', () => {
      const diff = reconcileCensus(record, snapshot, { reference: REFERENCE });
      const enriched = applyEgresoReport(diff, [motherDischarge], record);
      expect(enriched.conflicts).toHaveLength(0);
      expect(enriched.maternalDischargeReviews).toEqual([
        expect.objectContaining({ motherBedId: 'H5C1', newbornEpisodeId: 'NEWBORN' }),
      ]);
      const resolved = resolveAllMaternalHospitalize(record, enriched, REFERENCE);
      const applied = applyCensusImportDiff(record, resolved, {
        idFactory: () => 'movement-id',
        now: REFERENCE,
        syncRunId: 'crib-snapshot-omission',
      });

      expect(applied.record.beds.H5C1).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
        bedMode: 'Cama',
      });
    });

    it('promotes an omitted newborn without RUN and preserves its local clinical notes', () => {
      const childWithoutRun = { ...child, run: '' };
      const current: DailyRecord = {
        ...record,
        beds: {
          H5C1: {
            ...seed(mother),
            clinicalCrib: {
              ...clinicalCribSeed(childWithoutRun),
              handoffNote: 'Vigilancia neonatal',
            },
          },
        },
      };
      const diff = reconcileCensus(current, snapshot, { reference: REFERENCE });
      const enriched = applyEgresoReport(diff, [motherDischarge], current);
      const resolved = resolveAllMaternalHospitalize(current, enriched, REFERENCE);
      const applied = applyCensusImportDiff(current, resolved, {
        idFactory: () => 'movement-without-run',
        now: REFERENCE,
        syncRunId: 'crib-without-run',
      });

      expect(enriched.conflicts).toHaveLength(0);
      expect(resolved.summary.unchanged).toBe(0);
      expect(applied.record.beds.H5C1).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
        bedMode: 'Cama',
        handoffNote: 'Vigilancia neonatal',
      });
    });

    it('matches a visible newborn without RUN by episode and preserves local notes', () => {
      const childWithoutRun = { ...child, run: '' };
      const current: DailyRecord = {
        ...record,
        beds: {
          H5C1: {
            ...seed(mother),
            clinicalCrib: { ...clinicalCribSeed(childWithoutRun), handoffNote: 'Control térmico' },
          },
        },
      };
      const currentSnapshot = { ...snapshot, encounters: [mother, childWithoutRun] };
      const diff = reconcileCensus(current, currentSnapshot, { reference: REFERENCE });
      const enriched = applyEgresoReport(diff, [motherDischarge], current);
      const resolved = resolveAllMaternalHospitalize(current, enriched, REFERENCE);
      const applied = applyCensusImportDiff(current, resolved, {
        idFactory: () => 'movement-by-episode',
        now: REFERENCE,
        syncRunId: 'crib-without-run-by-episode',
      });

      expect(enriched.conflicts).toHaveLength(0);
      expect(resolved.summary.unchanged).toBe(0);
      expect(applied.record.beds.H5C1).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
        bedMode: 'Cama',
        handoffNote: 'Control térmico',
      });
    });

    it('promotes the omitted nested newborn at the moved mother destination', () => {
      const priorMother = { ...mother, room: 'H4' };
      const current: DailyRecord = {
        ...record,
        beds: { H4C1: { ...seed(priorMother), clinicalCrib: clinicalCribSeed(child) } },
      };
      const diff = reconcileCensus(current, snapshot, { reference: REFERENCE });
      const enriched = applyEgresoReport(diff, [motherDischarge], current);
      const resolved = resolveAllMaternalHospitalize(current, enriched, REFERENCE);
      const applied = applyCensusImportDiff(current, resolved, {
        idFactory: () => 'movement-id',
        now: REFERENCE,
        syncRunId: 'crib-snapshot-omission-after-move',
      });

      expect(enriched.conflicts).toHaveLength(0);
      expect(enriched.moves).toHaveLength(0);
      expect(enriched.maternalDischargeReviews).toEqual([
        expect.objectContaining({
          motherBedId: 'H4C1',
          suggestedTargetBedId: 'H5C1',
          newbornEpisodeId: 'NEWBORN',
        }),
      ]);
      expect(applied.record.beds.H4C1).toEqual(createEmptyPatient('H4C1'));
      expect(applied.record.beds.H5C1).toMatchObject({
        clinicalEpisodeId: 'NEWBORN',
        bedMode: 'Cama',
      });
    });
  });
});

describe('clinicalDayRuntimeExtension', () => {
  const runtime = (
    globalThis as typeof globalThis & {
      HhrClinicalDayRuntime: {
        calendarDayAt: (date: Date) => string;
        clinicalDayAt: (date: Date) => string | null;
        historyLookbackDays: (censusDate: string, now?: Date) => number;
        holidays: string[];
      };
    }
  ).HhrClinicalDayRuntime;
  const historyCoverage = (
    globalThis as typeof globalThis & {
      HhrClinicalHistoryCoverage: {
        resolveWindow: (
          lookbackDays: number,
          startedAt: Date,
          completedAt: Date
        ) => { startIsoDay: string; endIsoDay: string } | null;
      };
    }
  ).HhrClinicalHistoryCoverage;

  describe('trusted extension clinical-day calendar', () => {
    it('stays in parity with the HHR holiday calendar', () => {
      expect(runtime.holidays).toEqual(CHILEAN_HOLIDAYS);
    });

    it('uses the same business and non-business handoff as HHR', () => {
      const instants = [
        new Date('2026-07-25T14:30:00.000Z'), // Saturday 08:30: before 09:00 handoff.
        new Date('2026-07-25T15:01:00.000Z'),
        new Date('2026-07-16T14:30:00.000Z'), // Holiday 08:30: before 09:00 handoff.
        new Date('2026-07-16T15:01:00.000Z'),
      ];
      for (const instant of instants) {
        expect(runtime.clinicalDayAt(instant)).toBe(clinicalCensusDayInRapaNui(instant));
      }
    });

    it('retains the calendar morning while the prior clinical day is still active', () => {
      const saturdayMorning = new Date('2026-07-25T14:30:00.000Z');
      expect(runtime.calendarDayAt(saturdayMorning)).toBe('2026-07-25');
      expect(runtime.clinicalDayAt(saturdayMorning)).toBe('2026-07-24');
    });

    it('fails closed after the governed holiday horizon', () => {
      expect(runtime.clinicalDayAt(new Date('2029-01-01T14:30:00.000Z'))).toBeNull();
    });

    it('reaches the selected historical day while keeping current-day reads short', () => {
      const now = new Date('2026-07-28T18:00:00.000Z');

      expect(runtime.historyLookbackDays('2026-07-28', now)).toBe(2);
      expect(runtime.historyLookbackDays('2026-07-27', now)).toBe(3);
      expect(runtime.historyLookbackDays('2026-07-21', now)).toBe(9);
      expect(runtime.historyLookbackDays('2026-07-14', now)).toBe(16);
      expect(runtime.historyLookbackDays('fecha-invalida', now)).toBe(14);
      expect(runtime.historyLookbackDays('2026-07-29', now)).toBe(14);
    });

    it('certifies only the conservative interior of a read completed on one local day', () => {
      const sameDayStart = new Date('2026-07-28T18:00:00.000Z');
      const sameDayEnd = new Date('2026-07-29T04:00:00.000Z');
      expect(historyCoverage.resolveWindow(14, sameDayStart, sameDayEnd)).toEqual({
        startIsoDay: '2026-07-16',
        endIsoDay: '2026-07-27',
      });
      expect(
        historyCoverage.resolveWindow(14, sameDayStart, new Date('2026-07-29T12:00:00.000Z'))
      ).toBeNull();
      expect(historyCoverage.resolveWindow(2, sameDayStart, sameDayEnd)).toBeNull();
    });
  });
});

describe('clinicalDeviceReadFailures', () => {
  const DAY = '2026-10-18';
  const now = () => new Date('2026-10-18T18:00:00Z');
  const row = { name: 'CVC', installationDatetime: '2026-10-16T12:30:33.14-03:00' };
  const patient = () =>
    mergeClinicalDeviceRead(
      {
        ...createEmptyPatient('R1'),
        patientName: 'PACIENTE SINTETICO FALLOS',
        rut: '99999993-3',
        clinicalEpisodeId: 'synthetic-failure-episode',
        admissionDate: '2026-10-15',
      },
      { source: 'json', entries: [row], textItems: [] },
      DAY,
      { now, createId: () => 'synthetic-cvc' }
    );
  const census = () => ({ ...buildInitializedDayRecord(DAY, null), beds: { R1: patient() } });
  const dependencies = (): ClinicalFillDeps => ({
    fetchDeviceReport: vi.fn().mockResolvedValue({ source: 'json', entries: [], base64: '' }),
    extractDeviceItems: vi.fn().mockResolvedValue([]),
    fetchHistoryScales: vi.fn().mockResolvedValue({ events: [], nursingActivity: [] }),
    fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
    fetchCudyrCategories: vi
      .fn()
      .mockResolvedValue({ items: [], source: 'gestion_camas', historyAvailable: true }),
    applyPatch: vi.fn().mockResolvedValue(undefined),
    now,
    createId: () => 'synthetic-cvc',
  });

  describe('device source failures through the clinical runner', () => {
    it.each([
      { label: 'failed read', report: { error: 'synthetic network failure', base64: '' } },
      {
        label: 'session error with a misleading empty list',
        report: {
          error: 'Sesión requerida',
          errorCode: 'session_required',
          source: 'json',
          entries: [],
          base64: '',
        },
      },
      { label: 'JSON without an array', report: { source: 'json', base64: '' } },
      {
        label: 'JSON with a malformed row',
        report: { source: 'json', entries: [null], base64: '' },
      },
    ])('keeps devices on $label', async ({ report }) => {
      const record = census();
      const deps = dependencies();
      deps.fetchDeviceReport = vi.fn().mockResolvedValue(report);
      const result = await runClinicalFill(record, DAY, deps);
      expect(result.errors.some(error => error.source === 'devices')).toBe(true);
      const apply = vi.mocked(deps.applyPatch);
      expect(
        apply.mock.calls.every(([patch]) => !Object.keys(patch).some(key => /device/i.test(key)))
      ).toBe(true);
      expect(record.beds.R1.devices).toEqual(['CVC']);
    });

    it('does not retry an expired session or persist a text guess instead of the source code', async () => {
      const deps = dependencies();
      const failure = { error: 'Revisa la conexión.', errorCode: 'session_required' };
      deps.fetchPatientClinicalBundle = vi.fn().mockResolvedValue({
        devices: { base64: '', ...failure },
        history: { events: [], ...failure },
        forms: { forms: [], ...failure },
      });
      const result = await runClinicalFill(census(), DAY, deps);
      expect(
        [deps.fetchDeviceReport, deps.fetchHistoryScales, deps.fetchScalesForms].map(
          read => vi.mocked(read).mock.calls.length
        )
      ).toEqual([0, 0, 0]);
      expect(result.errors.map(issue => issue.source)).toEqual(
        expect.arrayContaining(['devices', 'staffing', 'scales', 'vitals'])
      );
      expect(countRayenSyncIssueCauses(result.errors)).toEqual({
        'devices:session_required': 1,
        'scales:session_required': 2,
        'vitals:session_required': 2,
        'staffing:session_required': 1,
      });
    });
    it('recovers a temporary read once, retaining a typed timeout on failure', async () => {
      const deps = dependencies();
      deps.fetchHistoryScales = vi.fn().mockResolvedValue({
        events: [],
        error: 'Servicio sin respuesta',
        errorCode: 'source_timeout',
      });
      const result = await runClinicalFill(census(), DAY, deps);
      expect(deps.fetchHistoryScales).toHaveBeenCalledTimes(2);
      expect(result.performance?.counters).toMatchObject({ retries: 1, timeouts: 1 });
      expect(result.errors).toContainEqual(
        expect.objectContaining({
          source: 'staffing',
          reason: 'source_timeout',
          cause: 'source_timeout',
        })
      );
    });
    it('never promotes code-only failures to verified empty history or forms', async () => {
      const deps = dependencies();
      deps.fetchPatientClinicalBundle = vi.fn().mockResolvedValue({
        devices: { base64: '', entries: [], source: 'json' },
        history: { events: [], errorCode: 'permission_denied' },
        forms: { forms: [], errorCode: 'invalid_request' },
      });
      const result = await runClinicalFill(census(), DAY, deps);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ source: 'staffing', cause: 'permission_denied' }),
          expect.objectContaining({ source: 'vitals', cause: 'invalid_request' }),
        ])
      );
    });
    it('persists a successful retirement and emits no second clinical patch on resynchronization', async () => {
      const record = census();
      const deps = dependencies();
      const first = await runClinicalFill(record, DAY, deps);
      expect(first.errors).toEqual([]);
      expect(vi.mocked(deps.applyPatch).mock.calls).toHaveLength(1);
      const patch = vi.mocked(deps.applyPatch).mock.calls[0][0];
      const persisted = applyPatches(record, patch);
      expect(persisted.beds.R1.devices).toEqual([]);
      expect(persisted.beds.R1.deviceInstanceHistory?.[0]).toMatchObject({
        status: 'Removed',
        removalDate: DAY,
        removalSource: 'eloisa-absence',
      } satisfies Partial<DeviceInstance>);
      vi.mocked(deps.applyPatch).mockClear();
      const second = await runClinicalFill(persisted, DAY, deps);
      expect(second.errors).toEqual([]);
      expect(deps.applyPatch).not.toHaveBeenCalled();
    });
  });
});

describe('clinicalEnrichmentBatchMode', () => {
  describe('clinicalEnrichmentBatchMode', () => {
    const record = (
      clinicalBatchMode?: 'off' | 'shadow' | 'enforced'
    ): Pick<DailyRecord, 'date' | 'rayenSync' | 'rayenSyncHistory'> => ({
      date: '2026-08-04',
      rayenSync: {
        runId: 'latest-run',
        at: '2026-08-04T10:00:00.000Z',
        by: 'Operador HHR',
      },
      rayenSyncHistory: [
        {
          id: 'latest-run',
          sourceDate: '2026-08-04',
          startedAt: '2026-08-04T10:00:00.000Z',
          by: 'Operador HHR',
          status: 'applied',
          policy: { mode: 'preview', revision: 8, clinicalBatchMode },
        },
        {
          id: 'older-run',
          sourceDate: '2026-08-04',
          startedAt: '2026-08-04T09:00:00.000Z',
          by: 'Operador HHR',
          status: 'complete',
          policy: { mode: 'preview', revision: 7, clinicalBatchMode: 'shadow' },
        },
      ],
    });

    it('uses the server policy frozen for the requested run', () => {
      expect(resolveClinicalEnrichmentBatchPolicyForRun(record('enforced'), 'older-run')).toBe(
        'unavailable'
      );
      expect(resolveClinicalEnrichmentBatchPolicyForRun(record('enforced'), 'latest-run')).toEqual({
        runId: 'latest-run',
        revision: 8,
        sourceDate: '2026-08-04',
      });
    });

    it.each(['complete', 'partial', 'failed'] as const)(
      'does not authorize new clinical work from a %s run',
      status => {
        const terminal = record('shadow');
        terminal.rayenSyncHistory![0].status = status;

        expect(resolveClinicalEnrichmentBatchPolicyForRun(terminal, 'latest-run')).toBe(
          'unavailable'
        );
      }
    );

    it('rejects legacy events and missing run evidence', () => {
      expect(resolveClinicalEnrichmentBatchPolicyForRun(record(undefined), 'latest-run')).toBe(
        'unavailable'
      );
      expect(resolveClinicalEnrichmentBatchPolicyForRun(record('enforced'), 'unknown-run')).toBe(
        'unavailable'
      );
      expect(resolveClinicalEnrichmentBatchPolicyForRun({ date: '2026-08-04' })).toBe(
        'unavailable'
      );
    });

    it.each(['off', 'shadow', undefined] as const)(
      'leaves retired or missing policy %s unavailable',
      mode => {
        expect(resolveClinicalEnrichmentBatchPolicyForRun(record(mode))).toBe('unavailable');
      }
    );

    it('rejects uninitialized enforced policy', () => {
      const invalid = record('enforced');
      invalid.rayenSyncHistory![0].policy!.revision = 0;
      expect(resolveClinicalEnrichmentBatchPolicyForRun(invalid)).toBe('unavailable');
    });

    it('rejects malformed structural policy evidence at runtime', () => {
      const malformed = record('shadow');
      Object.assign(malformed.rayenSyncHistory![0].policy!, { mode: 'unsafe-auto' });

      expect(resolveClinicalEnrichmentBatchPolicyForRun(malformed)).toBe('unavailable');
    });
  });
});
