import { guardAuthoringSession } from '@/services/session/authoringSession';
import { useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { DailyRecordRepositoryPort } from '@/application/ports/dailyRecordPort';
import { ensureFreshDailyRecordQuery } from '@/hooks/controllers/dailyRecordMutationFreshnessController';
import {
  isDailyRecordWriteRejectedResult,
  toDailyRecordWriteError,
} from '@/services/repositories/contracts/dailyRecordResults';
import type { NursingStaffingProposal } from '../contracts/nursingShiftInference';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  buildNursingShiftProposalPatch,
  reconcileNursingShiftProposal,
} from '../workflow/applyNursingShiftProposal';
import { canWriteCensusDay } from '@/shared/access/censusDayWriteAccessPolicy';
import { getRayenImportErrorMessage } from '../workflow/rayenImportState';
import { reportRayenStaffingOutcome } from './useRayenFillStatus';
import { isNursingStaffingCollectionContextCurrent } from '../domain/nursingStaffingCollectionContext';

interface StaffingProposalActionsInput {
  proposal: NursingStaffingProposal | null;
  setProposal: Dispatch<SetStateAction<NursingStaffingProposal | null>>;
  isBusy: boolean;
  setIsBusy: Dispatch<SetStateAction<boolean>>;
  setError: Dispatch<SetStateAction<string | null>>;
  currentRecordRef: MutableRefObject<DailyRecord | null | undefined>;
  isAdmin: boolean;
  dailyRecord: DailyRecordRepositoryPort;
  queryClient: QueryClient;
}

export const useRayenStaffingProposalActions = ({
  proposal,
  setProposal,
  isBusy,
  setIsBusy,
  setError,
  currentRecordRef,
  isAdmin,
  dailyRecord,
  queryClient,
}: StaffingProposalActionsInput) => {
  const dismiss = useCallback(() => {
    if (isBusy) return;
    reportRayenStaffingOutcome('declined');
    setProposal(null);
    setError(null);
  }, [isBusy, setError, setProposal]);

  const confirm = useCallback(async () => {
    if (!proposal) return false;
    // Before the first wait: the roster is written in the name of whoever confirmed it.
    const author = guardAuthoringSession();
    reportRayenStaffingOutcome('applying');
    setIsBusy(true);
    setError(null);
    try {
      if (currentRecordRef.current?.date !== proposal.censusDate) {
        throw new Error(
          'La propuesta corresponde a otra fecha del censo. Vuelve a sincronizar el día actual.'
        );
      }
      if (!canWriteCensusDay(proposal.censusDate, isAdmin)) {
        throw new Error(
          'Este censo está fuera de la ventana de edición. Solicita la actualización a un administrador.'
        );
      }
      const fresh = await ensureFreshDailyRecordQuery(
        proposal.censusDate,
        { dailyRecord, queryClient },
        'clinical_patch'
      );
      author.check();
      if (!fresh.record)
        throw new Error('La versión vigente del censo todavía no se leyó. Vuelve a intentar.');
      if (
        !proposal.sourceLastUpdated ||
        !isNursingStaffingCollectionContextCurrent(
          { date: proposal.censusDate, lastUpdated: proposal.sourceLastUpdated },
          fresh.record,
          currentRecordRef.current?.date
        )
      ) {
        throw new Error(
          'El censo cambió desde que se preparó la dotación. Vuelve a revisar la propuesta vigente.'
        );
      }
      // Reconcile once more against the freshly loaded roster. Clinical enrichment may have
      // updated the record while the modal was open, but an unrelated/already-resolved shift
      // must not block a still-valid nursing assignment.
      const freshProposal = reconcileNursingShiftProposal(fresh.record, proposal);
      const patch = buildNursingShiftProposalPatch(fresh.record, freshProposal);
      if (!patch) {
        const hasActionableNames = [
          freshProposal.day,
          freshProposal.night,
          freshProposal.tensDay,
          freshProposal.tensNight,
        ].some(suggestion => (suggestion?.names.length ?? 0) > 0);
        if (!hasActionableNames) {
          setProposal(null);
          reportRayenStaffingOutcome('resolved');
          return true;
        }
        throw new Error(
          'La dotación clínica ya está sincronizada o cambió mientras revisabas la propuesta. Revisa la asignación actual.'
        );
      }
      const result = await dailyRecord.updatePartial(proposal.censusDate, patch, {
        baseRecord: fresh.record,
        authoringSession: author.session,
      });
      author.check();
      if (isDailyRecordWriteRejectedResult(result)) {
        throw toDailyRecordWriteError(result, 'El guardado fue bloqueado.');
      }
      await ensureFreshDailyRecordQuery(
        proposal.censusDate,
        { dailyRecord, queryClient },
        'clinical_patch'
      );
      author.check();
      setProposal(null);
      reportRayenStaffingOutcome('resolved');
      return true;
    } catch (error) {
      // Whoever holds the tab now neither confirmed this proposal nor is told how it ended.
      if (!author.isCurrent()) return false;
      reportRayenStaffingOutcome('pending');
      setError(getRayenImportErrorMessage(error));
      return false;
    } finally {
      setIsBusy(false);
    }
  }, [
    currentRecordRef,
    dailyRecord,
    isAdmin,
    proposal,
    queryClient,
    setError,
    setIsBusy,
    setProposal,
  ]);

  return { confirm, dismiss };
};
