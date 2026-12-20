import type { DailyRecordAnalysisPort } from '@/application/ports/dailyRecordPort';
import {
  createApplicationFailed,
  createApplicationPartial,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';

import type { MasterPatient } from '@/types/domain/patientMaster';
import type { AuditPort } from '@/application/ports/auditPort';

export interface MigrationCounts {
  successes: number;
  unchanged?: number;
  errors: number;
}

export interface PatientMasterWritePort {
  bulkUpsertPatients: (
    patients: MasterPatient[],
    confirmedNames?: ReadonlySet<string>
  ) => Promise<MigrationCounts>;
}
import {
  buildPatientAnalysis,
  harmonizePatientConflictHistory,
  resolveUpdatedAnalysisAfterConflict,
  type AnalysisResult,
} from '@/features/admin/patient-flow/patientAnalysisSupport';

export type {
  AnalysisResult,
  Conflict,
} from '@/features/admin/patient-flow/patientAnalysisSupport';

interface AnalyzePatientsInput {
  dailyRecordRepository: Pick<DailyRecordAnalysisPort, 'getAvailableDates' | 'getForDate'>;
}

interface ResolvePatientConflictInput {
  analysis: AnalysisResult | null;
  rut: string;
  correctName: string;
  harmonizeHistory: boolean;
  dailyRecordRepository: DailyRecordAnalysisPort;
  auditPort: Pick<AuditPort, 'writeEvent'>;
  currentUserEmail: string;
}

interface MigratePatientsInput {
  analysis: AnalysisResult | null;
  patientMasterRepository: PatientMasterWritePort;
}

const createUnknownFailure = <T>(
  error: unknown,
  fallbackMessage: string
): ApplicationOutcome<T | null> =>
  createApplicationFailed(null, [
    {
      kind: 'unknown',
      message: error instanceof Error ? error.message : fallbackMessage,
    },
  ]);

export const executeAnalyzePatients = async (
  input: AnalyzePatientsInput
): Promise<ApplicationOutcome<AnalysisResult | null>> => {
  try {
    const analysis = await buildPatientAnalysis(input.dailyRecordRepository);
    return createApplicationSuccess(analysis);
  } catch (error) {
    return createUnknownFailure(error, 'No se pudo analizar pacientes.');
  }
};

export const executeResolvePatientConflict = async (
  input: ResolvePatientConflictInput
): Promise<ApplicationOutcome<AnalysisResult | null>> => {
  if (!input.analysis) {
    return createApplicationSuccess(null);
  }

  const conflict = input.analysis.conflicts.find(item => item.rut === input.rut);
  if (!conflict) {
    return createApplicationSuccess(input.analysis);
  }

  if (input.harmonizeHistory) {
    try {
      await harmonizePatientConflictHistory({ ...input, conflict });
    } catch (error) {
      return createUnknownFailure(error, 'No se pudo confirmar el historial.');
    }
  }

  return createApplicationSuccess(
    resolveUpdatedAnalysisAfterConflict({
      analysis: input.analysis,
      rut: input.rut,
      correctName: input.correctName,
    })
  );
};

export type MigrationResult = ApplicationOutcome<MigrationCounts | null>;

export const executeMigratePatients = async (
  input: MigratePatientsInput
): Promise<MigrationResult> => {
  if (!input.analysis || input.analysis.validPatients.length === 0) {
    return createApplicationSuccess(null);
  }

  const { validPatients, conflicts } = input.analysis;
  const pending = new Set(conflicts.map(c => c.rut));
  const ready = validPatients.filter(p => !pending.has(p.rut));
  const issues = [
    { kind: 'conflict' as const, message: 'Hay identidades pendientes de resolución.' },
  ];
  if (!ready.length) return createApplicationPartial({ successes: 0, errors: 0 }, issues);

  try {
    const result = await input.patientMasterRepository.bulkUpsertPatients(
      ready,
      input.analysis.confirmedNames
    );
    if (!result.errors && pending.size) return createApplicationPartial(result, issues);
    if (!result.errors) return createApplicationSuccess(result);
    const outcome =
      result.successes || result.unchanged ? createApplicationPartial : createApplicationFailed;
    return outcome(result, [
      { kind: 'unknown', message: 'No se pudieron sincronizar todos los pacientes.' },
    ]);
  } catch (error) {
    return createUnknownFailure(error, 'No se pudo migrar la base de pacientes.');
  }
};
