import { buildAdmissionAuditEntry } from '@/features/admin/admission-audit/admissionAuditModel';
import type { RayenClinicalPanelEvent } from '@/features/rayen-import/bridge/clinicalPanelBridge';
import { mapScalesFormsPayload } from '@/features/rayen-import/bridge/patientClinicalBundleChannel';
import { decodeClinicalReadFailure } from '@/features/rayen-import/contracts/clinicalReadError';
import type { RayenCensusSnapshot } from '@/features/rayen-import/contracts/rayenSnapshot';
import type { ClinicalFillCandidate } from '@/features/rayen-import/domain/clinicalFillCandidates';
import { createClinicalFormsAuthorizationRecovery } from '@/features/rayen-import/domain/clinicalFormsAuthorizationRecovery';
import {
  CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
  CLINICAL_FULL_REVALIDATION_RETRY_INTERVAL_MS,
  confirmAuthoritativeHistoryWindow,
  confirmFullWindow,
  createClinicalHistoryReadPolicy,
} from '@/features/rayen-import/domain/clinicalHistoryReadPolicy';
import { mergeClinicalSourceCheckpoint } from '@/features/rayen-import/domain/clinicalIncrementalSync';
import { buildClinicalPatientPatch } from '@/features/rayen-import/domain/clinicalPatientPatch';
import { compareStamps } from '@/features/rayen-import/mapping/clinicalPanelParsingUtils';
import type { ClinicalPanelEntry } from '@/features/rayen-import/mapping/clinicalPanelTypes';
import {
  parseClinicalPanel,
  projectValidatedMedicationDays,
} from '@/features/rayen-import/mapping/parseClinicalPanel';
import { prepareDailyRecordForPersistence } from '@/services/repositories/dailyRecordPersistencePreparation';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';
import type { ClinicalSyncCheckpoint } from '@/types/domain/clinicalSync';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import { applyPatches } from '@/utils/patchUtils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runClinicalFill, type ClinicalFillDeps } from './support/batchClinicalFill';

describe('clinicalFillRunnerNoop', () => {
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

      expect(deps.applyPatch).not.toHaveBeenCalled();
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

  describe('createClinicalHistoryReadPolicy', () => {
    const now = new Date('2026-07-29T12:00:00.000Z');
    const older = createClinicalHistoryReadPolicy('2025-12-01', now);
    const historical = createClinicalHistoryReadPolicy('2026-07-09', now);
    const today = createClinicalHistoryReadPolicy('2026-07-29', now);

    it('establishes a bounded full baseline on the first synchronization', () => {
      expect(today()).toEqual({
        lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
        fullValidationAt: now.toISOString(),
        fullValidationAttemptAt: now.toISOString(),
      });
    });

    it('requests one bounded full validation when an incremental checkpoint has no baseline', () => {
      expect(today(checkpoint())).toEqual({
        lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
        fullValidationAt: now.toISOString(),
        fullValidationAttemptAt: now.toISOString(),
      });
    });

    it('schedules full validation when only another incremental source exists', () => {
      expect(
        today({
          version: 1,
          fingerprintVersion: 1,
          sources: { vitals: { facts: [] } },
        })
      ).toMatchObject({ lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS });
    });

    it('keeps the adaptive window while both source baselines remain fresh', () => {
      expect(today(checkpoint('2026-07-29T06:00:00.000Z', '2026-07-29T07:00:00.000Z'))).toEqual({});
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
        expect(today(future)).toMatchObject({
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
        today(checkpoint('2026-07-28T11:59:59.000Z', '2026-07-28T10:00:00.000Z'))
      ).toMatchObject({ lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS });
    });

    it('throttles another full read after one source confirmed the requested window', () => {
      expect(today(checkpoint('2026-07-29T07:00:00.000Z'))).toEqual({});
    });

    it('extends full validation far enough to include an older census date', () => {
      expect(historical(checkpoint())).toMatchObject({
        lookbackDays: 22,
      });
    });

    it('requests a wider window when the recent successful validation was narrower', () => {
      expect(
        historical(checkpoint('2026-07-29T06:00:00.000Z', '2026-07-29T07:00:00.000Z'))
      ).toMatchObject({ lookbackDays: 22 });
    });

    it('revalidates a legacy timestamp once because its covered window is unknown', () => {
      const legacyCheckpoint = checkpoint();
      legacyCheckpoint.sources.scales = {
        facts: [],
        lastFullValidationAt: '2026-07-29T07:00:00.000Z',
      };

      expect(today(legacyCheckpoint)).toMatchObject({
        lookbackDays: CLINICAL_FULL_REVALIDATION_LOOKBACK_DAYS,
      });
    });

    it('keeps the historical window while throttling a fresh full validation', () => {
      expect(
        historical(checkpoint('2026-07-29T06:00:00.000Z', '2026-07-29T07:00:00.000Z', 22))
      ).toEqual({ lookbackDays: 22 });
    });

    it('requests an older date without the former 180-day truncation', () => {
      expect(older(checkpoint())).toEqual({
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

      expect(older(cappedAttempt)).toMatchObject({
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

      expect(today(failedAttempt)).toEqual({});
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

      expect(today(failedAttempt)).toMatchObject({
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

      expect(historical(narrowAttempt)).toMatchObject({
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

describe('clinicalIncrementalSync', () => {
  describe('clinical incremental checkpoint', () => {
    it('classifies the same source fact as a duplicate without changing the checkpoint', () => {
      const first = mergeClinicalSourceCheckpoint(undefined, 'vitals', [
        { sourceId: 10, watermark: 10, value: { heartRate: 80 } },
      ]);
      const second = mergeClinicalSourceCheckpoint(first.checkpoint, 'vitals', [
        { sourceId: 10, watermark: 10, value: { heartRate: 80 } },
      ]);

      expect(first.metrics).toMatchObject({ newFacts: 1, duplicates: 0, corrections: 0 });
      expect(second.metrics).toMatchObject({ newFacts: 0, duplicates: 1, corrections: 0 });
      expect(second.changed).toBe(false);
      expect(second.checkpoint).toBe(first.checkpoint);
    });

    it('accepts a late correction with the same source identity and keeps no plaintext values', () => {
      const first = mergeClinicalSourceCheckpoint(undefined, 'scales', [
        { sourceId: 'BRADEN:10', watermark: 10, value: { total: 17, author: 'Persona Uno' } },
      ]);
      const corrected = mergeClinicalSourceCheckpoint(first.checkpoint, 'scales', [
        { sourceId: 'BRADEN:10', watermark: 10, value: { total: 11, author: 'Persona Uno' } },
      ]);

      expect(corrected.metrics).toMatchObject({ newFacts: 0, duplicates: 0, corrections: 1 });
      expect(corrected.changed).toBe(true);
      expect(JSON.stringify(corrected.checkpoint)).not.toContain('Persona Uno');
      expect(JSON.stringify(corrected.checkpoint)).not.toContain('BRADEN:10');
    });

    it('invalidates an incompatible checkpoint safely and rebuilds it from source truth', () => {
      const incompatible = {
        version: 99,
        fingerprintVersion: 99,
        sources: {},
      } as never;
      const result = mergeClinicalSourceCheckpoint(incompatible, 'staffing', [
        { watermark: '2026-07-27T08:00:00Z', value: { role: 'TENS' } },
      ]);

      expect(result.changed).toBe(true);
      expect(result.checkpoint).toMatchObject({ version: 3, fingerprintVersion: 1 });
      expect(result.metrics.newFacts).toBe(1);
    });

    it('counts only repeated identities as duplicates and retains the 128 newest facts', () => {
      const facts = Array.from({ length: 200 }, (_, index) => ({
        sourceId: index,
        watermark: index,
        value: { value: index },
      }));
      const first = mergeClinicalSourceCheckpoint(undefined, 'vitals', facts);

      expect(first.metrics).toEqual({
        received: 200,
        newFacts: 200,
        duplicates: 0,
        corrections: 0,
      });
      expect(first.checkpoint.sources.vitals?.packedFacts).toHaveLength(128);
      expect(first.checkpoint.sources.vitals?.watermark).toBe('199');

      const newestRetry = mergeClinicalSourceCheckpoint(first.checkpoint, 'vitals', [facts[199]]);
      expect(newestRetry.metrics).toMatchObject({ newFacts: 0, duplicates: 1, corrections: 0 });
    });

    it('reports duplicate identities inside one source response without treating retention as dedupe', () => {
      const repeated = { sourceId: 10, watermark: 10, value: { heartRate: 80 } };
      const result = mergeClinicalSourceCheckpoint(undefined, 'vitals', [repeated, repeated]);

      expect(result.metrics).toEqual({
        received: 2,
        newFacts: 1,
        duplicates: 1,
        corrections: 0,
      });
    });

    it('preserves retained overlap facts when a later response is partial or empty', () => {
      const first = mergeClinicalSourceCheckpoint(undefined, 'vitals', [
        { sourceId: 10, watermark: 10, value: { heartRate: 80 } },
        { sourceId: 11, watermark: 11, value: { heartRate: 81 } },
      ]);
      const partial = mergeClinicalSourceCheckpoint(first.checkpoint, 'vitals', [
        { sourceId: 11, watermark: 11, value: { heartRate: 81 } },
      ]);
      const empty = mergeClinicalSourceCheckpoint(partial.checkpoint, 'vitals', []);

      expect(partial.checkpoint.sources.vitals?.packedFacts).toHaveLength(2);
      expect(empty.changed).toBe(false);
      expect(empty.checkpoint).toBe(partial.checkpoint);
    });

    it('persists the lookback proven and attempted by a full-window read', () => {
      const validationAt = '2026-08-03T12:00:00.000Z';
      const result = mergeClinicalSourceCheckpoint(undefined, 'scales', [], {
        fullValidationAt: validationAt,
        fullValidationAttemptAt: validationAt,
        fullValidationLookbackDays: 22,
      });

      expect(result.checkpoint.sources.scales).toMatchObject({
        lastFullValidationAt: validationAt,
        lastFullValidationLookbackDays: 22,
        lastFullValidationAttemptAt: validationAt,
        lastFullValidationAttemptLookbackDays: 22,
      });
    });

    it('replaces previous validation coverage when a narrower window is recorded', () => {
      const baseline = mergeClinicalSourceCheckpoint(undefined, 'scales', [], {
        fullValidationAt: '2026-08-03T10:00:00.000Z',
        fullValidationAttemptAt: '2026-08-03T10:00:00.000Z',
        fullValidationLookbackDays: 22,
      });
      const narrowed = mergeClinicalSourceCheckpoint(baseline.checkpoint, 'scales', [], {
        fullValidationAt: '2026-08-03T12:00:00.000Z',
        fullValidationAttemptAt: '2026-08-03T12:00:00.000Z',
        fullValidationLookbackDays: 14,
      });

      expect(narrowed.checkpoint.sources.scales).toMatchObject({
        lastFullValidationLookbackDays: 14,
        lastFullValidationAttemptLookbackDays: 14,
      });
    });

    it('clears stale validation coverage when updated timestamps omit their window', () => {
      const baseline = mergeClinicalSourceCheckpoint(undefined, 'scales', [], {
        fullValidationAt: '2026-08-03T10:00:00.000Z',
        fullValidationAttemptAt: '2026-08-03T10:00:00.000Z',
        fullValidationLookbackDays: 22,
      });
      const withoutCoverage = mergeClinicalSourceCheckpoint(baseline.checkpoint, 'scales', [], {
        fullValidationAt: '2026-08-03T12:00:00.000Z',
        fullValidationAttemptAt: '2026-08-03T12:00:00.000Z',
      });

      expect(withoutCoverage.checkpoint.sources.scales).toMatchObject({
        lastFullValidationAt: '2026-08-03T12:00:00.000Z',
        lastFullValidationAttemptAt: '2026-08-03T12:00:00.000Z',
      });
      expect(
        withoutCoverage.checkpoint.sources.scales?.lastFullValidationLookbackDays
      ).toBeUndefined();
      expect(
        withoutCoverage.checkpoint.sources.scales?.lastFullValidationAttemptLookbackDays
      ).toBeUndefined();
    });

    it('migra un checkpoint v2 (facts legados): los reconoce como conocidos y reescribe empaquetado', () => {
      const fact = { sourceId: 'braden-1', watermark: '100', value: { score: 17 } };
      const modern = mergeClinicalSourceCheckpoint(undefined, 'scales', [fact]);
      const packed = modern.checkpoint.sources.scales?.packedFacts;
      expect(packed).toHaveLength(1);
      expect(packed?.[0]).not.toContain('v1-');
      expect(packed?.[0]).toContain('|');

      const legacyV2 = {
        version: 2,
        fingerprintVersion: 1,
        sources: {
          scales: {
            watermark: '100',
            facts: modern.checkpoint.sources.scales!.packedFacts!.map(item => {
              const [identity, fingerprint, watermark] = item.split('|');
              return { identity: `v1-${identity}`, fingerprint: `v1-${fingerprint}`, watermark };
            }),
          },
        },
      };

      const migrated = mergeClinicalSourceCheckpoint(legacyV2, 'scales', [fact]);
      expect(migrated.metrics).toMatchObject({ newFacts: 0, duplicates: 1, corrections: 0 });
      expect(migrated.checkpoint.version).toBe(3);
      expect(migrated.checkpoint.sources.scales?.packedFacts).toHaveLength(1);
      expect(migrated.checkpoint.sources.scales?.facts).toBeUndefined();
    });
  });
});

describe('clinicalPanelStampOrder', () => {
  const ZONES = [
    'UTC',
    'America/Santiago',
    'Pacific/Easter',
    'Pacific/Auckland',
    'Pacific/Pago_Pago',
  ];
  const SHIFTS = [-13, -6, -5, -1, 1, 5, 6, 13];

  const deviceZone = process.env.TZ;
  afterEach(() => {
    if (deviceZone === undefined) delete process.env.TZ;
    else process.env.TZ = deviceZone;
  });

  const shifted = (iso: string, hours: number): string =>
    new Date(Date.parse(`${iso}Z`) + hours * 3_600_000).toISOString().slice(0, 19);

  const inEveryZone = <T>(run: () => T): T[] =>
    ZONES.map(zone => {
      process.env.TZ = zone;
      return run();
    });

  const order = (stamp: string): ClinicalPanelEntry => ({
    id: '910',
    kind: 'pharma',
    title: 'CEFTRIAXONA',
    text: '1 g c/8 h',
    author: '',
    role: '',
    publishedAt: stamp,
    prescribedAt: stamp,
    archived: false,
    suspended: false,
    finalized: false,
    isNew: false,
    crossedOut: false,
  });

  const project = (
    validations: string[],
    stamp: string,
    state: Record<string, unknown> = {},
    sourceDays: string[] = []
  ) =>
    projectValidatedMedicationDays({
      treatmentValidations: validations,
      candidatesByMedicationId: new Map([['910', [order(stamp)]]]),
      sourceMedicationDays: new Set(sourceDays),
      medicationStates: new Map([['910', state]]),
    }).map(entry => entry.publishedAt);

  const event = (over: Partial<RayenClinicalPanelEvent>): RayenClinicalPanelEvent => ({
    publishDatetime: '2026-07-15T08:00:00',
    evolutionResume: [],
    shiftChangeResume: [],
    patientPharmaIndicationResume: [],
    patientFreeIndicationResume: [],
    nutritionOrderResume: [],
    restResume: [],
    ...over,
  });

  describe('stamp order without offsets, against Date.parse on a Rapa Nui device', () => {
    const random = (() => {
      let seed = 20261114;
      return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
      };
    })();
    const anchors = ['2026-04-04T21:00:00', '2026-09-05T22:00:00', '2026-01-01T00:00:00'];
    const stamp = (): string => {
      const anchor = anchors[Math.floor(random() * anchors.length)];
      const span = anchor.startsWith('2026-01') ? 365 * 24 : 6;
      return shifted(anchor, Math.floor((random() - 0.5) * 2 * span * 3600) / 3600);
    };
    const changeHour = (value: string): 'repeated' | 'missing' | null =>
      value.startsWith('2026-04-04T21:')
        ? 'repeated'
        : value.startsWith('2026-09-05T22:')
          ? 'missing'
          : null;

    it('gives the same order outside the hours of a clock change', () => {
      process.env.TZ = 'Pacific/Easter';
      const disagreements: Array<{ a: string; b: string }> = [];
      for (let i = 0; i < 20_000; i += 1) {
        const a = stamp();
        const b = stamp();
        if (Math.sign(compareStamps(a, b)) !== Math.sign(Date.parse(a) - Date.parse(b))) {
          disagreements.push({ a, b });
        }
      }
      for (const { a, b } of disagreements) expect(changeHour(a) ?? changeHour(b)).not.toBeNull();
      expect(disagreements.length).toBeGreaterThan(0);
      expect(
        disagreements.every(
          ({ a, b }) => changeHour(a) === 'missing' || changeHour(b) === 'missing'
        )
      ).toBe(true);
    });
  });

  describe('stamp comparisons are the same on every device', () => {
    it('keeps a projected sheet when the validation carries its offset (R1)', () => {
      const sheets = inEveryZone(() =>
        parseClinicalPanel(
          [
            event({
              publishDatetime: '2026-07-15T06:10:00Z',
              validationDatetime: '2026-07-15T06:10:00Z',
              patientPharmaIndicationResume: [
                {
                  MRE_ID: 910,
                  DESCRIPTOR: 'CEFTRIAXONA',
                  PUBLISH_DATETIME: '2026-07-15T05:30:00Z',
                },
              ],
            }),
          ],
          { medicationStates: [{ id: 910 }] }
        ).indicationDays.map(day => [day.day, day.active.map(entry => entry.validitySource)])
      );
      for (const sheet of sheets) {
        expect(sheet).toEqual([
          ['2026-07-15', ['daily-validation']],
          ['2026-07-14', ['indication']],
        ]);
      }
    });

    it('chooses the original order of an admission in the repeated hour (R2)', () => {
      const versions = ['2026-04-05T02:50:00', '2026-04-05T03:10:00'].map((stamp, i) =>
        event({
          publishDatetime: '2026-04-05T08:00:00',
          patientPharmaIndicationResume: [
            {
              MRE_ID: 910,
              DESCRIPTOR: 'CEFTRIAXONA',
              POSOLOGY: i ? 'revisión posterior' : 'original',
              PUBLISH_DATETIME: stamp,
            },
          ],
        })
      );
      const patient = {
        key: 'person:1',
        episodeId: '1',
        patientName: 'Paciente Sintético',
        document: '12.345.678-5',
        admissionDate: '2026-04-04',
        admissionTime: '20:00',
      };
      for (const events of [versions, [...versions].reverse()]) {
        const chosen = inEveryZone(() =>
          buildAdmissionAuditEntry(patient, events, [], 'first-set').indications.map(n => n.text)
        );
        expect(chosen).toEqual(ZONES.map(() => ['original']));
      }
    });

    describe('a stamp without offset inside the repeated hour', () => {
      const first = '2026-04-05T02:50:00Z';
      const later = '2026-04-05T03:10:00Z';
      const naive = '2026-04-04T21:30:00';
      const permutations = <T>(items: T[]): T[][] =>
        items.length <= 1
          ? [items]
          : items.flatMap((item, i) =>
              permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [
                item,
                ...rest,
              ])
            );

      it('orders mixed stamps the same way whatever order they arrive in', () => {
        const sorted = permutations([first, later, naive]).flatMap(stamps =>
          inEveryZone(() => [...stamps].sort(compareStamps).join(' '))
        );
        expect(new Set(sorted)).toEqual(new Set([[naive, first, later].join(' ')]));
      });

      it('never takes the later version as the first order of an admission', () => {
        const events = [
          ...['2026-04-05T02:50:00', '2026-04-05T03:10:00'].map((stamp, i) =>
            event({
              publishDatetime: '2026-04-05T08:00:00',
              patientPharmaIndicationResume: [
                {
                  MRE_ID: 910,
                  DESCRIPTOR: 'CEFTRIAXONA',
                  POSOLOGY: i ? 'revisión posterior' : 'original',
                  PUBLISH_DATETIME: stamp,
                },
              ],
            })
          ),
          event({
            publishDatetime: '2026-04-05T08:00:00',
            patientFreeIndicationResume: [
              { AMRE_ID: 77, INDICATION: 'Reposo relativo', PUBLISH_DATETIME: naive },
            ],
          }),
        ];
        const patient = {
          key: 'person:1',
          episodeId: '1',
          patientName: 'Paciente Sintético',
          document: '12.345.678-5',
          admissionDate: '2026-04-04',
          admissionTime: '20:00',
        };
        const chosen = permutations(events).flatMap(input =>
          inEveryZone(() =>
            JSON.stringify(
              buildAdmissionAuditEntry(patient, input, [], 'first-set')
                .indications.filter(n => n.kind === 'pharma')
                .map(n => n.text)
            )
          )
        );
        expect(new Set(chosen).size).toBe(1);
        expect(chosen[0]).not.toContain('revisión posterior');
      });
    });

    describe.each(SHIFTS)('%i hours from each threshold', hours => {
      const after = hours > 0;
      const noonInstant = '2026-07-15T18:00:00Z';

      it('compares an order with a validation, with and without offset', () => {
        const wall = inEveryZone(
          () => project([shifted('2026-07-15T12:00:00', hours)], noonInstant).length
        );
        const instant = inEveryZone(
          () => project([`${shifted('2026-07-15T18:00:00', hours)}Z`], noonInstant).length
        );
        expect(wall).toEqual(ZONES.map(() => (after ? 1 : 0)));
        expect(instant).toEqual(ZONES.map(() => (after ? 1 : 0)));
      });

      it('compares a validation with an inactivation of the other clock (R3)', () => {
        const end = `${shifted('2026-07-15T18:00:00', hours)}Z`;
        const ended = inEveryZone(
          () =>
            project(['2026-07-15T12:00:00'], '2026-07-14T18:00:00Z', { endDateTime: end }, [
              '910:2026-07-14',
            ]).length
        );
        const earliest = inEveryZone(
          () =>
            project(
              ['2026-07-15T12:00:00'],
              '2026-07-14T18:00:00Z',
              { endDateTime: end, deletedDateTime: '2026-07-15T13:00:00' },
              ['910:2026-07-14']
            ).length
        );
        expect(ended).toEqual(ZONES.map(() => (after ? 1 : 0)));
        expect(earliest).toEqual(ZONES.map(() => (after ? 1 : 0)));
      });

      it('keeps the latest validation of a day, with and without offset (R3)', () => {
        const second = `${shifted('2026-07-15T18:00:00', hours)}Z`;
        const chosen = inEveryZone(() =>
          project(['2026-07-15T12:00:00', second], '2026-07-13T18:00:00Z', {}, ['910:2026-07-13'])
        );
        for (const zone of chosen) expect(zone).toEqual(chosen[0]);
        if (Math.abs(hours) <= 6) {
          expect(chosen[0]).toEqual([after ? second : '2026-07-15T12:00:00']);
        }
      });
    });
  });
});

describe('clinicalReadErrorContract', () => {
  const legacyDenied = 'Las escalas no fueron autorizadas para el episodio de esta pestaña.';
  const candidate = {
    bedId: 'R1',
    clinicalCrib: false,
    patient: {
      patientName: 'Paciente sintético',
      rut: '12.345.678-5',
      clinicalEpisodeId: '142040',
    },
  } as ClinicalFillCandidate;

  const recovery = () => {
    const deps = {
      readForms: vi.fn(async () => ({ forms: [] })),
      refreshSnapshot: vi.fn(
        async () =>
          ({ encounters: [{ encounterId: '142040', run: '12345678-5' }] }) as RayenCensusSnapshot
      ),
      verifyEpisode: vi.fn(async () => []),
    };
    const reader = createClinicalFormsAuthorizationRecovery(
      [candidate],
      new AbortController().signal,
      { ...deps }
    );
    return { reader, deps };
  };

  describe('clinical read error wire compatibility', () => {
    it.each([
      ['episode_not_authorized', 'Mensaje actualizado'],
      [undefined, legacyDenied],
    ] as const)(
      'renews verified episode for new and legacy denial: %s',
      async (errorCode, error) => {
        const { reader, deps } = recovery();
        reader.observe('142040', { forms: [], error, errorCode });
        await reader.readForms('142040');
        expect(deps.refreshSnapshot).toHaveBeenCalledTimes(1);
        expect(deps.readForms).toHaveBeenCalledTimes(1);
      }
    );

    it.each(['permission_denied', 'session_required', 'future_code', null, 42])(
      'never interprets an explicit non-authorization code through its message: %s',
      async code => {
        const { reader, deps } = recovery();
        reader.observe(
          '142040',
          mapScalesFormsPayload({ forms: [], error: legacyDenied, errorCode: code })
        );
        await reader.readForms('142040');
        expect(deps.refreshSnapshot).not.toHaveBeenCalled();
        expect(deps.verifyEpisode).not.toHaveBeenCalled();
      }
    );

    it('preserves successful empty forms and rejects a code-only failure', () => {
      expect(mapScalesFormsPayload({ forms: [] })).toEqual({ forms: [] });
      expect(mapScalesFormsPayload({ forms: [], errorCode: 'session_required' })).toMatchObject({
        errorCode: 'session_required',
        error: expect.any(String),
      });
    });

    it('classifies malformed source data separately from a valid empty response', () => {
      expect(mapScalesFormsPayload({ forms: {} })).toMatchObject({ errorCode: 'invalid_response' });
    });

    it('treats unknown codes as failures without falling back to a legacy authorization phrase', () => {
      expect(decodeClinicalReadFailure({ error: legacyDenied, errorCode: 'future_code' })).toEqual({
        error: legacyDenied,
        errorCode: 'unexpected',
      });
    });
  });
});
