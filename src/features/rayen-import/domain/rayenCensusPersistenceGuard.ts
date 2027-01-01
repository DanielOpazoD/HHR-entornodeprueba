import { resolveRecordBaseRevision } from '@/services/storage/sync/syncTaskContractPolicy';
import {
  isDailyRecordWriteRejectedResult,
  toDailyRecordWriteError,
  type DailyRecordWriteResult,
} from '@/services/repositories/contracts/dailyRecordResults';
import type { CensusImportDiff, ConflictEntry } from '../contracts/censusImportDiff';
import { serverDecidedWrite } from '@/services/repositories/contracts/dailyRecordWriteIntent';
import type { DailyRecord } from '@/types/domain/dailyRecord';

export interface StructuralConflict {
  diagnostic?: ConflictEntry['diagnostic'];
  bedId: string | null;
  clinicalEpisodeId?: string;
  code?: ConflictEntry['code'];
  caseContext?: ConflictEntry['caseContext'];
  reason: string;
}

const episodeIdFromConflict = (conflict: ConflictEntry): string | undefined =>
  conflict.clinicalEpisodeId ??
  conflict.source?.encounterId ??
  conflict.blockedAdmission?.patient.clinicalEpisodeId ??
  conflict.blockedAdmission?.source?.encounterId ??
  conflict.blockedMove?.source.encounterId;

export const describeStructuralConflicts = (
  conflicts: readonly ConflictEntry[]
): StructuralConflict[] =>
  conflicts.map(conflict => ({
    bedId: conflict.bedId,
    clinicalEpisodeId: episodeIdFromConflict(conflict),
    code: conflict.code,
    ...(conflict.caseContext ? { caseContext: conflict.caseContext } : {}),
    reason: conflict.reason,
    diagnostic: {
      ...conflict.diagnostic,
      patientName: (conflict.patientName ?? conflict.caseContext?.patientName ?? '').slice(0, 240),
      document: (conflict.rut ?? conflict.source?.run ?? '').slice(0, 80),
      clinicalEpisodeId: (episodeIdFromConflict(conflict) ?? '').slice(0, 100),
      bedId: (
        conflict.bedId ??
        conflict.caseContext?.bedId ??
        conflict.diagnostic?.bedId ??
        ''
      ).slice(0, 80),
      detail: conflict.reason.slice(0, 1500),
    },
  }));

export const collectRecordClinicalEpisodeIds = (record: DailyRecord): string[] => {
  const episodes = new Set<string>();
  for (const patient of Object.values(record.beds)) {
    if (patient?.clinicalEpisodeId) episodes.add(patient.clinicalEpisodeId);
    if (patient?.clinicalCrib?.clinicalEpisodeId) {
      episodes.add(patient.clinicalCrib.clinicalEpisodeId);
    }
  }
  return [...episodes];
};

export const collectSafeClinicalEpisodeIds = (
  record: DailyRecord,
  conflicts: readonly StructuralConflict[],
  candidateEpisodeIds: readonly string[] = collectRecordClinicalEpisodeIds(record)
): string[] => {
  // A conflict without an episode or bed cannot be isolated safely. Keep the whole clinical stage
  // blocked instead of guessing which patients are unaffected.
  if (conflicts.some(conflict => !conflict.clinicalEpisodeId && !conflict.bedId)) return [];
  const blockedEpisodes = new Set(
    conflicts.flatMap(conflict => (conflict.clinicalEpisodeId ? [conflict.clinicalEpisodeId] : []))
  );
  const blockedBeds = new Set(
    conflicts.flatMap(conflict => (conflict.bedId ? [conflict.bedId] : []))
  );
  for (const bedId of blockedBeds) {
    const patient = record.beds[bedId];
    if (patient?.clinicalEpisodeId) blockedEpisodes.add(patient.clinicalEpisodeId);
    if (patient?.clinicalCrib?.clinicalEpisodeId) {
      blockedEpisodes.add(patient.clinicalCrib.clinicalEpisodeId);
    }
  }
  return candidateEpisodeIds.filter(episodeId => !blockedEpisodes.has(episodeId));
};

export interface RayenCensusPersistencePayload {
  record: DailyRecord;
  result: DailyRecordWriteResult | null;
}

const CONFIRMED_RAYEN_CENSUS_HANDOFF = Symbol('confirmed-rayen-census-handoff');

/**
 * In-memory proof that persistence accepted this exact structural census for a Rayen run.
 * The private symbol prevents a merely locally stamped DailyRecord from impersonating the
 * authoritative handoff and bypassing the compatibility revalidation read.
 */
export interface ConfirmedRayenCensusHandoff {
  readonly record: DailyRecord;
  readonly runId: string;
  readonly selectedDate: string;
  readonly clinicalDay: string;
  readonly acceptedRevision: string;
  /** Only an exact server receipt may supply the clinical transaction's first CAS base. */
  readonly serverRevision?: number;
  readonly safeClinicalEpisodeIds: readonly string[];
  readonly isolatedConflicts: readonly StructuralConflict[];
  readonly snapshotComplete?: boolean;
  readonly movementChecks?: { bedId: string; encounterId: string; reportedBedId?: string }[];
  /** Optional D-1 backfills omitted because the historical bed could not be proven. */
  readonly deferredHistoricalAdmissionBedIds?: readonly string[];
  /** The selected-day census won its CAS, but one or more cross-day corrections still need retry. */
  readonly historicalCorrectionsPending?: true;
  /** The selected day is confirmed, but cross-day evidence must be captured again. */
  readonly historicalCorrectionsRequireFreshCapture?: true;
  readonly [CONFIRMED_RAYEN_CENSUS_HANDOFF]: true;
}

export type StructuralStageResult =
  | { status: 'confirmed'; handoff: ConfirmedRayenCensusHandoff }
  | {
      status: 'confirmed_with_conflicts';
      handoff: ConfirmedRayenCensusHandoff;
      conflicts: readonly StructuralConflict[];
    }
  | { status: 'blocked'; reasons: readonly StructuralConflict[] };

export const isConfirmedRayenCensusHandoff = (
  value: DailyRecord | ConfirmedRayenCensusHandoff
): value is ConfirmedRayenCensusHandoff =>
  (value as Partial<ConfirmedRayenCensusHandoff>)[CONFIRMED_RAYEN_CENSUS_HANDOFF] === true;

/** Carries resumable cross-day work into the persisted terminal audit of the same run. */
export const markRayenHistoricalCorrectionsPending = (
  handoff: ConfirmedRayenCensusHandoff
): ConfirmedRayenCensusHandoff => ({
  ...handoff,
  historicalCorrectionsPending: true,
  [CONFIRMED_RAYEN_CENSUS_HANDOFF]: true,
});

/** Preserves the confirmed selected-day census while surfacing non-durable cross-day work. */
export const markRayenHistoricalCorrectionsRequireFreshCapture = (
  handoff: ConfirmedRayenCensusHandoff
): ConfirmedRayenCensusHandoff => ({
  ...handoff,
  historicalCorrectionsRequireFreshCapture: true,
  [CONFIRMED_RAYEN_CENSUS_HANDOFF]: true,
});

export const applyRayenHistoricalCorrectionState = (
  handoff: ConfirmedRayenCensusHandoff,
  state: { pending: boolean; requiresFreshCapture: boolean }
): ConfirmedRayenCensusHandoff =>
  state.requiresFreshCapture
    ? markRayenHistoricalCorrectionsRequireFreshCapture(handoff)
    : state.pending
      ? markRayenHistoricalCorrectionsPending(handoff)
      : handoff;

/**
 * Whether this structural census is the day's settled state: confirmed by the server, or stored
 * here with no server to send it to. A queued, merged or held write is safe for eventual
 * recovery, but its remote structure can still be stale.
 */
export const isRayenCensusWriteSettled = (result: DailyRecordWriteResult): boolean => {
  return (
    (result.state === 'confirmed' && result.localCopy === 'current') ||
    (result.state === 'local' && result.cause === 'stored')
  );
};

/**
 * Clinical enrichment must start only after the structural census write is settled: applying
 * patient patches over a structure the server may not hold yet could target the previous beds.
 */
export const assertRayenCensusPersistenceConfirmed = (
  payload: RayenCensusPersistencePayload
): void => {
  const { result } = payload;
  if (!result) {
    throw new Error(
      'El guardado del censo todavía no está confirmado. La información clínica no se aplicó; actualiza la página y vuelve a sincronizar.'
    );
  }

  // Un rechazo por versión viaja como ConcurrencyError (toDailyRecordWriteError): el lazo de
  // replan de confirmRayenImport lo reconoce y reintenta sobre el registro fresco. Verificado en
  // vivo (31-08): el CAS rechazado llegaba como Error genérico, la corrida moría con 0 reintentos
  // y la escritura encolada del evento de fallo chocaba con la SIGUIENTE corrida.
  if (isDailyRecordWriteRejectedResult(result)) {
    throw toDailyRecordWriteError(result, 'No fue posible guardar la estructura del censo.');
  }

  if (!isRayenCensusWriteSettled(result)) {
    throw toDailyRecordWriteError(
      result,
      'El censo quedó guardado localmente y está pendiente de confirmación en la nube. La información clínica no se aplicó; vuelve a sincronizar cuando termine el guardado.'
    );
  }
};

/**
 * Returns the exact structural census accepted for this synchronization run.
 * The handoff is intentionally strict: clinical enrichment must never continue with a record
 * from another day or run, even when the persistence result itself was clean.
 */
export const resolveConfirmedRayenCensusHandoff = (
  payload: RayenCensusPersistencePayload,
  expected: {
    date: string;
    clinicalDay?: string;
    runId: string;
    /** Inicio de ESTA corrida: decide si otra corrida sellada es más reciente (gana) o más antigua. */
    startedAt?: string;
    diff?: Pick<
      CensusImportDiff,
      | 'conflicts'
      | 'deferredHistoricalAdmissionBedIds'
      | 'snapshotComplete'
      | 'invalidClinicalEpisodeIds'
    > &
      Partial<Pick<CensusImportDiff, 'pendingAdministrativeDischarges' | 'reviewedBedDifferences'>>;
  }
): ConfirmedRayenCensusHandoff => {
  assertRayenCensusPersistenceConfirmed(payload);
  const { record, result } = payload;
  if (result?.date !== expected.date || record.date !== expected.date) {
    throw new Error(
      'El guardado del censo no confirmó la versión de esta sincronización. La información clínica quedó pendiente y puede reintentarse sin volver a importar pacientes.'
    );
  }
  const appliedEvent = record.rayenSyncHistory?.find(event => event.id === expected.runId);
  if (
    record.rayenSync?.runId !== expected.runId ||
    (appliedEvent?.status !== 'applied' &&
      !(record.rayenSync.status === 'applied' && appliedEvent?.status === 'failed'))
  ) {
    // El guardado se aceptó pero el servidor no conserva el sello de ESTA
    // corrida: otra escritura (otra pestaña o usuario sincronizando o
    // guardando el mismo día) se adelantó entre el commit y la relectura.
    // Visto en vivo (02-09): dos pestañas de HHR sobre el mismo censo; la
    // corrida moría como «No se pudo aplicar el censo» genérico y con 0
    // reintentos.
    const winner = record.rayenSync?.runId
      ? record.rayenSyncHistory?.find(event => event.id === record.rayenSync?.runId)
      : undefined;
    if (
      winner &&
      winner.id !== expected.runId &&
      winner.status === 'applied' &&
      (!expected.startedAt || winner.startedAt >= expected.startedAt)
    ) {
      // Otra corrida MÁS RECIENTE ya confirmó el censo: reintentar la pisaría
      // (el puntero `rayenSync` volvería a ESTA corrida y su fase clínica
      // quedaría superada). Esta corrida cede sin reintento.
      const superseded = new Error(
        'Otra sincronización más reciente ya confirmó este censo desde otra pestaña o usuario. Esta corrida no continúa: revisa el historial y, si hace falta, sincroniza de nuevo.'
      );
      superseded.name = 'RayenRunSupersededError';
      throw superseded;
    }
    // Sello ausente (o de una corrida más antigua): con nombre ConcurrencyError
    // el lazo de replan recarga el censo y reintenta (acotado); si se agota,
    // queda archivado como conflicto (`apply_conflict`), que es lo que fue.
    const overtaken = new Error(
      'Otra escritura cambió el censo mientras se confirmaba esta sincronización (el sello de la corrida no quedó en el servidor).'
    );
    overtaken.name = 'ConcurrencyError';
    throw overtaken;
  }
  const missing =
    expected.diff?.snapshotComplete === true
      ? expected.diff.pendingAdministrativeDischarges?.flatMap(({ signal, bedId, encounterId }) =>
          signal === 'missing-from-ficha' && encounterId ? [{ bedId, encounterId }] : []
        )
      : [];
  const movementChecks = [
    ...(expected.diff?.reviewedBedDifferences ?? []),
    ...(missing ?? []),
  ].filter(check => record.beds[check.bedId]?.clinicalEpisodeId === check.encounterId);
  const isolatedConflicts = describeStructuralConflicts(expected.diff?.conflicts ?? []);
  return {
    record,
    runId: expected.runId,
    selectedDate: expected.date,
    clinicalDay: expected.clinicalDay ?? expected.date,
    acceptedRevision: record.lastUpdated,
    ...(result.state === 'confirmed' && result.confirmedRecord === record
      ? { serverRevision: resolveRecordBaseRevision(record) }
      : {}),
    safeClinicalEpisodeIds: collectSafeClinicalEpisodeIds(record, isolatedConflicts).filter(
      episodeId => !expected.diff?.invalidClinicalEpisodeIds?.includes(episodeId)
    ),
    isolatedConflicts,
    ...(movementChecks.length ? { movementChecks } : {}),
    snapshotComplete: expected.diff?.snapshotComplete === true,
    ...(expected.diff?.deferredHistoricalAdmissionBedIds?.length
      ? {
          deferredHistoricalAdmissionBedIds: [
            ...new Set(expected.diff.deferredHistoricalAdmissionBedIds),
          ],
        }
      : {}),
    [CONFIRMED_RAYEN_CENSUS_HANDOFF]: true,
  };
};

export const resolveStructuralStageResult = (
  handoff: ConfirmedRayenCensusHandoff
): StructuralStageResult => {
  if (handoff.isolatedConflicts.length === 0) return { status: 'confirmed', handoff };
  if (handoff.safeClinicalEpisodeIds.length === 0) {
    return { status: 'blocked', reasons: handoff.isolatedConflicts };
  }
  return {
    status: 'confirmed_with_conflicts',
    handoff,
    conflicts: handoff.isolatedConflicts,
  };
};

/**
 * A whole-record Rayen save: the server decides before anything is stored, nothing is merged, and
 * the record it accepted comes back.
 */
export const rayenStructuralSaveOptions = {
  rayenStructuralWriteGuard: true,
  requireConfirmedRecord: true,
} as const;

/** The audit must be confirmed in its own run; it never queues behind the next capture. */
export const rayenCheckpointOptions = (baseRecord: DailyRecord) =>
  ({
    baseRecord,
    historyPolicy: 'skip',
    ...serverDecidedWrite.exactRevision(),
  }) as const;
