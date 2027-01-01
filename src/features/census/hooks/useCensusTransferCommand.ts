import type { Dispatch, SetStateAction } from 'react';

import {
  RECEIVING_CENTER_EXTRASYSTEM,
  RECEIVING_CENTER_OTHER,
} from '@/constants/clinicalMovementConstants';
import { closeTransferModalState } from '@/features/census/controllers/censusModalStateController';
import { executeTransferController } from '@/features/census/controllers/censusActionRuntimeController';
import {
  buildTransferErrorNotification,
  getStaleReviewNotification,
  type CensusActionNotification,
} from '@/features/census/controllers/censusActionNotificationController';
import type { CensusActionRuntimeRefs } from '@/features/census/hooks/useCensusActionsProviderModel';
import { useCensusModalCommand } from '@/features/census/hooks/useSingleFlightAsyncCommand';
import type { TransferExecutionInput } from '@/features/census/domain/movements/contracts';
import type { TransferState } from '@/domain/censusActionContracts';
import { useAuth } from '@/context/AuthContext';
import { recordCriticalClinicalAction } from '@/services/observability/criticalClinicalActionRecorder';
import { useRepositories } from '@/context/RepositoryContext';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { getTransferPaperworkSubject } from '@/features/census/controllers/transferPaperworkSubject';
import { isTransferPaperworkEnabled } from '@/features/census/services/transfer-paperwork/pilotFlag';
import {
  getPreparedPaperworkForHospital,
  preferRecentTransferPaperwork,
  readPreviousTransferPaperwork,
} from '@/features/census/controllers/preTransferPaperworkController';
import { resolveTransferPaperworkPackSummary } from '@/features/census/services/transfer-paperwork/catalogSummary';

const resolveTransferDestinationHospital = (
  receivingCenter: string,
  receivingCenterOther: string
): string => {
  const otherValue = receivingCenterOther.trim();
  if (
    receivingCenter === RECEIVING_CENTER_OTHER ||
    receivingCenter === RECEIVING_CENTER_EXTRASYSTEM
  ) {
    return otherValue || receivingCenter;
  }
  return receivingCenter;
};

interface UseCensusTransferCommandParams extends Pick<
  CensusActionRuntimeRefs,
  'transferStateRef' | 'stabilityRulesRef' | 'addTransferRef' | 'updateTransferRef' | 'recordRef'
> {
  setTransferState: Dispatch<SetStateAction<TransferState>>;
  getCurrentTime: () => string;
  notifyError: (notification: CensusActionNotification) => void;
}

export const useCensusTransferCommand = ({
  transferStateRef,
  stabilityRulesRef,
  addTransferRef,
  updateTransferRef,
  recordRef,
  setTransferState,
  getCurrentTime,
  notifyError,
}: UseCensusTransferCommandParams) => {
  const { currentUser, role } = useAuth();
  const dailyRecord = useRepositories()?.dailyRecord;
  const createdByEmail = currentUser?.email ?? 'census-auto@local';

  return useCensusModalCommand<TransferExecutionInput>(async data => {
    const notifyTargetChanged = () =>
      notifyError(
        buildTransferErrorNotification(
          'TRANSFER_TARGET_MISSING',
          'La identidad o el episodio de la cama cambió. Revisa el paciente antes de continuar.'
        )
      );
    const transferState = transferStateRef.current;
    const record = recordRef.current;
    const bedId = transferState.bedId;
    const patient = bedId ? record?.beds?.[bedId] : undefined;
    if (
      data?.preparedPaperwork &&
      (!patient || getTransferPaperworkSubject(patient) !== data.preparedPaperwork.subject)
    ) {
      notifyTargetChanged();
      return;
    }
    const destinationHospital = resolveTransferDestinationHospital(
      transferState.receivingCenter,
      transferState.receivingCenterOther
    );
    const pack =
      !transferState.recordId && isTransferPaperworkEnabled(undefined, role)
        ? resolveTransferPaperworkPackSummary(destinationHospital)
        : undefined;
    let transferData = data;
    if (record && patient && bedId && pack && !data?.preparedPaperwork) {
      const subject = getTransferPaperworkSubject(patient);
      const session = guardAuthoringSession();
      const stillOpen = () => session.isCurrent() && transferStateRef.current === transferState;
      const earlier = await readPreviousTransferPaperwork(
        dailyRecord,
        record.date,
        patient,
        pack.id,
        stillOpen
      );
      if (!stillOpen()) return;
      const live = recordRef.current;
      const livePatient = live?.date === record.date ? live.beds[bedId] : undefined;
      if (!livePatient || getTransferPaperworkSubject(livePatient) !== subject) {
        notifyTargetChanged();
        return;
      }
      const draft = preferRecentTransferPaperwork(
        getPreparedPaperworkForHospital(livePatient, pack.id),
        earlier
      );
      if (draft) {
        transferData = { ...data, preparedPaperwork: { hospitalId: pack.id, subject, draft } };
      }
    }
    const staleReview = getStaleReviewNotification(transferState);
    if (staleReview) {
      notifyError(staleReview);
      setTransferState(closeTransferModalState);
      return;
    }
    const result = await executeTransferController({
      transferState,
      data: transferData,
      stabilityRules: stabilityRulesRef.current,
      nowTime: getCurrentTime(),
      actions: {
        addTransfer: addTransferRef.current,
        updateTransfer: updateTransferRef.current,
      },
    });

    recordCriticalClinicalAction({
      category: 'daily_record',
      action: 'census_transfer_created',
      outcome: result.ok ? 'success' : 'failed',
      clinicalDate: record?.date,
      bedId: bedId ?? undefined,
      patientRut: patient?.rut,
      userId: createdByEmail,
      context: result.ok
        ? { destinationHospital, linkedTransferRequestId: transferState.recordId }
        : { errorCode: result.error.code },
      issues: result.ok ? undefined : [result.error.message],
    });
    if (!result.ok) {
      notifyError(buildTransferErrorNotification(result.error.code, result.error.message));
      return;
    }
    setTransferState(closeTransferModalState);
  });
};
