import type { PatientData } from '@/types/domain/patient';

import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';

import { executeRowActionController } from '@/features/census/controllers/censusRowActionRuntimeController';
import {
  applyDischargePatch,
  applyTransferPatch,
} from '@/features/census/controllers/censusModalStateController';
import {
  PREVIOUS_DAY_UNCHECKED_MESSAGE,
  buildPreviousDayPendingNotification,
  buildRowActionBlockedNotification,
  buildRowActionUnexpectedNotification,
  type CensusActionNotification,
} from '@/features/census/controllers/censusActionNotificationController';
import type { CensusActionRuntimeRefs } from '@/features/census/hooks/useCensusActionsProviderModel';
import type { PatientRowAction } from '@/features/census/types/patientRowActionTypes';
import type { ActionState, DischargeState, TransferState } from '@/domain/censusActionContracts';

interface UseCensusRowActionCommandParams extends Pick<
  CensusActionRuntimeRefs,
  'recordRef' | 'stabilityRulesRef' | 'clearPatientRef' | 'addCmaRef' | 'confirmRef'
> {
  setActionState: Dispatch<SetStateAction<ActionState>>;
  setDischargeState: Dispatch<SetStateAction<DischargeState>>;
  setTransferState: Dispatch<SetStateAction<TransferState>>;
  notifyError: (notification: CensusActionNotification) => void;
}

export const useCensusRowActionCommand = ({
  stabilityRulesRef,
  recordRef,
  clearPatientRef,
  addCmaRef,
  confirmRef,
  setActionState,
  setDischargeState,
  setTransferState,
  notifyError,
}: UseCensusRowActionCommandParams) =>
  useCallback(
    async (
      action: PatientRowAction,
      bedId: string,
      patient: PatientData,
      reviewGuard?: () => boolean
    ) => {
      try {
        const confirmedLastUpdated = recordRef.current?.lastUpdated;
        const result = await executeRowActionController({
          action,
          bedId,
          patient,
          stabilityRules: stabilityRulesRef.current,
          actions: {
            clearPatient: clearPatientRef.current,
            addCMA: data => {
              if (reviewGuard && (!reviewGuard() || !stabilityRulesRef.current.canPerformActions))
                return notifyError({
                  title: 'El censo cambió',
                  message:
                    'Vuelve a abrir Resolver y comprueba el paciente antes de registrar el egreso.',
                });
              addCmaRef.current(data);
            },
            markInvalidEpisode: async mark => {
              const { markClinicalEpisodeInvalid } =
                await import('@/services/repositories/invalidClinicalEpisodeService');
              await markClinicalEpisodeInvalid({
                ...mark,
                censusDate: recordRef.current?.date ?? '',
              });
            },
            cleanInvalidEpisodePreviousDay: async clinicalEpisodeId => {
              try {
                const { cleanAndDescribePreviousDay } =
                  await import('@/features/census/controllers/invalidEpisodePreviousDayCleanup');
                return await cleanAndDescribePreviousDay({
                  censusDate: recordRef.current?.date ?? '',
                  clinicalEpisodeId,
                });
              } catch {
                return PREVIOUS_DAY_UNCHECKED_MESSAGE;
              }
            },
            setMovement: setActionState,
            openDischarge: patch =>
              setDischargeState(previous =>
                applyDischargePatch(previous, { ...patch, reviewGuard })
              ),
            openTransfer: patch =>
              setTransferState(previous => applyTransferPatch(previous, { ...patch, reviewGuard })),
          },
          confirm: confirmRef.current,
          confirmedLastUpdated,
        });

        if (!result.ok) {
          notifyError(
            result.error.code === 'PREVIOUS_DAY_PENDING'
              ? buildPreviousDayPendingNotification(result.error.message)
              : buildRowActionBlockedNotification(result.error.message)
          );
        }
      } catch {
        notifyError(buildRowActionUnexpectedNotification());
      }
    },
    [
      addCmaRef,
      clearPatientRef,
      confirmRef,
      notifyError,
      recordRef,
      setActionState,
      setDischargeState,
      setTransferState,
      stabilityRulesRef,
    ]
  );
