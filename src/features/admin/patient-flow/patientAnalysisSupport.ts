import type { DailyRecord } from '@/types/domain/dailyRecord';
import { normalizeMasterPatientRut } from '@/services/repositories/contracts/patientMasterContracts';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { updateHistoricalPatient } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecordAnalysisPort } from '@/application/ports/dailyRecordPort';
import type { AuditPort } from '@/application/ports/auditPort';
import type { MasterPatient } from '@/types/domain/patientMaster';
import {
  type Conflict,
  createAnalysisAccumulator,
  registerAdmissionPresence,
  registerExitEvent,
  closePatientsMissingFromCensus,
} from './patientAnalysisEngine';
import {
  getActiveDischarges,
  getActiveTransfers,
} from '@/domain/movements/movementTombstonePolicy';
import { isHistoricalWriteFrozenDate } from '@/shared/access/censusDayWriteAccessPolicy';
import { getTodayISO } from '@/utils/dateCoreUtils';

export interface AnalysisResult {
  totalRecords: number;
  uniquePatients: number;
  validPatients: MasterPatient[];
  conflicts: Conflict[];
  confirmedNames?: ReadonlySet<string>;
}

interface HarmonizeConflictHistoryInput {
  conflict: Conflict;
  dailyRecordRepository: DailyRecordAnalysisPort;
  auditPort: Pick<AuditPort, 'writeEvent'>;
  currentUserEmail: string;
  rut: string;
  correctName: string;
}

export type { Conflict } from './patientAnalysisEngine';

function* occupants(record: DailyRecord) {
  for (const [bedId, bed] of Object.entries(record.beds ?? {})) {
    if (!bed) continue;
    yield { bedId, patient: bed, crib: false };
    if (bed.clinicalCrib) yield { bedId, patient: bed.clinicalCrib, crib: true };
  }
}

export const buildPatientAnalysis = async (
  dailyRecordRepository: Pick<DailyRecordAnalysisPort, 'getAvailableDates' | 'getForDate'>,
  now: () => number = Date.now
): Promise<AnalysisResult> => {
  const author = guardAuthoringSession();
  const dates = await dailyRecordRepository.getAvailableDates();
  author.check();
  const accumulator = createAnalysisAccumulator();

  for (const date of [...dates].sort()) {
    const record = await dailyRecordRepository.getForDate(date);
    author.check();
    if (!record) throw new Error('No se pudo recuperar un día del historial.');

    const rutsInCensusToday = new Set<string>();
    const currentNow = now();
    for (const slot of occupants(record)) {
      const rut = registerAdmissionPresence({ accumulator, date, ...slot, now: currentNow });
      if (rut) rutsInCensusToday.add(rut);
    }
    for (const discharge of getActiveDischarges(record.discharges)) {
      registerExitEvent(accumulator, date, { kind: 'egreso', item: discharge }, currentNow);
    }

    for (const transfer of getActiveTransfers(record.transfers)) {
      registerExitEvent(accumulator, date, { kind: 'traslado', item: transfer }, currentNow);
    }

    closePatientsMissingFromCensus(accumulator, rutsInCensusToday);
  }

  return {
    totalRecords: dates.length,
    uniquePatients: accumulator.patientsMap.size,
    validPatients: Array.from(accumulator.patientsMap.values()),
    conflicts: Array.from(accumulator.namesByRut.values()).filter(
      history => history.options.length > 1
    ),
  };
};

export const harmonizePatientConflictHistory = async ({
  conflict,
  dailyRecordRepository,
  auditPort,
  currentUserEmail,
  rut,
  correctName,
}: HarmonizeConflictHistoryInput): Promise<void> => {
  const author = guardAuthoringSession();
  const todayISO = getTodayISO();
  for (const { date, bedId, crib, name, episode } of conflict.records) {
    author.check();
    if (isHistoricalWriteFrozenDate(date, todayISO)) {
      continue;
    }
    const record = await dailyRecordRepository.getAuthoritativeForDate(date);
    author.check();
    const bed = record?.beds[bedId];
    const patient = crib ? bed?.clinicalCrib : bed;
    if (
      !record?.lastUpdated ||
      record.date !== date ||
      !patient ||
      !patient.rut ||
      patient.clinicalEpisodeId !== episode ||
      normalizeMasterPatientRut(patient.rut) !== rut ||
      [...occupants(record)].some(
        slot =>
          (slot.bedId !== bedId || slot.crib !== !!crib) &&
          normalizeMasterPatientRut(slot.patient.rut) === rut
      )
    )
      throw new Error('La ocupación cambió. Vuelve a analizar el censo.');
    if (patient.patientName === correctName) continue;
    if (patient.patientName !== name)
      throw new Error('El nombre cambió. Vuelve a analizar el censo.');

    // Audit the attempt before writing. A refused audit is reported by auditCore.
    await auditPort
      .writeEvent(
        currentUserEmail,
        'PATIENT_HARMONIZED',
        'dailyRecord',
        date,
        {
          rut,
          correctName,
          previousName: patient.patientName,
          bedId,
          ...(crib && { crib }),
          automated: true,
        },
        rut,
        date
      )
      .catch(() => undefined);

    await updateHistoricalPatient(
      dailyRecordRepository,
      author,
      record,
      {
        [`beds.${bedId}${crib ? '.clinicalCrib' : ''}.patientName`]: correctName,
      } as DailyRecordPatch,
      'resolve'
    );
  }
};

export const resolveUpdatedAnalysisAfterConflict = ({
  analysis,
  rut,
  correctName,
  now = Date.now,
}: {
  analysis: AnalysisResult;
  rut: string;
  correctName: string;
  now?: () => number;
}): AnalysisResult => ({
  ...analysis,
  confirmedNames: new Set(analysis.confirmedNames).add(rut),
  validPatients: analysis.validPatients.map(patient =>
    patient.rut === rut ? { ...patient, fullName: correctName, updatedAt: now() } : patient
  ),
  conflicts: analysis.conflicts.filter(conflict => conflict.rut !== rut),
});
