import {
  historicalRecord,
  motherAndNewbornDiff,
  repository,
  resetPreviousDayAdmissionFixtures,
} from './previousDayAdmissionCorrections.fixtures';
import { EMPTY_PATIENT } from '@/constants/patient';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { CensusImportDiff } from '@/features/rayen-import/contracts/censusImportDiff';
import {
  classifyCensusSyncTargetDay,
  isSupportedCensusSyncDay,
  resolveCensusSyncTarget,
} from '@/features/rayen-import/domain/historicalCensusSync';
import { resolveHistoricalCudyrBatchOperation } from '@/features/rayen-import/domain/historicalCudyrPatch';
import {
  computePreviousDayEdits,
  fileCrossDayCorrections,
} from '@/features/rayen-import/domain/previousDayCorrections';
import { hasSkippedPreviousDayCorrections } from '@/features/rayen-import/hooks/confirmRayenImport';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { ImportedCudyr } from '@/types/domain/evaluationScores';
import { RAYEN_OWNED_CLINICAL_FIELDS } from '@/types/domain/rayenClinicalFields';
import { applyPatches } from '@/utils/patchUtils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('historicalAdmissionPatch', () => {
  beforeEach(resetPreviousDayAdmissionFixtures);
  afterEach(() => vi.useRealTimers());

  it('reoffers diagnosis after a queued admission reaches the server, without overwriting existing values', async () => {
    const diff = structuredClone(motherAndNewbornDiff);
    diff.admissions[0].patient.pathology = 'Diagnosis from source';
    diff.admissions[0].patient.clinicalCrib!.pathology = 'Newborn diagnosis';
    let remote = structuredClone(historicalRecord);
    const port = { ...repository, getAuthoritativeForDate: vi.fn(async () => remote) };
    vi.mocked(repository.updatePartial).mockImplementation(async (date, patch) => {
      remote = applyPatches(remote, patch);
      return {
        date,
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
      };
    });
    // The durable structural task has completed, but its diagnosis was never written.
    remote.beds.H4C1 = structuredClone(diff.admissions[0].patient);
    remote.beds.H4C1.pathology = '';
    remote.beds.H4C1.clinicalCrib!.pathology = '';
    const plan = await computePreviousDayEdits(port, diff, '2026-07-26', false);
    expect(plan.edits).toHaveLength(1);
    // Another writer adds the mother's diagnosis before the confirmed correction.
    remote.beds.H4C1.pathology = 'Existing historical diagnosis';
    await fileCrossDayCorrections(
      port,
      historicalRecord,
      { ...diff, previousDayEdits: plan.edits },
      '2026-07-26',
      false,
      () => 'id',
      { syncRunId: 'retry-diagnosis' }
    );
    expect(remote.beds.H4C1.pathology).toBe('Existing historical diagnosis');
    expect(remote.beds.H4C1.clinicalCrib!.pathology).toBe('Newborn diagnosis');
    expect((await computePreviousDayEdits(port, diff, '2026-07-26', false)).edits).toEqual([]);
  });

  it('copies diagnosis through a separate clinical patch after confirming the historical episode', async () => {
    const diff = structuredClone(motherAndNewbornDiff);
    Object.assign(diff.admissions[0].patient, {
      pathology: 'Diagnóstico de ingreso',
      cie10Code: 'R10',
    });
    let remote = structuredClone(historicalRecord);
    const port = { ...repository, getAuthoritativeForDate: vi.fn(async () => remote) };
    const patches: Record<string, unknown>[] = [];
    vi.mocked(repository.updatePartial).mockImplementation(async (date, patch, options) => {
      expect(options?.baseRecord).toBe(remote);
      patches.push(patch);
      remote = applyPatches(remote, patch);
      return {
        date,
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
      };
    });
    const plan = await computePreviousDayEdits(port, diff, '2026-07-26', false);
    await expect(
      fileCrossDayCorrections(
        port,
        historicalRecord,
        { ...diff, previousDayEdits: plan.edits },
        '2026-07-26',
        false,
        () => 'id',
        { syncRunId: 'diagnosis' }
      )
    ).resolves.toMatchObject({ confirmed: 1, durablyQueued: 0 });
    expect(patches).toHaveLength(2);
    expect(patches[0]).not.toHaveProperty('beds.H4C1.pathology');
    expect(patches[1]).toEqual({
      'beds.H4C1.pathology': 'Diagnóstico de ingreso',
      'beds.H4C1.cie10Code': 'R10',
    });
    expect(remote.beds.H4C1.pathology).toBe('Diagnóstico de ingreso');
    expect((await computePreviousDayEdits(port, diff, '2026-07-26', false)).edits).toEqual([]);
  });

  it('persists a server-missing admission even when the local merged read already contains it', async () => {
    let remote = structuredClone(historicalRecord);
    const local = {
      ...remote,
      beds: { ...remote.beds, H4C1: motherAndNewbornDiff.admissions[0].patient },
    };
    const port = {
      ...repository,
      getAuthoritativeForDate: vi.fn(async () => remote),
      getForDate: vi.fn(async () => local),
      getForDateWithMeta: vi.fn(),
    };
    port.getForDateWithMeta.mockResolvedValue({ record: local });
    vi.mocked(repository.updatePartial).mockImplementation(async (date, patch, options) => {
      expect(options?.baseRecord).toBe(remote);
      remote = applyPatches(remote, patch);
      return {
        date,
        savedHere: true,
        state: 'confirmed',
        localCopy: 'current',
      };
    });
    const plan = await computePreviousDayEdits(port, motherAndNewbornDiff, '2026-07-26', false);
    expect(plan.edits).toHaveLength(1);
    await expect(
      fileCrossDayCorrections(
        port,
        historicalRecord,
        { ...motherAndNewbornDiff, previousDayEdits: plan.edits },
        '2026-07-26',
        false,
        () => 'id',
        { syncRunId: 'divergent-local' }
      )
    ).resolves.toEqual({ confirmed: 1, durablyQueued: 0, omitted: [] });
    expect(repository.updatePartial).toHaveBeenCalledTimes(1);
    expect(port.getForDateWithMeta).not.toHaveBeenCalled();
    expect(
      (await computePreviousDayEdits(port, motherAndNewbornDiff, '2026-07-26', false)).edits
    ).toEqual([]);
  });

  it('does not propose an admission already on the server even with an empty local copy', async () => {
    const port = {
      ...repository,
      getAuthoritativeForDate: vi.fn(async () => ({
        ...historicalRecord,
        beds: { H4C1: motherAndNewbornDiff.admissions[0].patient },
      })),
      getForDate: vi.fn(async () => historicalRecord),
    };
    expect(
      (await computePreviousDayEdits(port, motherAndNewbornDiff, '2026-07-26', false)).edits
    ).toEqual([]);
  });

  it('does not fall back to local state when the authoritative confirmation read fails', async () => {
    const plan = await computePreviousDayEdits(
      repository,
      motherAndNewbornDiff,
      '2026-07-26',
      false
    );
    const port = {
      ...repository,
      getAuthoritativeForDate: vi.fn().mockRejectedValue(new Error('server unavailable')),
      getForDate: vi.fn(async () => historicalRecord),
    };
    await expect(
      fileCrossDayCorrections(
        port,
        historicalRecord,
        { ...motherAndNewbornDiff, previousDayEdits: plan.edits },
        '2026-07-26',
        false,
        () => 'id',
        { syncRunId: 'unavailable' }
      )
    ).rejects.toThrow('server unavailable');
    expect(port.getForDate).not.toHaveBeenCalled();
    expect(repository.updatePartial).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'confirms a night admission once without clinical writes (existing mother: %s)',
    async existingMother => {
      const clinical = {
        vitalSigns: {
          heartRate: 80,
          recordedDate: '2026-07-25',
          recordedAt: '2026-07-25T22:00:00',
          systolic: null,
          diastolic: null,
          spo2: null,
          temperature: null,
          respiratoryRate: null,
          painEva: null,
          hgt: null,
          insulinUnits: null,
          insulinQuadrant: null,
          observations: null,
          author: 'Profesional prueba',
          authorRole: 'Enfermería',
        },
        clinicalSyncCheckpoint: { version: 1, fingerprintVersion: 1, sources: {} },
      };
      const record = {
        ...historicalRecord,
        beds: {
          R1: { ...EMPTY_PATIENT, bedId: 'R1', patientName: 'Otro paciente', ...clinical },
        },
      };
      const diff = structuredClone(motherAndNewbornDiff);
      Object.assign(diff.admissions[0].patient, clinical);
      Object.assign(diff.admissions[0].patient.clinicalCrib!, clinical);
      let persisted: typeof historicalRecord = {
        ...record,
        beds: {
          ...record.beds,
          ...(existingMother
            ? { H4C1: { ...diff.admissions[0].patient, clinicalCrib: undefined } }
            : {}),
        },
      };
      vi.mocked(repository.getForDate).mockImplementation(async () => persisted);
      vi.mocked(repository.updatePartial).mockImplementation(async (_day, patch) => {
        const json = JSON.stringify(patch);
        for (const field of RAYEN_OWNED_CLINICAL_FIELDS) {
          expect(json).not.toContain(`"${field}"`);
        }
        expect(Object.keys(patch).every(path => path.startsWith('beds.H4C1.'))).toBe(true);
        persisted = applyPatches(persisted, patch);
        return {
          date: _day,
          savedHere: true,
          state: 'confirmed',
          localCopy: 'current',
        };
      });
      const plan = await computePreviousDayEdits(repository, diff, '2026-07-26', false);
      await expect(
        fileCrossDayCorrections(
          repository,
          record,
          { ...diff, previousDayEdits: plan.edits },
          '2026-07-26',
          false,
          () => 'id',
          { syncRunId: 'test-run' }
        )
      ).resolves.toEqual({ confirmed: 1, durablyQueued: 0, omitted: [] });
      expect(repository.updatePartial).toHaveBeenCalledTimes(1);
      expect(record.beds.R1.vitalSigns).toEqual(clinical.vitalSigns);
      expect(diff.admissions[0].patient.vitalSigns).toEqual(clinical.vitalSigns);
      expect((await computePreviousDayEdits(repository, diff, '2026-07-26', false)).edits).toEqual(
        []
      );
      if (existingMother) expect(persisted.beds.H4C1.vitalSigns).toEqual(clinical.vitalSigns);
    }
  );
});

describe('historicalCensusSync', () => {
  const kindOf = (day: string, now: Date) => resolveCensusSyncTarget(day, now).kind;
  const lookbackOf = (day: string, now: Date) => resolveCensusSyncTarget(day, now).lookbackDays;

  describe('historical census synchronization', () => {
    it('uses the Rapa Nui calendar day to distinguish a historical census', () => {
      const now = new Date('2026-07-16T18:00:00.000Z');
      expect(kindOf('2026-07-15', now)).toBe('historical');
      expect(kindOf('2026-07-16', now)).toBe('current');
    });

    it('keeps the previous calendar date current until the nursing handoff', () => {
      // Saturday 08:30 in Rapa Nui: Friday night is still the active census (09:00 handoff).
      const beforeWeekendHandoff = new Date('2026-07-25T14:30:00.000Z');
      expect(kindOf('2026-07-24', beforeWeekendHandoff)).toBe('current');
      expect(lookbackOf('2026-07-23', beforeWeekendHandoff)).toBe(1);
      expect(kindOf('2026-07-25', beforeWeekendHandoff)).toBe('current');

      const afterWeekendHandoff = new Date('2026-07-25T15:01:00.000Z');
      expect(kindOf('2026-07-25', afterWeekendHandoff)).toBe('current');
      expect(lookbackOf('2026-07-24', afterWeekendHandoff)).toBe(1);
    });

    it('also permits a manually created calendar-day census before the weekday handoff', () => {
      // Tuesday 07:30 in Rapa Nui: 14-09 remains the clinical day, while a manually copied
      // 15-09 census is also a valid explicit synchronization target.
      const beforeWeekdayHandoff = new Date('2026-09-15T12:30:00.000Z');

      expect(resolveCensusSyncTarget('2026-09-14', beforeWeekdayHandoff)).toMatchObject({
        kind: 'current',
        clinicalDay: '2026-09-14',
        lookbackDays: 0,
      });
      expect(resolveCensusSyncTarget('2026-09-15', beforeWeekdayHandoff)).toMatchObject({
        kind: 'current',
        calendarDay: '2026-09-15',
        clinicalDay: '2026-09-14',
        lookbackDays: 0,
      });
      expect(isSupportedCensusSyncDay('2026-09-15', beforeWeekdayHandoff)).toBe(true);
      expect(isSupportedCensusSyncDay('2026-09-16', beforeWeekdayHandoff)).toBe(false);
    });

    it.each([
      ['weekday', '2026-09-15T12:59:00.000Z', '2026-09-15T13:00:00.000Z'],
      ['weekend', '2026-07-25T14:59:00.000Z', '2026-07-25T15:00:00.000Z'],
    ])(
      'changes the previous calendar date from current to historical exactly at the %s handoff',
      (_schedule, beforeIso, atIso) => {
        const before = new Date(beforeIso);
        const atHandoff = new Date(atIso);
        const previousDay = resolveCensusSyncTarget(
          resolveCensusSyncTarget('', before).clinicalDay,
          before
        );

        expect(previousDay).toMatchObject({ kind: 'current', lookbackDays: 0 });
        expect(resolveCensusSyncTarget(previousDay.clinicalDay, atHandoff)).toMatchObject({
          kind: 'historical',
          lookbackDays: 1,
        });
        expect(resolveCensusSyncTarget(previousDay.calendarDay, atHandoff)).toMatchObject({
          kind: 'current',
          lookbackDays: 0,
        });
      }
    );

    it('supports current and past days while rejecting future and malformed dates', () => {
      const now = new Date('2026-07-16T18:00:00.000Z');
      expect(isSupportedCensusSyncDay('2026-07-16', now)).toBe(true);
      expect(lookbackOf('2026-07-15', now)).toBe(1);
      expect(isSupportedCensusSyncDay('2026-07-15', now)).toBe(true);
      expect(kindOf('2026-07-09', now)).toBe('historical');
      expect(isSupportedCensusSyncDay('2026-07-09', now)).toBe(true);
      expect(isSupportedCensusSyncDay('2026-07-08', now)).toBe(true);
      expect(isSupportedCensusSyncDay('2026-07-17', now)).toBe(false);
      expect(isSupportedCensusSyncDay('2026-02-31', now)).toBe(false);
      expect(classifyCensusSyncTargetDay('2026-07-09', now)).toBe('historical');
      expect(resolveCensusSyncTarget('2026-07-09', now)).toMatchObject({
        clinicalDay: '2026-07-16',
        kind: 'historical',
        lookbackDays: 7,
      });
    });
  });
});

describe('historicalCorrectionReview', () => {
  const diffWithPreviousDay = (
    overrides: Partial<NonNullable<CensusImportDiff['previousDayEdits']>[number]> = {}
  ) =>
    ({
      previousDayEdits: [
        {
          day: '2026-07-15',
          reason: 'discharge-day-correction',
          patientNames: ['Paciente prueba'],
          recordExists: true,
          withinEditingWindow: true,
          isSigned: false,
          ...overrides,
        },
      ],
    }) as CensusImportDiff;

  describe('hasSkippedPreviousDayCorrections', () => {
    it('reports an explicitly unchecked historical correction as skipped', () => {
      expect(hasSkippedPreviousDayCorrections(diffWithPreviousDay(), false)).toBe(true);
    });

    it('reports an unwritable historical correction as skipped', () => {
      expect(
        hasSkippedPreviousDayCorrections(diffWithPreviousDay({ withinEditingWindow: false }), true)
      ).toBe(true);
    });

    it('reports a signed historical correction as skipped', () => {
      expect(hasSkippedPreviousDayCorrections(diffWithPreviousDay({ isSigned: true }), true)).toBe(
        true
      );
    });

    it('does not report an accepted writable correction as skipped', () => {
      expect(hasSkippedPreviousDayCorrections(diffWithPreviousDay(), true)).toBe(false);
    });
  });
});

describe('historicalCudyrPatch', () => {
  const official: ImportedCudyr = {
    category: 'C1',
    recordedDate: '2026-07-15',
    recordedAt: '2026-07-16T14:25:00+00:00',
    author: 'Nicole Palma',
    source: 'Eloísa · Gestión de Camas',
  };

  const recordWith = (cudyr: ImportedCudyr): DailyRecord =>
    DataFactory.createMockDailyRecord('2026-07-15', {
      beds: {
        H5C1: {
          ...createEmptyPatient('H5C1'),
          patientName: 'Paciente',
          clinicalEpisodeId: 'episode-1',
          evaluationScores: { cudyr },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });

  describe('resolveHistoricalCudyrBatchOperation', () => {
    it('preserves an administrative adjustment instead of treating it as imported state', () => {
      const administrative: ImportedCudyr = {
        category: 'D2',
        recordedDate: '2026-07-15',
        source: 'HHR · ajuste administrativo',
      };

      expect(
        resolveHistoricalCudyrBatchOperation(recordWith(administrative), 'episode-1', official)
      ).toEqual({
        matched: true,
        operation: null,
        administrativeOverridePreserved: true,
      });
      expect(
        resolveHistoricalCudyrBatchOperation(recordWith(administrative), 'episode-1', official)
      ).toEqual({
        matched: true,
        operation: null,
        administrativeOverridePreserved: true,
      });
    });

    it('replaces an old imported score instead of only filling empty fields', () => {
      const stale: ImportedCudyr = {
        ...official,
        category: 'D3',
        recordedAt: '2026-07-15T06:54:00+00:00',
        author: 'Camila Leiva',
      };

      expect(
        resolveHistoricalCudyrBatchOperation(recordWith(stale), 'episode-1', official)
      ).toEqual({
        matched: true,
        operation: expect.objectContaining({
          patch: { 'beds.H5C1.evaluationScores': { cudyr: official } },
        }),
      });
    });

    it('does not write again when the official score is already identical', () => {
      expect(
        resolveHistoricalCudyrBatchOperation(recordWith(official), 'episode-1', official)
      ).toEqual({
        matched: true,
        operation: null,
      });
    });

    it('repairs the owning date even when the remaining official fields already match', () => {
      const misdated = { ...official, recordedDate: '2026-07-16' };
      expect(
        resolveHistoricalCudyrBatchOperation(recordWith(misdated), 'episode-1', official)
      ).toEqual({
        matched: true,
        operation: expect.objectContaining({
          patch: { 'beds.H5C1.evaluationScores': { cudyr: official } },
        }),
      });
    });

    it('sends only CUDYR and leaves adjacent-score preservation to server authority', () => {
      const stale = { ...official, category: 'D3' };
      const record = recordWith(stale);
      record.beds.H5C1.evaluationScores = {
        braden: { total: 17 },
        downton: { total: 2 },
        cudyr: stale,
      } as never;

      expect(resolveHistoricalCudyrBatchOperation(record, 'episode-1', official)).toEqual({
        matched: true,
        operation: expect.objectContaining({
          patch: {
            'beds.H5C1.evaluationScores': { cudyr: official },
          },
          target: expect.objectContaining({
            censusDate: '2026-07-15',
            bedId: 'H5C1',
            clinicalEpisodeId: 'episode-1',
          }),
        }),
      });
    });
    it('does not resend historical CUDYR when Firestore changes only nested key ordering', () => {
      const incoming: ImportedCudyr = {
        ...official,
        items: [{ fieldId: '1', label: 'Ítem sintético', typeId: 1, value: '0' }],
        history: [
          {
            category: 'C1',
            recordedDate: official.recordedDate,
            recordedAt: official.recordedAt!,
            dependencyScore: 0,
            riskScore: 2,
          },
        ],
      };
      const persisted: ImportedCudyr = {
        ...incoming,
        items: [{ value: '0', typeId: 1, label: 'Ítem sintético', fieldId: '1' }],
        history: [
          {
            riskScore: 2,
            dependencyScore: 0,
            recordedAt: official.recordedAt!,
            recordedDate: official.recordedDate,
            category: 'C1',
          },
        ],
      };
      const record = recordWith(persisted);
      expect(
        resolveHistoricalCudyrBatchOperation(record, 'episode-1', incoming).operation
      ).toBeNull();
      expect(
        resolveHistoricalCudyrBatchOperation(record, 'episode-1', incoming).operation
      ).toBeNull();
      const corrected = { ...incoming, history: [{ ...incoming.history![0], riskScore: 3 }] };
      expect(
        resolveHistoricalCudyrBatchOperation(record, 'episode-1', corrected).operation
      ).not.toBeNull();
    });
  });
});
