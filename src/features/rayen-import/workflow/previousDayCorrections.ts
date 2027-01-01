import { isOccupiedCensusPatient as isOccupied } from '../domain/censusReconciliationPredicates';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { PatientData } from '@/types/domain/patient';

/**
 * Plans and files reviewed corrections on their official historical day.
 * Reads authoritative records, preserves existing outcomes and nurse/admin editing limits,
 * Applies verified night admissions after ordinary sync confirmation; other corrections need acknowledgment.
 */
import { assertPreviousCensusDate, RayenPlanningStop } from '../domain/rayenPlanningStop';
import { planPreviousDayEdits } from '../domain/planPreviousDayEdits';
import {
  buildHistoricalAdmissionPatch,
  buildHistoricalAdmissionDiagnosisPatch,
} from './historicalAdmissionPatch';
import { applyCrossDayDiff, type CrossDayEntry } from '../domain/applyCrossDayDiff';
import { reportEgresoEntry, reportEgresoPatient } from '../mapping/reportEgresoMapping';
import { recordedOutcomeEpisodeId } from '../domain/censusDischargeHistory';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type {
  CensusImportDiff,
  PreviousDayEdit,
  DischargeEntry,
} from '../contracts/censusImportDiff';
import type { ReportEgreso } from '../contracts/egresoReport';
import { normalizeMovementBedConsistency } from '@/services/repositories/clinicalMovementBedConsistencyPolicy';
import {
  isHistoricalPatchOnlyQueued,
  persistHistoricalOccupancyCorrection,
} from './historicalCorrectionPersistence';
import {
  applyHistoricalAdmissions,
  confirmedPreviousDayAdmissionsByDay,
  planPreviousDayAdmissionEdits,
  previousDayAdmissionDays,
} from './previousDayAdmissionCorrections';
import {
  documentKeyBeforeLetterRule,
  isSameDocumentBeforeLetterRule,
  normalizeRut,
} from '@/utils/rutUtils';
import { canWriteCensusDay } from '@/shared/access/censusDayWriteAccessPolicy';

export { verifyPreviousDayAdmissionPlacements } from './previousDayAdmissionEvidence';

export interface CrossDayCorrectionResult {
  confirmed: number;
  durablyQueued: number;
  /** Ingresos históricos omitidos por condición de dominio (ver planificación). */
  omitted: Array<{ day: string; patientName: string; reason: string }>;
}

/** Exact episodes never deduplicate by a shared maternal RUN; legacy rows still use RUN. */
const findRecordedEgreso = (
  record: DailyRecord | null | undefined,
  rut: string,
  encounterId?: string
) => {
  const norm = documentKeyBeforeLetterRule(rut);
  if (!record || (!norm && !encounterId)) return undefined;
  const episode = encounterId?.trim();
  const movements = [...record.discharges, ...record.transfers, ...record.cma];
  return movements.find(
    movement =>
      !movement.deletedAt &&
      (episode
        ? recordedOutcomeEpisodeId(movement) === episode
        : documentKeyBeforeLetterRule(movement.rut) === norm)
  );
};

/** Planned corrections and exact outcomes already filed on their official day. */
export interface PreviousDayPlan {
  edits: PreviousDayEdit[];
  reportEgresos: ReportEgreso[];
  recordedDischarges?: Array<
    Pick<DischargeEntry, 'bedId' | 'encounterId' | 'correctedDay' | 'status'>
  >;
}

const previousDays = (diff: CensusImportDiff, censusDay: string): string[] => [
  ...new Set(
    [
      ...[
        ...diff.discharges,
        ...(diff.reportEgresos ?? []),
        ...(diff.maternalDischargeReviews ?? []).map(review => review.maternalDischarge),
      ].map(entry => entry.correctedDay),
      ...previousDayAdmissionDays(diff, censusDay),
    ].filter((day): day is string => !!day && day < censusDay)
  ),
];

export const computePreviousDayEdits = async (
  port: Pick<DailyRecordRepositoryPort, 'getAuthoritativeForDate' | 'getLocalForDateWithMeta'>,
  diff: CensusImportDiff,
  censusDay: string,
  isAdmin: boolean
): Promise<PreviousDayPlan> => {
  const reportEgresos = diff.reportEgresos ?? [];
  const days = previousDays(diff, censusDay);
  if (days.length === 0) return { edits: [], reportEgresos };
  const records = new Map<string, DailyRecord | null>();
  const pendingLocalRecords = new Map<string, DailyRecord>();
  await Promise.all(
    days.map(async day => {
      const [authoritative, local] = await Promise.all([
        port.getAuthoritativeForDate(day),
        port.getLocalForDateWithMeta(day).catch(() => port.getLocalForDateWithMeta(day)),
      ]);
      if (local.writeState === 'failed' || local.writeState === 'conflict') {
        throw new RayenPlanningStop(
          `El censo del ${day} tiene cambios locales que no pudieron guardarse. Resuélvelos antes de sincronizar con Eloísa.`
        );
      }
      assertPreviousCensusDate(day, authoritative);
      if (local.hasPendingWrites) assertPreviousCensusDate(day, local.record);
      records.set(day, authoritative);
      if (local.hasPendingWrites && local.record) pendingLocalRecords.set(day, local.record);
    })
  );
  const alreadyDischarged = (day: string, rut: string, encounterId?: string): boolean =>
    Boolean(
      findRecordedEgreso(records.get(day), rut, encounterId) ||
      findRecordedEgreso(pendingLocalRecords.get(day), rut, encounterId)
    );
  const hasOccupiedCopy = (day: string, rut: string, encounterId?: string): boolean =>
    Object.values(records.get(day)?.beds ?? {})
      .flatMap(patient => [patient, patient.clinicalCrib])
      .some(
        patient =>
          Boolean(patient?.patientName) &&
          (encounterId
            ? patient?.clinicalEpisodeId === encounterId
            : Boolean(normalizeRut(rut)) && isSameDocumentBeforeLetterRule(patient?.rut, rut))
      );

  const dischargeEdits = planPreviousDayEdits(diff, censusDay, {
    recordExists: day => !!records.get(day),
    isSigned: day => Boolean(records.get(day)?.medicalSignature),
    withinEditingWindow: day => canWriteCensusDay(day, isAdmin),
    alreadyDischarged: (day, rut, encounterId) => {
      if (!alreadyDischarged(day, rut, encounterId)) return false;
      // A filed movement with an occupied copy is still a historical correction: leaving both
      // violates census authority and blocks unrelated CUDYR batches for this day.
      return !hasOccupiedCopy(day, rut, encounterId);
    },
  });
  const admissionEdits = planPreviousDayAdmissionEdits(
    diff,
    censusDay,
    records,
    isAdmin,
    canWriteCensusDay
  );
  const edits = [...dischargeEdits, ...admissionEdits].sort(
    (left, right) => left.day.localeCompare(right.day) || left.reason.localeCompare(right.reason)
  );

  // Drop a report egreso whose real (earlier) island day already holds it — the preview must not
  // list an egreso that is already consigned there ("falta el egreso de X" would be wrong).
  const cleanedReportEgresos = reportEgresos.filter(
    egreso =>
      !(
        egreso.correctedDay &&
        egreso.correctedDay < censusDay &&
        alreadyDischarged(egreso.correctedDay, egreso.run, egreso.encounterId) &&
        !hasOccupiedCopy(egreso.correctedDay, egreso.run, egreso.encounterId)
      )
  );

  const recordedDischarges = [
    ...diff.discharges,
    ...(diff.maternalDischargeReviews ?? []).map(review => review.maternalDischarge),
  ].flatMap(entry => {
    const recorded =
      entry.correctedDay && entry.correctedDay < censusDay
        ? findRecordedEgreso(records.get(entry.correctedDay), entry.rut, entry.encounterId)
        : undefined;
    return recorded
      ? [
          {
            bedId: entry.bedId,
            encounterId: entry.encounterId,
            correctedDay: entry.correctedDay,
            status:
              entry.encounterId && 'status' in recorded && recorded.status === 'Fallecido'
                ? ('Fallecido' as const)
                : entry.status,
          },
        ]
      : [];
  });
  return {
    edits,
    reportEgresos: cleanedReportEgresos,
    ...(recordedDischarges.length ? { recordedDischarges } : {}),
  };
};

export const fileCrossDayCorrections = async (
  port: DailyRecordRepositoryPort,
  baseRecord: DailyRecord,
  diff: CensusImportDiff,
  censusDay: string,
  isAdmin: boolean,
  makeId: () => string,
  provenance: { actor?: string; syncRunId: string },
  session = guardAuthoringSession()
): Promise<CrossDayCorrectionResult> => {
  const previousDayEdits = diff.previousDayEdits ?? [];
  const confirmedDischargeDays = new Set(
    previousDayEdits
      .filter(
        edit =>
          edit.reason === 'discharge-day-correction' &&
          edit.recordExists &&
          edit.withinEditingWindow &&
          !edit.isSigned
      )
      .map(edit => edit.day)
  );
  const byDay = new Map<string, CrossDayEntry[]>();
  const add = (
    day: string | undefined,
    entry: DischargeEntry,
    patient: PatientData | undefined,
    isNested = false
  ): void => {
    // isOccupied (not just `patient != null`): mirror the primary discharge loop so a blocked or
    // nameless bed is never filed to the historical day with garbage data.
    if (
      !day ||
      day >= censusDay ||
      !confirmedDischargeDays.has(day) ||
      !canWriteCensusDay(day, isAdmin) ||
      !isOccupied(patient)
    )
      return;
    const list = byDay.get(day) ?? [];
    list.push({ entry, patient, isNested });
    byDay.set(day, list);
  };
  // Bed-occupying discharges: the patient snapshot comes from today's bed.
  for (const entry of diff.discharges) add(entry.correctedDay, entry, baseRecord.beds[entry.bedId]);
  // Report egresos (unknown RUN, never in a bed): synthesize the entry + patient from the report row.
  for (const egreso of diff.reportEgresos ?? []) {
    add(
      egreso.correctedDay,
      reportEgresoEntry(egreso),
      reportEgresoPatient(egreso),
      egreso.fromClinicalCrib === true
    );
  }
  const admissionsByDay = confirmedPreviousDayAdmissionsByDay(
    diff,
    censusDay,
    isAdmin,
    canWriteCensusDay
  );
  const affectedDays = new Set([...byDay.keys(), ...admissionsByDay.keys()]);
  const records = new Map<string, DailyRecord>();
  await Promise.all(
    [...affectedDays].map(async day => {
      // Use the same authority as planning. A merged local read can already contain
      // an unconfirmed admission and incorrectly turn the remote correction into a no-op.
      const record = await port.getAuthoritativeForDate(day);
      assertPreviousCensusDate(day, record);
      if (record) records.set(day, record);
    })
  );

  session.check();
  // Validate every target before the first write. This avoids partially filing an earlier day and
  // only then discovering that another affected record was signed after the preview.
  for (const [day, record] of records) {
    if (record.medicalSignature) {
      throw new Error(
        `No se modificó el censo del ${day}: el registro fue firmado después de la revisión.`
      );
    }
  }

  const preparedCorrections = [];
  const omitted: CrossDayCorrectionResult['omitted'] = [];
  for (const day of affectedDays) {
    const record = records.get(day);
    if (!record) continue;
    const movementResult = applyCrossDayDiff(record, byDay.get(day) ?? [], {
      idFactory: makeId,
      actor: provenance.actor,
      syncRunId: provenance.syncRunId,
    });
    const admissionResult = applyHistoricalAdmissions(
      movementResult.record,
      admissionsByDay.get(day) ?? []
    );
    const occupancy = normalizeMovementBedConsistency(admissionResult.record);
    const atomicRecord = Object.keys(occupancy.patches).length ? occupancy.record : undefined;
    omitted.push(...admissionResult.omitted.map(entry => ({ day, ...entry })));
    if (movementResult.applied === 0 && admissionResult.applied === 0 && !atomicRecord) continue;
    // La separación clínico/estructural del servidor rechaza un patch que
    // mezcla el árbol de camas con otros campos («La edición mezcla cambios de
    // cama con otros campos…»), así que cada día se corrige con hasta dos
    // escrituras PURAS e idempotentes: primero los movimientos (arrays que se
    // unen por id) y luego las camas de ingresos históricos. El patch mixto
    // anterior fallaba en TODAS las corridas y dejaba el run marcado
    // «requiere una nueva captura».
    const patches = [];
    if (movementResult.applied > 0) {
      patches.push({
        discharges: admissionResult.record.discharges,
        transfers: admissionResult.record.transfers,
        cma: admissionResult.record.cma,
      });
    }
    if (admissionResult.applied > 0) {
      patches.push(buildHistoricalAdmissionPatch(movementResult.record, admissionResult.record));
    }
    const diagnosisPatch = buildHistoricalAdmissionDiagnosisPatch(
      movementResult.record,
      admissionResult.record
    );
    preparedCorrections.push({
      day,
      record,
      patches,
      diagnosisPatch,
      admittedRecord: admissionResult.record,
      atomicRecord,
    });
  }

  const result: CrossDayCorrectionResult = { confirmed: 0, durablyQueued: 0, omitted };
  for (const correction of preparedCorrections) {
    if (correction.atomicRecord) {
      session.check();
      await persistHistoricalOccupancyCorrection(
        port,
        correction.record,
        correction.atomicRecord,
        session.session
      );
      result.confirmed += 1;
      continue;
    }
    let onlyQueued = false;
    for (const patch of correction.patches) {
      session.check();
      const queued = isHistoricalPatchOnlyQueued(
        await port.updatePartial(correction.day, patch, {
          authoringSession: session.session,
          baseRecord: correction.record,
        })
      );
      if (queued) onlyQueued = true;
    }
    if (!onlyQueued && Object.keys(correction.diagnosisPatch).length > 0) {
      // Each authority phase reads its own fresh base and preserves concurrent values.
      for (const nested of [false, true]) {
        const paths = Object.keys(correction.diagnosisPatch).filter(
          path => path.includes('.clinicalCrib.') === nested
        );
        if (!paths.length) continue;
        session.check();
        const confirmedRecord = await port.getAuthoritativeForDate(correction.day);
        session.check();
        assertPreviousCensusDate(correction.day, confirmedRecord);
        if (!confirmedRecord)
          throw new Error('No se confirmó el ingreso histórico antes de copiar el diagnóstico.');
        const missingPatch: typeof correction.diagnosisPatch = {};
        for (const path of paths) {
          const [, bedId, field] = path.split('.');
          if (!bedId) {
            throw new Error(
              'El paciente del ingreso histórico cambió antes de copiar el diagnóstico.'
            );
          }
          const expected =
            field === 'clinicalCrib'
              ? correction.admittedRecord.beds[bedId]?.clinicalCrib
              : correction.admittedRecord.beds[bedId];
          const actual =
            field === 'clinicalCrib'
              ? confirmedRecord.beds[bedId]?.clinicalCrib
              : confirmedRecord.beds[bedId];
          if (
            !expected ||
            !actual ||
            !actual.patientName ||
            (expected.clinicalEpisodeId
              ? actual.clinicalEpisodeId !== expected.clinicalEpisodeId
              : !normalizeRut(expected.rut) ||
                !isSameDocumentBeforeLetterRule(actual.rut, expected.rut))
          ) {
            throw new Error(
              'El paciente del ingreso histórico cambió antes de copiar el diagnóstico.'
            );
          }
          const diagnosisField = path.split('.').at(-1) as keyof PatientData;
          const currentValue = actual[diagnosisField];
          if (typeof currentValue !== 'string' || !currentValue.trim())
            missingPatch[path] = correction.diagnosisPatch[path];
        }
        const patch = missingPatch;
        if (!Object.keys(patch).length) continue;
        const queued = isHistoricalPatchOnlyQueued(
          await port.updatePartial(correction.day, patch, {
            authoringSession: session.session,
            baseRecord: confirmedRecord,
          })
        );
        if (queued) onlyQueued = true;
      }
    }
    if (onlyQueued) result.durablyQueued += 1;
    else result.confirmed += 1;
  }
  return result;
};
