import { summarizeBackupImportOutcome } from '@/features/admin/services/dataMaintenanceService';
import { resolveDisplayedMinsalStats } from '@/features/analytics/controllers/minsalAnalyticsPresentationController';
import {
  buildExamRequestOpenState,
  resolveExamRequestPrevision,
  toggleExamRequestSelection,
} from '@/features/census/components/exam-request/examRequestController';
import {
  buildDebouncedAuditKey,
  buildMeaningfulAuditDetails,
  mergeDebouncedAuditDetails,
} from '@/hooks/controllers/auditLogPolicyController';
import {
  getDailyRecordQueryKey,
  prefetchPreviousDailyRecord,
} from '@/hooks/controllers/dailyRecordQueryController';
import {
  buildBackupHandoffConfirmDescriptor,
  formatBackupExportDate,
} from '@/hooks/controllers/exportManagerConfirmController';
import {
  buildExportCsvNotification,
  buildExportJsonNotification,
  buildImportFileErrorNotification,
} from '@/hooks/controllers/fileOperationsFeedbackController';
import {
  buildCopyPatientNotifications,
  buildCreateDayNotifications,
  hasCriticalLegacyRepairSignal,
  resolveCreateDayFailureNotice,
} from '@/hooks/controllers/persistenceFeedbackController';
import { resolveStaleDayEditDecision } from '@/hooks/useStaleDayEditGuard';
import { createDailyRecordReadResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { MinsalStatistics } from '@/types/domain/minsal';
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('hookPolicyAndFeedbackControllers', () => {
  describe('auditLogPolicyController', () => {
    it('builds a deterministic debounce key', () => {
      expect(buildDebouncedAuditKey('PATIENT_MODIFIED', 'R1')).toBe('PATIENT_MODIFIED-R1');
    });

    it('returns null when details are not meaningful', () => {
      expect(buildMeaningfulAuditDetails({ changes: {} })).toBeNull();
    });

    it('merges change chains preserving the first old value and last new value', () => {
      expect(
        mergeDebouncedAuditDetails(
          { changes: { status: { old: 'ESTABLE', new: 'GRAVE' } } },
          { changes: { status: { old: 'GRAVE', new: 'DE CUIDADO' } } }
        )
      ).toEqual({
        changes: { status: { old: 'ESTABLE', new: 'DE CUIDADO' } },
      });
    });
  });

  describe('backupImportFeedbackController', () => {
    it('summarizes repaired and partial imports', () => {
      expect(
        summarizeBackupImportOutcome({
          success: 2,
          failed: 0,
          repaired: 1,
          outcome: 'repaired',
        })
      ).toContain('1 requirieron reparación automática');

      expect(
        summarizeBackupImportOutcome({
          success: 2,
          failed: 1,
          repaired: 1,
          outcome: 'partial',
        })
      ).toContain('1 fallaron');
    });

    it('names the restored days whose per-episode clinical data did not come back', () => {
      const summary = summarizeBackupImportOutcome({
        success: 2,
        failed: 0,
        repaired: 0,
        outcome: 'partial',
        clinicalDerivedIncompleteDates: ['2026-11-02'],
      });

      expect(summary).toContain('No se restauraron los datos clínicos por episodio');
      expect(summary).toContain('1 día (2026-11-02)');
    });
  });

  describe('exportManagerConfirmController', () => {
    it('reverses YYYY-MM-DD into DD-MM-YYYY', () => {
      expect(formatBackupExportDate('2026-05-03')).toBe('03-05-2026');
    });

    it('builds the "Guardar" prompt for the first archive', () => {
      const descriptor = buildBackupHandoffConfirmDescriptor({
        recordDate: '2026-05-03',
        selectedShift: 'day',
        isArchived: false,
      });

      expect(descriptor.title).toBe('💾 Guardar Respaldo PDF');
      expect(descriptor.confirmText).toBe('Guardar');
      expect(descriptor.variant).toBe('info');
      expect(descriptor.message).toContain('03-05-2026');
      expect(descriptor.message).toMatch(/Turno/i);
    });

    it('builds the "Actualizar" prompt with overwrite warning when an archive already exists', () => {
      const descriptor = buildBackupHandoffConfirmDescriptor({
        recordDate: '2026-05-03',
        selectedShift: 'night',
        isArchived: true,
      });

      expect(descriptor.title).toBe('💾 Actualizar Respaldo PDF');
      expect(descriptor.confirmText).toBe('Actualizar');
      expect(descriptor.variant).toBe('warning');
      expect(descriptor.message).toMatch(/sobrescribir/i);
      expect(descriptor.message).toContain('03-05-2026');
      expect(descriptor.message).toMatch(/Turno/i);
    });
  });

  describe('fileOperationsFeedbackController', () => {
    it('builds export notifications', () => {
      expect(buildExportJsonNotification('success').title).toContain('exportados');
      expect(buildExportCsvNotification('error').channel).toBe('error');
    });

    it('builds import error notifications by reason', () => {
      expect(buildImportFileErrorNotification('invalid_format').message).toBe('Formato Inválido');
      expect(buildImportFileErrorNotification('processing_failed').title).toContain('procesar');
    });
  });

  describe('legacyRepairWarningController', () => {
    it('ignores minor legacy normalization rules', () => {
      expect(
        hasCriticalLegacyRepairSignal({
          compatibilityIntensity: 'moderate',
          migrationRulesApplied: ['legacy_nulls_normalized', 'schema_defaults_applied'],
        })
      ).toBe(false);
    });

    it('flags critical fallback repair rules', () => {
      expect(
        hasCriticalLegacyRepairSignal({
          compatibilityIntensity: 'high',
          migrationRulesApplied: ['salvage_patient_fallback_applied'],
        })
      ).toBe(true);
    });

    it('detects critical source compatibility repairs', () => {
      expect(
        hasCriticalLegacyRepairSignal({
          sourceCompatibilityIntensity: 'high',
          sourceMigrationRulesApplied: ['salvage_patient_fallback_applied'],
        })
      ).toBe(true);
    });
  });

  describe('resolveStaleDayEditDecision', () => {
    it('allows editing the clinical today', () => {
      expect(
        resolveStaleDayEditDecision({
          currentDateString: '2026-06-29',
          clinicalToday: '2026-06-29',
          alreadyConfirmed: false,
        })
      ).toBe('allowed');
    });

    it('requires confirmation for a previous day not yet confirmed', () => {
      expect(
        resolveStaleDayEditDecision({
          currentDateString: '2026-06-28',
          clinicalToday: '2026-06-29',
          alreadyConfirmed: false,
        })
      ).toBe('requires-confirmation');
    });

    it('allows a previous day once it has been confirmed (one prompt per day)', () => {
      expect(
        resolveStaleDayEditDecision({
          currentDateString: '2026-06-28',
          clinicalToday: '2026-06-29',
          alreadyConfirmed: true,
        })
      ).toBe('allowed');
    });
  });

  describe('examRequestController', () => {
    it('builds the open state with normalized insurance', () => {
      const result = buildExamRequestOpenState('Fonasa b');

      expect(result.selectedExams.size).toBe(0);
      expect(result.procedencia).toBe('Hospitalización');
      expect(result.prevision).toBe('FONASA B');
    });

    it('falls back to FONASA when insurance is missing', () => {
      expect(resolveExamRequestPrevision()).toBe('FONASA');
      expect(resolveExamRequestPrevision('   ')).toBe('FONASA');
    });

    it('toggles selection in a copy-safe way', () => {
      const initial = new Set(['HEMOGRAMA']);

      const added = toggleExamRequestSelection(initial, 'GLICEMIA');
      const removed = toggleExamRequestSelection(added, 'HEMOGRAMA');

      expect(initial.has('GLICEMIA')).toBe(false);
      expect(added.has('HEMOGRAMA')).toBe(true);
      expect(added.has('GLICEMIA')).toBe(true);
      expect(removed.has('HEMOGRAMA')).toBe(false);
      expect(removed.size).toBe(1);
    });
  });
});

describe('minsalStatsPresentationController', () => {
  const buildStats = (overrides: Partial<MinsalStatistics> = {}): MinsalStatistics => ({
    periodStart: '2026-03-01',
    periodEnd: '2026-03-31',
    totalDays: 31,
    calendarDays: 31,
    diasCamaDisponibles: 558,
    diasCamaOcupados: 390,
    tasaOcupacion: 69.9,
    promedioDiasEstada: 4.2,
    egresosTotal: 40,
    egresosVivos: 36,
    egresosFallecidos: 2,
    egresosTraslados: 2,
    mortalidadHospitalaria: 5,
    indiceRotacion: 2.1,
    pacientesActuales: 13,
    camasOcupadas: 13,
    camasBloqueadas: 0,
    camasDisponibles: 18,
    camasLibres: 5,
    tasaOcupacionActual: 72.2,
    porEspecialidad: [],
    ...overrides,
  });

  describe('resolveDisplayedMinsalStats', () => {
    it('prefers local stats when both local and remote are available', () => {
      const localStats = buildStats({ tasaOcupacion: 69.9 });
      const remoteStats = buildStats({ tasaOcupacion: 30.1 });

      const resolved = resolveDisplayedMinsalStats({ localStats, remoteStats });

      expect(resolved?.tasaOcupacion).toBe(69.9);
    });

    it('falls back to remote stats when local stats are unavailable', () => {
      const remoteStats = buildStats({ tasaOcupacion: 30.1 });

      const resolved = resolveDisplayedMinsalStats({ localStats: null, remoteStats });

      expect(resolved?.tasaOcupacion).toBe(30.1);
    });

    it('returns null when neither source is available', () => {
      const resolved = resolveDisplayedMinsalStats({ localStats: null, remoteStats: null });

      expect(resolved).toBeNull();
    });
  });
});

describe('persistenceFeedbackController', () => {
  describe('persistenceFeedbackController', () => {
    it('returns only success notification for clean day creation', () => {
      expect(
        buildCreateDayNotifications({
          sourceDate: '2026-03-03',
          outcome: 'clean',
          hasCriticalLegacyRepair: false,
        })
      ).toEqual([
        {
          channel: 'success',
          title: 'Día creado',
          message: 'Copiado desde 2026-03-03',
        },
      ]);
    });

    it('adds warning only for critical repaired day creation', () => {
      expect(
        buildCreateDayNotifications({
          sourceDate: '2026-03-03',
          outcome: 'repaired',
          hasCriticalLegacyRepair: true,
        })
      ).toHaveLength(2);
    });

    it('warns only for critically repaired patient copies', () => {
      expect(
        buildCopyPatientNotifications({
          outcome: 'clean',
          hasCriticalLegacyRepair: true,
        })
      ).toEqual([]);

      expect(
        buildCopyPatientNotifications({
          outcome: 'repaired',
          hasCriticalLegacyRepair: true,
        })
      ).toEqual([
        {
          channel: 'warning',
          title: 'Se corrigieron datos heredados',
          message:
            'La copia se realizó correctamente, pero se repararon datos antiguos del paciente.',
        },
      ]);
    });

    it('resolves create-day failure notice from the first issue', () => {
      expect(resolveCreateDayFailureNotice([{ message: 'fallo visible' }])).toEqual({
        channel: 'warning',
        title: 'No se pudo crear el día',
        message: 'fallo visible',
      });
    });
  });
});

describe('previousDailyRecordPrefetch', () => {
  const originalTimezone = process.env.TZ;
  afterEach(() => {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  });

  const dates: [string, string][] = Array.from({ length: 730 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 0, 1 + index));
    const previous = new Date(Date.UTC(2026, 0, index));
    return [date.toISOString().slice(0, 10), previous.toISOString().slice(0, 10)];
  });
  dates.unshift(['2026-11-12', '2026-11-11'], ['2025-01-08', '2025-01-07']);
  dates.push(['2028-02-29', '2028-02-28'], ['2028-03-01', '2028-02-29']);

  describe.each([
    'UTC',
    'America/Santiago',
    'Pacific/Easter',
    'Pacific/Auckland',
    'Pacific/Pago_Pago',
    'Pacific/Kiritimati',
  ])('previous census prefetch in %s', timezone => {
    it('reads and caches the immediately preceding calendar day throughout 2026 and 2027', async () => {
      process.env.TZ = timezone;
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const getForDateWithMeta = vi.fn(async (date: string) =>
        createDailyRecordReadResult(date, DataFactory.createMockDailyRecord(date), 'indexeddb')
      );
      try {
        for (const [date, previous] of dates) {
          await prefetchPreviousDailyRecord(queryClient, { getForDateWithMeta }, date);
          expect(getForDateWithMeta, `${timezone}: ${date}`).toHaveBeenLastCalledWith(
            previous,
            true
          );
          expect(queryClient.getQueryData(getDailyRecordQueryKey(previous))).toMatchObject({
            record: { date: previous },
          });
          queryClient.clear();
        }
      } finally {
        queryClient.clear();
      }
    });
  });
});
