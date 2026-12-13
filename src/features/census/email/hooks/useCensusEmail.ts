import { useState, useCallback, useMemo, type SetStateAction } from 'react';
import { useConfirmDialog } from '@/context/UIContext';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { defaultCensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import type { UseCensusEmailReturn } from '@/context/CensusContext';
import {
  canManageGlobalCensusEmailRecipients,
  canReadGlobalCensusEmailRecipients,
  canUseAdminMaintenanceActions,
} from '@/shared/access/operationalAccessPolicy';
import {
  useCensusEmailDeliveryActions,
  type CensusEmailSendStatus,
} from '@/features/census/email/hooks/useCensusEmailDeliveryActions';
import { useCensusEmailRecipientLists } from '@/features/census/email/hooks/useCensusEmailRecipientLists';
import {
  createInitialCensusMessageState,
  createInitialCensusSendState,
  resolveCensusEmailMessage,
  resolveDateBoundSendState,
  updateDateBoundErrorState,
  updateDateBoundStatusState,
} from '@/features/census/email/controllers/censusEmailStateController';
import { resolveUpcEmailBlockReason } from '@/features/census/domain/upcEvaluationPolicy';

export interface UseCensusEmailParams {
  record: DailyRecord | null;
  currentDateString: string;
  nurseSignature: string;
  selectedYear: number;
  selectedMonth: number;
  selectedDay: number;
  user: { uid?: string; email?: string | null; role?: string } | null;
  role: string;
  enabled?: boolean;
}

const resolveCensusEmailAccess = (
  role: string,
  user: UseCensusEmailParams['user'],
  showEmailConfig: boolean
) => {
  const isAdminUser = canUseAdminMaintenanceActions(role);
  const userId = user?.uid || user?.email || null;
  const canReadGlobalRecipientLists = canReadGlobalCensusEmailRecipients({
    role,
    userId,
  });
  const canManageGlobalRecipientLists = canManageGlobalCensusEmailRecipients({
    role,
    userId,
  });

  return {
    isAdminUser,
    canReadGlobalRecipientLists,
    canManageGlobalRecipientLists,
    areGlobalRecipientListsEnabled: canManageGlobalRecipientLists && showEmailConfig,
  };
};

const useAdminGuardedState = <T>(initialValue: T, enabled: boolean) => {
  const [state, setState] = useState(initialValue);

  const setGuardedState = useCallback(
    (value: T) => {
      if (enabled) {
        setState(value);
      }
    },
    [enabled]
  );

  return [enabled ? state : initialValue, setGuardedState] as const;
};

/**
 * Hook to manage census email configuration and sending.
 * Extracts email handling logic from App.tsx for cleaner separation of concerns.
 */
export const useCensusEmail = ({
  record,
  currentDateString,
  nurseSignature,
  selectedYear,
  selectedMonth,
  selectedDay,
  user,
  role,
  enabled = true,
}: UseCensusEmailParams): UseCensusEmailReturn => {
  const { confirm, alert } = useConfirmDialog();
  const browserRuntime = defaultCensusEmailBrowserRuntime;
  const [showEmailConfig, setShowEmailConfig] = useState(false);
  const activeShowEmailConfig = enabled && showEmailConfig;
  const {
    isAdminUser,
    canReadGlobalRecipientLists,
    canManageGlobalRecipientLists,
    areGlobalRecipientListsEnabled,
  } = resolveCensusEmailAccess(role, user, activeShowEmailConfig);
  // ========== RECIPIENTS STATE ==========
  const {
    flushRecipients,
    recipientReview,
    recipients,
    setRecipients,
    recipientLists,
    activeRecipientListId,
    setActiveRecipientListId,
    createRecipientList,
    renameActiveRecipientList,
    deleteRecipientList,
    recipientsSource,
    isRecipientsSyncing,
    recipientsSyncError,
  } = useCensusEmailRecipientLists({
    canReadGlobalRecipientLists,
    canManageGlobalRecipientLists,
    browserRuntime,
    bootstrapEnabled: enabled,
    enabled: areGlobalRecipientListsEnabled,
    user,
  });

  const setEnabledShowEmailConfig = useCallback(
    async (show: boolean, localOnly = false) => {
      if (!show && enabled && !localOnly) {
        if (recipientReview) return;
        const saving = flushRecipients();
        if (saving && !(await saving)) return;
      }
      setShowEmailConfig(enabled && show);
    },
    [enabled, flushRecipients, recipientReview]
  );

  // ========== MESSAGE STATE ==========
  // Message is always generated dynamically based on date and nurses
  // No localStorage persistence to ensure it always reflects current data
  const [messageState, setMessageState] = useState(() =>
    createInitialCensusMessageState(currentDateString, nurseSignature)
  );
  const message = useMemo(
    () => resolveCensusEmailMessage(messageState, currentDateString, nurseSignature),
    [currentDateString, nurseSignature, messageState]
  );
  const onMessageChange = useCallback(
    (value: string) => {
      setMessageState({ key: currentDateString, value, edited: true });
    },
    [currentDateString]
  );
  const onResetMessage = useCallback(() => {
    setMessageState(createInitialCensusMessageState(currentDateString, nurseSignature));
  }, [currentDateString, nurseSignature]);

  // ========== TEST MODE (ADMIN) ==========
  const [testModeEnabled, setTestModeEnabled] = useAdminGuardedState(false, isAdminUser);
  const [testRecipient, setTestRecipient] = useAdminGuardedState('', isAdminUser);

  // ========== UI STATE ==========
  const [sendState, setSendState] = useState<{
    key: string;
    status: CensusEmailSendStatus;
    error: string | null;
  }>(() => createInitialCensusSendState(currentDateString));
  const { status, error } = useMemo(
    () => resolveDateBoundSendState(sendState, currentDateString),
    [currentDateString, sendState]
  );
  const setStatus = useCallback(
    (next: SetStateAction<CensusEmailSendStatus>) => {
      setSendState(previous => {
        const previousStatus = previous.key === currentDateString ? previous.status : 'idle';
        const nextStatus =
          typeof next === 'function'
            ? (next as (prev: CensusEmailSendStatus) => CensusEmailSendStatus)(previousStatus)
            : next;
        return updateDateBoundStatusState(previous, currentDateString, nextStatus);
      });
    },
    [currentDateString]
  );
  const setError = useCallback(
    (next: SetStateAction<string | null>) => {
      setSendState(previous => {
        const previousError = previous.key === currentDateString ? previous.error : null;
        const nextError =
          typeof next === 'function'
            ? (next as (prev: string | null) => string | null)(previousError)
            : next;
        return updateDateBoundErrorState(previous, currentDateString, nextError);
      });
    },
    [currentDateString]
  );
  const resetStatus = useCallback(() => {
    setStatus('idle');
    setError(null);
  }, [setError, setStatus]);

  // ========== HANDLERS ==========
  const { sendEmail: deliver } = useCensusEmailDeliveryActions({
    record,
    currentDateString,
    nurseSignature,
    selectedYear,
    selectedMonth,
    selectedDay,
    user,
    role,
    recipients,
    message,
    status,
    testModeEnabled,
    testRecipient,
    isAdminUser,
    setStatus,
    setError,
    confirm,
    alert,
  });

  const sendEmail = useCallback(async () => {
    if (recipientReview) {
      setShowEmailConfig(true);
      return;
    }
    await deliver();
  }, [recipientReview, deliver]);
  const emailBlockedReason = recipientReview
    ? 'Revisa los destinatarios en la configuración de envío.'
    : resolveUpcEmailBlockReason(record, currentDateString);
  return useMemo(
    () => ({
      showEmailConfig: activeShowEmailConfig,
      setShowEmailConfig: setEnabledShowEmailConfig,
      recipients,
      setRecipients,
      recipientLists,
      activeRecipientListId,
      setActiveRecipientListId,
      createRecipientList,
      renameActiveRecipientList,
      deleteRecipientList,
      recipientsSource,
      isRecipientsSyncing,
      recipientsSyncError,
      recipientReview,
      message,
      onMessageChange,
      onResetMessage,
      status,
      error,
      emailBlockedReason,
      resetStatus,
      sendEmail,
      testModeEnabled,
      setTestModeEnabled,
      testRecipient,
      setTestRecipient,
      isAdminUser,
    }),
    [
      activeShowEmailConfig,
      setEnabledShowEmailConfig,
      recipients,
      setRecipients,
      recipientLists,
      activeRecipientListId,
      setActiveRecipientListId,
      createRecipientList,
      renameActiveRecipientList,
      deleteRecipientList,
      recipientsSource,
      isRecipientsSyncing,
      recipientsSyncError,
      recipientReview,
      message,
      onMessageChange,
      onResetMessage,
      status,
      error,
      emailBlockedReason,
      resetStatus,
      sendEmail,
      testModeEnabled,
      setTestModeEnabled,
      testRecipient,
      setTestRecipient,
      isAdminUser,
    ]
  );
};
