import { useCallback, useLayoutEffect, useRef } from 'react';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { ConfirmOptions } from '@/context/uiContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import { resolveUpcEmailBlockReason } from '@/shared/census/upcEvaluationPolicy';

import type { UseCensusEmailReturn } from '@/context/CensusContext';
import type { SendCensusEmailInput } from '../use-cases/sendCensusEmailUseCases';
export type CensusEmailSendStatus = UseCensusEmailReturn['status'];

export interface UseCensusEmailDeliveryActionsParams extends Omit<SendCensusEmailInput, 'record'> {
  record: DailyRecord | null;
  status: CensusEmailSendStatus;
  setStatus: (status: CensusEmailSendStatus, error?: string | null) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
  alert: (message: string, title?: string) => Promise<void>;
}

const loadCensusEmailDelivery = createCachedRuntimeLoader(
  () => import('@/features/census/email/controllers/censusEmailDeliveryRuntime')
);

const resolveLazyEmailModuleError = (error: unknown): string =>
  error instanceof Error
    ? `No se pudo cargar el envío de censo: ${error.message}`
    : 'No se pudo cargar el envío de censo.';

export const useCensusEmailDeliveryActions = (params: UseCensusEmailDeliveryActionsParams) => {
  const latestContext = useRef(params);
  useLayoutEffect(() => {
    latestContext.current = params;
  }, [params]);
  const sending = useRef(false);
  const sendEmail = useCallback(async () => {
    const { record, status, ...request } = latestContext.current;
    const { currentDateString, alert, setStatus } = request;
    if (sending.current || status === 'loading' || status === 'success') return;
    sending.current = true;
    try {
      const session = guardAuthoringSession();
      const blockReason = resolveUpcEmailBlockReason(record, currentDateString);
      if (blockReason) {
        setStatus('error', blockReason);
        await alert(blockReason, 'Evaluación UPC pendiente');
        return;
      }
      let delivery: Awaited<ReturnType<typeof loadCensusEmailDelivery>>;
      try {
        delivery = await loadCensusEmailDelivery();
      } catch (loadError) {
        if (session.isCurrent()) setStatus('error', resolveLazyEmailModuleError(loadError));
        return;
      }
      if (!session.isCurrent()) return;
      await delivery.deliverCensusEmail({ ...request, latestContext });
    } finally {
      sending.current = false;
    }
  }, []);

  return {
    sendEmail,
  };
};
