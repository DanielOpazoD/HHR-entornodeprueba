import { runClinicalFill } from './support/batchClinicalFill';
import type { ClinicalFillDeps } from './support/batchClinicalFill';
import {
  CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
  CLINICAL_FULL_REVALIDATION_RETRY_INTERVAL_MS,
  confirmAuthoritativeHistoryWindow,
  confirmFullWindow,
  resolveClinicalHistoryReadPolicy,
} from '@/features/rayen-import/domain/clinicalHistoryReadPolicy';
import { buildClinicalPatientPatch } from '@/features/rayen-import/domain/clinicalPatientPatch';
import { prepareDailyRecordForPersistence } from '@/services/repositories/dailyRecordPersistencePreparation';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { ClinicalSyncCheckpoint } from '@/types/domain/clinicalSync';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { applyPatches } from '@/utils/patchUtils';
import { describe, expect, it, vi } from 'vitest';

describe('clinicalFillRunnerNoop', () => {
  /** Real-shaped Braden 17 (07-10) as a slimmed clinical-history event from the panel de historial. */
  const BRADEN_HISTORY_EVENT = {
    publishDatetime: '2026-07-10T08:00:00',
    evaluationInstrumentsResume: [
      {
        FORM_NAME: 'Escala de riesgo UPP (Braden)',
        LABEL: 'Puntaje',
        VALUE: '17',
        ARCHIVED: false,
      },
      {
        FORM_NAME: 'Escala de riesgo UPP (Braden)',
        LABEL: 'Nivel de Severidad',
        VALUE: 'Riesgo bajo',
        ARCHIVED: false,
      },
    ],
  };

  const record = (beds: Record<string, { encId?: string; name?: string }>): DailyRecord =>
    asStoredDailyRecordShape({
      date: '2026-07-10',
      beds: Object.fromEntries(
        Object.entries(beds).map(([bedId, { encId, name }]) => [
          bedId,
          { bedId, patientName: name ?? 'Paciente X', clinicalEpisodeId: encId, devices: [] },
        ])
      ),
      discharges: [],
      transfers: [],
      cma: [],
      lastUpdated: '',
    });

  const authoritativeEmptyCudyr = {
    items: [],
    source: 'gestion_camas' as const,
    historyAvailable: true as const,
  };

  const okDeps = (over: Partial<ClinicalFillDeps> = {}): ClinicalFillDeps => ({
    fetchDeviceReport: vi.fn().mockResolvedValue({ base64: '' }),
    extractDeviceItems: vi.fn().mockResolvedValue([]),
    fetchHistoryScales: vi
      .fn()
      .mockResolvedValue({ events: [BRADEN_HISTORY_EVENT], effectiveLookbackDays: 14 }),
    fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
    fetchCudyrCategories: vi.fn().mockResolvedValue({
      items: [{ encId: 'E1', crdValue: 'D3', crdDateTime: '2026-07-10T18:00:00+00:00' }],
      source: 'gestion_camas',
      historyAvailable: true,
    }),
    applyPatch: vi.fn().mockResolvedValue(undefined),
    now: () => new globalThis.Date(Date.UTC(2026, 6, 10, 12, 0, 0)),
    createId: () => 'id-1',
    ...over,
  });

  describe('runClinicalFill no-op behavior', () => {
    it('excludes reconstructed clinical collections whose canonical content is unchanged', () => {
      const patient = {
        devices: [{ id: 'device-1', type: 'VVP', location: 'Brazo derecho' }],
        evaluationScores: { braden: { score: 17, recordedAt: '2026-07-10T08:00:00' } },
      } as unknown as PatientData;
      const merged = {
        ...patient,
        devices: [{ location: 'Brazo derecho', type: 'VVP', id: 'device-1' }],
        evaluationScores: { braden: { recordedAt: '2026-07-10T08:00:00', score: 17 } },
      } as unknown as PatientData;

      expect(buildClinicalPatientPatch(patient, merged, 'H1C2', false)).toEqual({
        patch: {},
        checkpointChanged: false,
        clinicalFieldCount: 0,
      });
    });

    it('persists a checkpoint-only patch after the first authoritative empty read', async () => {
      const deps = okDeps({
        fetchHistoryScales: vi.fn().mockResolvedValue({ events: [] }),
        fetchCudyrCategories: vi.fn().mockResolvedValue(authoritativeEmptyCudyr),
      });
      const summary = await runClinicalFill(record({ H1C2: { encId: 'E1' } }), '2026-07-10', deps);

      expect(summary).toMatchObject({ total: 1, patched: 0, errors: [] });
      expect(deps.applyPatch).toHaveBeenCalledTimes(1);
      const [patch, target] = (deps.applyPatch as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(Object.keys(patch)).toEqual(['beds.H1C2.clinicalSyncCheckpoint']);
      expect(target).toMatchObject({ captureHistorySnapshot: false });
    });

    it('repairs persisted duplicate scales even when Eloisa reports no new application', async () => {
      const rec = record({ H1C2: { encId: 'E1', name: 'Franco Morales' } });
      rec.beds.H1C2.evaluationScores = {
        history: [
          {
            code: 'DOWNTON',
            name: 'Escala de Riesgo de caídas (Downton)',
            encounterEventId: 20260710161638,
            sourceOrder: 1,
            total: 3,
            severity: 'Riesgo alto',
            recordedDate: '2026-07-10',
            recordedAt: '2026-07-10T16:16:38',
            author: 'Valeria Salfate',
          },
          {
            code: 'DOWNTON',
            name: 'Escala de Riesgo de caídas (Downton)',
            encounterEventId: 20260710161638,
            sourceOrder: 2,
            total: 3,
            severity: 'Riesgo alto',
            recordedDate: '2026-07-10',
            recordedAt: '10-07-2026 16:16:38 -06:00',
            author: 'Constanza Guajardo',
          },
        ],
      };
      const deps = okDeps({
        fetchHistoryScales: vi.fn().mockResolvedValue({ events: [], nursingActivity: [] }),
        fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
        fetchCudyrCategories: vi.fn().mockResolvedValue(authoritativeEmptyCudyr),
      });

      const summary = await runClinicalFill(rec, '2026-07-10', deps);

      expect(summary.patched).toBe(1);
      const patch = (deps.applyPatch as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(patch['beds.H1C2.evaluationScores'].history).toHaveLength(1);
      expect(patch['beds.H1C2.evaluationScores'].history[0].author).toBe('Valeria Salfate');
    });

    it('is a zero-write retry after persistence and hydration of an authoritative first pass', async () => {
      const firstRecord = record({ H1C2: { encId: 'E1' } });
      const firstDeps = okDeps();
      const firstSummary = await runClinicalFill(firstRecord, '2026-07-10', firstDeps);
      const firstPatch = (firstDeps.applyPatch as ReturnType<typeof vi.fn>).mock.calls[0]?.[0];
      expect(firstPatch).toBeDefined();

      const persisted = prepareDailyRecordForPersistence(
        applyPatches(firstRecord, firstPatch),
        '2026-07-10'
      );
      const storedRecord = JSON.parse(JSON.stringify(persisted)) as DailyRecord;

      const retryDeps = okDeps();
      const summary = await runClinicalFill(storedRecord, '2026-07-10', retryDeps);

      expect(summary).toMatchObject({ total: 1, patched: 0, errors: [] });
      expect(firstSummary.incremental).toMatchObject({ patientWrites: 1, historySnapshots: 1 });
      expect(summary.incremental).toMatchObject({
        newFacts: 0,
        duplicates: 1,
        patientWrites: 0,
        historySnapshots: 0,
      });
      expect(summary.performance?.counters.patches).toBe(0);
      expect(retryDeps.applyPatch).not.toHaveBeenCalled();
    });

    it('does not certify a full history validation when the history read fails', async () => {
      const rec = record({ H1C2: { encId: 'E1' } });
      rec.beds.H1C2.clinicalSyncCheckpoint = {
        version: 2,
        fingerprintVersion: 1,
        sources: {
          scales: { facts: [], lastFullValidationAt: '2026-07-08T08:00:00.000Z' },
          staffing: { facts: [], lastFullValidationAt: '2026-07-08T08:00:00.000Z' },
        },
      };
      const deps = okDeps({
        fetchHistoryScales: vi.fn().mockResolvedValue({
          events: [],
          error: 'Historial clínico no disponible',
        }),
        fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
        fetchCudyrCategories: vi.fn().mockResolvedValue(authoritativeEmptyCudyr),
      });

      await runClinicalFill(rec, '2026-07-10', deps);

      const patch = (deps.applyPatch as ReturnType<typeof vi.fn>).mock.calls[0][0];
      const stored = patch['beds.H1C2.clinicalSyncCheckpoint'];
      expect(stored.sources.scales.lastFullValidationAt).toBe('2026-07-08T08:00:00.000Z');
      expect(stored.sources.staffing.lastFullValidationAt).toBe('2026-07-08T08:00:00.000Z');
    });

    it('does not certify a full validation when an older extension omits the effective window', async () => {
      const rec = record({ H1C2: { encId: 'E1' } });
      rec.beds.H1C2.clinicalSyncCheckpoint = {
        version: 2,
        fingerprintVersion: 1,
        sources: {
          scales: { facts: [], lastFullValidationAt: '2026-07-08T08:00:00.000Z' },
          staffing: { facts: [], lastFullValidationAt: '2026-07-08T08:00:00.000Z' },
        },
      };
      const deps = okDeps({
        fetchHistoryScales: vi.fn().mockResolvedValue({ events: [], nursingActivity: [] }),
        fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
        fetchCudyrCategories: vi.fn().mockResolvedValue(authoritativeEmptyCudyr),
      });

      await runClinicalFill(rec, '2026-07-10', deps);

      const stored = (deps.applyPatch as ReturnType<typeof vi.fn>).mock.calls[0][0][
        'beds.H1C2.clinicalSyncCheckpoint'
      ];
      expect(stored.sources.scales.lastFullValidationAt).toBe('2026-07-08T08:00:00.000Z');
      expect(stored.sources.staffing.lastFullValidationAt).toBe('2026-07-08T08:00:00.000Z');
      expect(stored.sources.scales.lastFullValidationAttemptAt).toBe('2026-07-10T12:00:00.000Z');
      expect(stored.sources.staffing.lastFullValidationAttemptAt).toBe('2026-07-10T12:00:00.000Z');
      expect(stored.sources.scales.lastFullValidationAttemptLookbackDays).toBe(14);
      expect(stored.sources.staffing.lastFullValidationAttemptLookbackDays).toBe(14);
    });

    it('certifies a full validation only when the extension confirms the requested window', async () => {
      const rec = record({ H1C2: { encId: 'E1' } });
      rec.beds.H1C2.clinicalSyncCheckpoint = {
        version: 2,
        fingerprintVersion: 1,
        sources: {
          scales: { facts: [], lastFullValidationAt: '2026-07-08T08:00:00.000Z' },
          staffing: { facts: [], lastFullValidationAt: '2026-07-08T08:00:00.000Z' },
        },
      };
      const deps = okDeps({
        fetchHistoryScales: vi.fn().mockResolvedValue({
          events: [],
          nursingActivity: [],
          effectiveLookbackDays: 14,
          coverageWindowStartIsoDay: '2026-06-28',
          coverageWindowEndIsoDay: '2026-07-09',
        }),
        fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
        fetchCudyrCategories: vi.fn().mockResolvedValue(authoritativeEmptyCudyr),
      });

      await runClinicalFill(rec, '2026-07-10', deps);

      const stored = (deps.applyPatch as ReturnType<typeof vi.fn>).mock.calls[0][0][
        'beds.H1C2.clinicalSyncCheckpoint'
      ];
      expect(stored.sources.scales.lastFullValidationAt).toBe('2026-07-10T12:00:00.000Z');
      expect(stored.sources.staffing.lastFullValidationAt).toBe('2026-07-10T12:00:00.000Z');
      expect(stored.sources.scales.lastFullValidationLookbackDays).toBe(14);
      expect(stored.sources.staffing.lastFullValidationLookbackDays).toBe(14);
    });

    it('does not certify a full validation from lookback metadata without coverage bounds', async () => {
      const rec = record({ H1C2: { encId: 'E1' } });
      rec.beds.H1C2.clinicalSyncCheckpoint = {
        version: 2,
        fingerprintVersion: 1,
        sources: {
          scales: { facts: [], lastFullValidationAt: '2026-07-08T08:00:00.000Z' },
          staffing: { facts: [], lastFullValidationAt: '2026-07-08T08:00:00.000Z' },
        },
      };
      const deps = okDeps({
        fetchHistoryScales: vi.fn().mockResolvedValue({
          events: [],
          nursingActivity: [],
          effectiveLookbackDays: 14,
        }),
        fetchScalesForms: vi.fn().mockResolvedValue({ forms: [] }),
        fetchCudyrCategories: vi.fn().mockResolvedValue(authoritativeEmptyCudyr),
      });

      await runClinicalFill(rec, '2026-07-10', deps);

      const stored = (deps.applyPatch as ReturnType<typeof vi.fn>).mock.calls[0][0][
        'beds.H1C2.clinicalSyncCheckpoint'
      ];
      expect(stored.sources.scales.lastFullValidationAt).toBe('2026-07-08T08:00:00.000Z');
      expect(stored.sources.staffing.lastFullValidationAt).toBe('2026-07-08T08:00:00.000Z');
      expect(stored.sources.scales.lastFullValidationAttemptAt).toBe('2026-07-10T12:00:00.000Z');
      expect(stored.sources.scales.lastFullValidationAttemptLookbackDays).toBe(14);
      expect(stored.sources.staffing.lastFullValidationAttemptLookbackDays).toBe(14);
    });
  });
});

describe('clinicalHistoryReadPolicy', () => {
  const checkpoint = (
    scalesValidation?: string,
    staffingValidation?: string,
    validatedLookbackDays = CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS
  ): ClinicalSyncCheckpoint => ({
    version: 2,
    fingerprintVersion: 1,
    sources: {
      scales: {
        facts: [],
        ...(scalesValidation
          ? {
              lastFullValidationAt: scalesValidation,
              lastFullValidationLookbackDays: validatedLookbackDays,
            }
          : {}),
      },
      staffing: {
        facts: [],
        ...(staffingValidation
          ? {
              lastFullValidationAt: staffingValidation,
              lastFullValidationLookbackDays: validatedLookbackDays,
            }
          : {}),
      },
    },
  });

  describe('resolveClinicalHistoryReadPolicy', () => {
    const now = new Date('2026-07-29T12:00:00.000Z');

    it('establishes a bounded full baseline on the first synchronization', () => {
      expect(resolveClinicalHistoryReadPolicy(undefined, '2026-07-29', now)).toEqual({
        lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
        fullValidationAt: now.toISOString(),
        fullValidationAttemptAt: now.toISOString(),
      });
    });

    it('requests one bounded full validation when an incremental checkpoint has no baseline', () => {
      expect(resolveClinicalHistoryReadPolicy(checkpoint(), '2026-07-29', now)).toEqual({
        lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
        fullValidationAt: now.toISOString(),
        fullValidationAttemptAt: now.toISOString(),
      });
    });

    it('schedules full validation when only another incremental source exists', () => {
      expect(
        resolveClinicalHistoryReadPolicy(
          {
            version: 1,
            fingerprintVersion: 1,
            sources: { vitals: { facts: [] } },
          },
          '2026-07-29',
          now
        )
      ).toMatchObject({ lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS });
    });

    it('keeps the adaptive window while both source baselines remain fresh', () => {
      expect(
        resolveClinicalHistoryReadPolicy(
          checkpoint('2026-07-29T06:00:00.000Z', '2026-07-29T07:00:00.000Z'),
          '2026-07-29',
          now
        )
      ).toEqual({});
    });

    it.each(['validation', 'attempt'])(
      'does not trust a future %s checkpoint after a clock correction',
      kind => {
        const future = checkpoint();
        future.sources.scales =
          kind === 'validation'
            ? {
                facts: [],
                lastFullValidationAt: '2026-07-30T12:00:00.000Z',
                lastFullValidationLookbackDays: 14,
              }
            : {
                facts: [],
                lastFullValidationAttemptAt: '2026-07-30T12:00:00.000Z',
                lastFullValidationAttemptLookbackDays: 14,
              };
        expect(resolveClinicalHistoryReadPolicy(future, '2026-07-29', now)).toMatchObject({
          lookbackDays: 14,
          fullValidationAttemptAt: now.toISOString(),
        });
      }
    );

    it.each([Infinity, NaN, 14.5, -1, '14', true, undefined, Number.MAX_SAFE_INTEGER + 1])(
      'does not certify a malformed effective window (%s)',
      window => {
        expect(
          confirmFullWindow({ lookbackDays: 14, fullValidationAt: now.toISOString() }, window)
        ).toBeUndefined();
        expect(
          confirmAuthoritativeHistoryWindow(
            { lookbackDays: 14, fullValidationAt: now.toISOString() },
            window,
            '2026-07-16',
            '2026-07-27'
          )
        ).toBeUndefined();
      }
    );

    it('revalidates when the latest full-window attempt is stale', () => {
      expect(
        resolveClinicalHistoryReadPolicy(
          checkpoint('2026-07-28T11:59:59.000Z', '2026-07-28T10:00:00.000Z'),
          '2026-07-29',
          now
        )
      ).toMatchObject({ lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS });
    });

    it('throttles another full read after one source confirmed the requested window', () => {
      expect(
        resolveClinicalHistoryReadPolicy(checkpoint('2026-07-29T07:00:00.000Z'), '2026-07-29', now)
      ).toEqual({});
    });

    it('extends full validation far enough to include an older census date', () => {
      expect(resolveClinicalHistoryReadPolicy(checkpoint(), '2026-07-09', now)).toMatchObject({
        lookbackDays: 22,
      });
    });

    it('requests a wider window when the recent successful validation was narrower', () => {
      expect(
        resolveClinicalHistoryReadPolicy(
          checkpoint('2026-07-29T06:00:00.000Z', '2026-07-29T07:00:00.000Z'),
          '2026-07-09',
          now
        )
      ).toMatchObject({ lookbackDays: 22 });
    });

    it('revalidates a legacy timestamp once because its covered window is unknown', () => {
      const legacyCheckpoint = checkpoint();
      legacyCheckpoint.sources.scales = {
        facts: [],
        lastFullValidationAt: '2026-07-29T07:00:00.000Z',
      };

      expect(resolveClinicalHistoryReadPolicy(legacyCheckpoint, '2026-07-29', now)).toMatchObject({
        lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
      });
    });

    it('keeps the historical window while throttling a fresh full validation', () => {
      expect(
        resolveClinicalHistoryReadPolicy(
          checkpoint('2026-07-29T06:00:00.000Z', '2026-07-29T07:00:00.000Z', 22),
          '2026-07-09',
          now
        )
      ).toEqual({ lookbackDays: 22 });
    });

    it('requests an older date without the former 180-day truncation', () => {
      expect(resolveClinicalHistoryReadPolicy(checkpoint(), '2025-12-01', now)).toEqual({
        lookbackDays: 242,
        fullValidationAt: now.toISOString(),
        fullValidationAttemptAt: now.toISOString(),
      });
    });

    it('does not let a narrower legacy capped attempt suppress historical revalidation', () => {
      const cappedAttempt = checkpoint();
      cappedAttempt.sources.scales = {
        facts: [],
        lastFullValidationAttemptAt: '2026-07-29T07:00:00.000Z',
        lastFullValidationAttemptLookbackDays: 180,
      };

      expect(resolveClinicalHistoryReadPolicy(cappedAttempt, '2025-12-01', now)).toMatchObject({
        lookbackDays: 242,
        fullValidationAt: now.toISOString(),
      });
    });

    it('briefly throttles an ordinary full-window attempt that was not certified', () => {
      const failedAttempt = checkpoint();
      failedAttempt.sources.scales = {
        facts: [],
        lastFullValidationAttemptAt: new Date(
          now.getTime() - CLINICAL_FULL_REVALIDATION_RETRY_INTERVAL_MS + 1
        ).toISOString(),
        lastFullValidationAttemptLookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
      };

      expect(resolveClinicalHistoryReadPolicy(failedAttempt, '2026-07-29', now)).toEqual({});
    });

    it('retries an uncertified ordinary window without waiting a full day', () => {
      const failedAttempt = checkpoint();
      failedAttempt.sources.scales = {
        facts: [],
        lastFullValidationAttemptAt: new Date(
          now.getTime() - CLINICAL_FULL_REVALIDATION_RETRY_INTERVAL_MS
        ).toISOString(),
        lastFullValidationAttemptLookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
      };

      expect(resolveClinicalHistoryReadPolicy(failedAttempt, '2026-07-29', now)).toMatchObject({
        lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
        fullValidationAt: now.toISOString(),
      });
    });

    it('does not let a recent narrower attempt throttle a wider request', () => {
      const narrowAttempt = checkpoint();
      narrowAttempt.sources.scales = {
        facts: [],
        lastFullValidationAttemptAt: new Date(
          now.getTime() - CLINICAL_FULL_REVALIDATION_RETRY_INTERVAL_MS + 1
        ).toISOString(),
        lastFullValidationAttemptLookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
      };

      expect(resolveClinicalHistoryReadPolicy(narrowAttempt, '2026-07-09', now)).toMatchObject({
        lookbackDays: 22,
      });
    });

    it('confirms a baseline only when the extension covered the requested window', () => {
      const policy = { lookbackDays: 14, fullValidationAt: now.toISOString() };

      expect(confirmFullWindow(policy, 14)).toBe(now.toISOString());
      expect(confirmFullWindow(policy, 13)).toBeUndefined();
      expect(confirmFullWindow(policy, undefined)).toBeUndefined();
    });

    it('accepts only explicit, canonical bounds from a confirmed full read', () => {
      const policy = { lookbackDays: 14, fullValidationAt: now.toISOString() };
      expect(confirmAuthoritativeHistoryWindow(policy, 14, '2026-07-16', '2026-07-27')).toEqual({
        startIsoDay: '2026-07-16',
        endIsoDay: '2026-07-27',
      });
      expect(
        confirmAuthoritativeHistoryWindow(policy, 13, '2026-07-16', '2026-07-27')
      ).toBeUndefined();
      expect(
        confirmAuthoritativeHistoryWindow(policy, 14, undefined, '2026-07-27')
      ).toBeUndefined();
      expect(
        confirmAuthoritativeHistoryWindow(policy, 14, '2026-07-28', '2026-07-27')
      ).toBeUndefined();
      expect(confirmAuthoritativeHistoryWindow(policy, 14, 'fecha', '2026-07-27')).toBeUndefined();
    });
  });
});
