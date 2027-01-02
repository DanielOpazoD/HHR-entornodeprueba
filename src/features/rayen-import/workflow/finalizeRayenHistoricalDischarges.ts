import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { PatientData } from '@/types/domain/patient';

import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { QueryClient } from '@tanstack/react-query';
import {
  buildConfirmedBedOccupantIdentity,
  buildConfirmedAssociatedCribIdentity,
  canRebaseIntentionalBedClear,
} from '@/hooks/controllers/intentionalBedClearController';
import { markDailyRecordRemoteConfirmed } from '@/hooks/controllers/dailyRecordFreshnessGateController';
import { setRemoteConfirmedDailyRecordQueryData } from '@/hooks/controllers/dailyRecordConfirmedCacheController';
import { runExclusiveDailyRecordWrite } from '@/services/repositories/dailyRecordWriteCoordinator';
import { serverDecidedWrite } from '@/services/repositories/contracts/dailyRecordWriteIntent';
import type { ConfirmedRayenCensusApplyResult } from './rayenCensusDiffApplication';
import { assertRayenCensusPersistenceConfirmed } from './rayenCensusPersistenceGuard';
import { matchesDischargeSubject } from '../domain/dischargeSubjectIdentity';
import { isWithinCrossDayLookback } from '../domain/planPreviousDayEdits';
import { recordedOutcomeMatchesDischarge } from '../domain/censusDischargeHistory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DischargeEntry } from '../contracts/censusImportDiff';

// Imported/copy-day records may contain an empty crib form. Only an identified
// occupant requires independent discharge evidence; the clear command still binds
// the exact empty form through its presence-only identity and version guard.
const hasCribOccupant = (crib: PatientData | undefined): boolean =>
  Boolean(
    crib && [crib.patientName, crib.rut, crib.clinicalEpisodeId].some(value => value?.trim())
  );

const conflict = () => {
  const error = new Error(
    'La cama o la sincronización cambió antes de confirmar el egreso histórico.'
  );
  error.name = 'ConcurrencyError';
  return error;
};

const hasConfirmedMovement = (record: DailyRecord, entry: DischargeEntry): boolean =>
  // A manually recorded transfer/CMA can already close this exact episode. Preserve
  // that authoritative outcome, just as cross-day planning and deduplication do.
  [...record.discharges, ...record.transfers, ...record.cma].some(movement =>
    recordedOutcomeMatchesDischarge(movement, entry)
  );

/** Finish only reviewed historical removals whose movement is now authoritative on its real day. */
export const finalizeRayenHistoricalDischarges = async (
  result: ConfirmedRayenCensusApplyResult,
  repository: Pick<DailyRecordRepositoryPort, 'getAuthoritativeForDate' | 'updatePartial'>,
  queryClient: QueryClient,
  clearHistoricalOccupants = false,
  session = guardAuthoringSession()
): Promise<ConfirmedRayenCensusApplyResult> => {
  const entries = result.deferredHistoricalDischarges ?? [];
  if (!entries.length) return result;
  return runExclusiveDailyRecordWrite(result.record.date, async dailyRecordWriteLease => {
    let confirmed = result.record;
    for (const entry of entries) {
      const day = entry.correctedDay;
      if (!isWithinCrossDayLookback(day, result.record.date)) throw conflict();
      const original = result.record.beds[entry.bedId];
      if (!original || !matchesDischargeSubject(original, entry)) throw conflict();
      const readHistory = async () => {
        session.check();
        const history = await repository.getAuthoritativeForDate(day);
        session.check();
        if (history && history.date !== day) throw conflict();
        if (!history || !hasConfirmedMovement(history, entry)) {
          throw new Error(
            'El egreso histórico aún no está confirmado; la cama se conserva para reintentar.'
          );
        }
        return history;
      };
      const expectedCribEpisode =
        entry.associatedClinicalCrib?.clinicalEpisodeId ??
        entry.independentClinicalCribOutcome?.clinicalEpisodeId;
      const independentCribDay = entry.independentClinicalCribOutcome?.correctedDay;
      const matchesCribMovement = (history: DailyRecord, crib: PatientData, episode: string) =>
        hasConfirmedMovement(history, {
          ...entry,
          encounterId: episode,
          expectedOccupant: { clinicalEpisodeId: episode, rut: crib.rut },
        });
      const cribConfirmed = async (history: DailyRecord, crib: PatientData | undefined) => {
        if (entry.promotedClinicalCrib) return true;
        if (!crib || !hasCribOccupant(crib)) return true;
        if (!expectedCribEpisode || crib.clinicalEpisodeId !== expectedCribEpisode) return false;
        if (matchesCribMovement(history, crib, expectedCribEpisode)) return true;
        if (
          isWithinCrossDayLookback(independentCribDay, result.record.date) &&
          independentCribDay !== history.date
        ) {
          session.check();
          const cribHistory = await repository.getAuthoritativeForDate(independentCribDay);
          session.check();
          if (cribHistory && cribHistory.date !== independentCribDay) throw conflict();
          return Boolean(
            cribHistory && matchesCribMovement(cribHistory, crib, expectedCribEpisode)
          );
        }
        return false;
      };
      // For an occupied crib retain the independent newborn check before and inside
      // the write turn. Otherwise the authoritative read inside the turn suffices.
      if (!clearHistoricalOccupants || hasCribOccupant(original.clinicalCrib)) {
        if (!(await cribConfirmed(await readHistory(), original.clinicalCrib))) {
          throw new Error('La cuna asociada requiere confirmar su propio egreso histórico.');
        }
      }
      if (clearHistoricalOccupants) {
        await runExclusiveDailyRecordWrite(day, async historicalLease => {
          const fresh = await readHistory();
          if (!(await cribConfirmed(fresh, original.clinicalCrib))) throw conflict();
          const occupied = Object.entries(fresh.beds).filter(
            ([, patient]) => patient.patientName && matchesDischargeSubject(patient, entry)
          );
          if (occupied.length > 1) throw conflict();
          const matched = occupied[0];
          if (!matched) return;
          if ((fresh as DailyRecord & { medicalSignature?: unknown }).medicalSignature) {
            throw new Error('El censo histórico fue firmado después de la revisión.');
          }
          const [bedId, patient] = matched;
          if (!(await cribConfirmed(fresh, patient.clinicalCrib))) throw conflict();
          const patch: DailyRecordPatch = {};
          patch[`beds.${bedId}`] = {
            ...EMPTY_PATIENT,
            bedId,
            bedMode: patient.bedMode,
            location: patient.location,
          };
          session.check();
          const write = await repository.updatePartial(fresh.date, patch, {
            authoringSession: session.session,
            baseRecord: fresh,
            ...serverDecidedWrite.bedClear({
              bedId,
              confirmedLastUpdated: fresh.lastUpdated,
              confirmedOccupant: buildConfirmedBedOccupantIdentity(patient),
              confirmedAssociatedCrib: patient.clinicalCrib
                ? buildConfirmedAssociatedCribIdentity(patient.clinicalCrib)
                : null,
            }),
            dailyRecordWriteLease: historicalLease,
          });
          session.check();
          assertRayenCensusPersistenceConfirmed({ record: fresh, result: write });
          if (
            !write.confirmedRecord ||
            write.confirmedRecord.date !== fresh.date ||
            write.confirmedRecord.beds[bedId]?.patientName ||
            write.confirmedRecord.beds[bedId]?.clinicalCrib ||
            !hasConfirmedMovement(write.confirmedRecord, entry) ||
            !(await cribConfirmed(write.confirmedRecord, original.clinicalCrib)) ||
            !(await cribConfirmed(write.confirmedRecord, patient.clinicalCrib))
          )
            throw conflict();
          await setRemoteConfirmedDailyRecordQueryData(
            queryClient,
            fresh.date,
            write.confirmedRecord,
            { stillCurrent: session.isCurrent }
          );
        });
      }
      session.check();
      const current = await repository.getAuthoritativeForDate(result.record.date);
      session.check();
      if (
        !current ||
        current.date !== result.record.date ||
        current.rayenSync?.runId !== result.confirmedHandoff.runId
      )
        throw conflict();
      const currentBed = current.beds[entry.bedId];
      if (!currentBed?.patientName && !currentBed?.clinicalCrib) {
        const reviewedEpisodeStillPresent = Object.values(current.beds).some(patient =>
          [patient, patient.clinicalCrib].some(
            occupant =>
              occupant?.patientName &&
              (matchesDischargeSubject(occupant, entry) ||
                (expectedCribEpisode && occupant.clinicalEpisodeId === expectedCribEpisode))
          )
        );
        if (reviewedEpisodeStillPresent) throw conflict();
        confirmed = current;
        continue; // An earlier attempt committed but its response was lost.
      }
      const intent = {
        bedId: entry.bedId,
        confirmedLastUpdated: current.lastUpdated,
        confirmedOccupant: buildConfirmedBedOccupantIdentity(original),
        confirmedAssociatedCrib: original.clinicalCrib
          ? buildConfirmedAssociatedCribIdentity(original.clinicalCrib)
          : null,
      };
      if (!canRebaseIntentionalBedClear(intent, current)) throw conflict();
      const patch: DailyRecordPatch = {};
      if (entry.promotedClinicalCrib) {
        if (entry.promotedClinicalCrib.targetBedId !== entry.bedId) {
          const targetSlot = current.beds[entry.promotedClinicalCrib.targetBedId];
          if (
            targetSlot?.isBlocked ||
            targetSlot?.patientName?.trim() ||
            targetSlot?.clinicalCrib?.patientName?.trim()
          ) {
            throw conflict();
          }
          patch[`beds.${entry.bedId}`] = {
            ...EMPTY_PATIENT,
            bedId: entry.bedId,
            bedMode: currentBed.bedMode,
            location: currentBed.location,
          };
        }
        patch[`beds.${entry.promotedClinicalCrib.targetBedId}`] =
          entry.promotedClinicalCrib.patient;
      } else {
        patch[`beds.${entry.bedId}`] = {
          ...EMPTY_PATIENT,
          bedId: entry.bedId,
          bedMode: currentBed.bedMode,
          location: currentBed.location,
        };
      }
      const write = await repository.updatePartial(current.date, patch, {
        authoringSession: session.session,
        baseRecord: current,
        ...serverDecidedWrite.bedClear(intent),
        dailyRecordWriteLease,
      });
      session.check();
      assertRayenCensusPersistenceConfirmed({ record: current, result: write });
      const promoted = entry.promotedClinicalCrib;
      const bedSettled = promoted
        ? write.confirmedRecord?.beds[promoted.targetBedId]?.clinicalEpisodeId ===
            promoted.patient.clinicalEpisodeId &&
          (promoted.targetBedId === entry.bedId ||
            (!write.confirmedRecord?.beds[entry.bedId]?.patientName &&
              !write.confirmedRecord?.beds[entry.bedId]?.clinicalCrib))
        : !write.confirmedRecord?.beds[entry.bedId]?.patientName &&
          !write.confirmedRecord?.beds[entry.bedId]?.clinicalCrib;
      if (
        !write.confirmedRecord ||
        write.confirmedRecord.date !== current.date ||
        write.confirmedRecord.rayenSync?.runId !== result.confirmedHandoff.runId ||
        !bedSettled
      )
        throw conflict();
      confirmed = write.confirmedRecord;
    }
    await setRemoteConfirmedDailyRecordQueryData(queryClient, confirmed.date, confirmed, {
      stillCurrent: session.isCurrent,
    });
    session.check();
    markDailyRecordRemoteConfirmed(confirmed.date, {
      source: 'write',
      remoteLastUpdated: confirmed.lastUpdated,
      previousRecord: result.record,
      confirmedRecord: confirmed,
    });
    // Keep the accepted episode allowlist: a concurrently admitted patient must not inherit this
    // run's clinical capture, and discharged episodes remain excluded after finalization.
    const handoff = {
      ...result.confirmedHandoff,
      record: confirmed,
      acceptedRevision: confirmed.lastUpdated,
    };
    return {
      ...result,
      record: confirmed,
      confirmedHandoff: handoff,
      structuralStage:
        result.structuralStage.status === 'blocked'
          ? result.structuralStage
          : { ...result.structuralStage, handoff },
      deferredHistoricalDischarges: [],
    };
  });
};
