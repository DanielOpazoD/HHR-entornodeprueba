import { useCallback, useLayoutEffect, useRef } from 'react';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { UIContextType } from '@/context/UIContext';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';
import {
  formatCensusEmailBlockReason,
  resolveCensusEmailBlockingIssues,
} from '@/shared/census/censusEmailPreflightPolicy';

import type { UseCensusEmailReturn } from '@/context/CensusContext';
import type { SendCensusEmailInput } from '../use-cases/sendCensusEmailUseCases';
export type CensusEmailSendStatus = UseCensusEmailReturn['status'];

export interface PreSendReviewPromptParams {
  confirmationMessage: string;
  recipients: string[];
  testMode: boolean;
  repeat: boolean;
}

export interface UseCensusEmailDeliveryActionsParams
  extends
    Omit<SendCensusEmailInput, 'record'>,
    Pick<UIContextType, 'confirm' | 'warning' | 'error'> {
  record: DailyRecord | null;
  status: CensusEmailSendStatus;
  setStatus: (status: CensusEmailSendStatus, error?: string | null) => void;
  confirmWithPreSendReview?: (params: PreSendReviewPromptParams) => Promise<boolean>;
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
    const { currentDateString, warning, error, setStatus } = request;
    if (sending.current || status === 'loading' || status === 'success') return;
    sending.current = true;
    try {
      const session = guardAuthoringSession();
      const blockingIssues = resolveCensusEmailBlockingIssues(record, currentDateString);
      const blockReason = formatCensusEmailBlockReason(blockingIssues);
      if (blockReason) {
        const warningTitle =
          blockingIssues.length === 1 && blockingIssues[0]?.kind === 'upc'
            ? 'Evaluación UPC pendiente'
            : 'Envío bloqueado';
        setStatus('error', blockReason);
        warning(warningTitle, blockReason);
        return;
      }
      let delivery: Awaited<ReturnType<typeof loadCensusEmailDelivery>>;
      try {
        delivery = await loadCensusEmailDelivery();
      } catch (loadError) {
        if (session.isCurrent()) {
          const message = resolveLazyEmailModuleError(loadError);
          setStatus('error', message);
          error('Error al enviar', message);
        }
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
