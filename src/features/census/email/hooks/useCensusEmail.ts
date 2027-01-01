import { useState, useCallback, useMemo, useRef, useEffect } from 'react';
import { useConfirmDialog } from '@/context/UIContext';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { defaultCensusEmailBrowserRuntime } from '@/features/census/email/controllers/censusEmailRecipientRuntimeController';
import type { CensusEmailPreSendReviewState, UseCensusEmailReturn } from '@/context/CensusContext';
import {
  canManageGlobalCensusEmailRecipients,
  canReadGlobalCensusEmailRecipients,
  canUseAdminMaintenanceActions,
} from '@/shared/access/operationalAccessPolicy';
import {
  useCensusEmailDeliveryActions,
  type CensusEmailSendStatus,
  type PreSendReviewPromptParams,
} from '@/features/census/email/hooks/useCensusEmailDeliveryActions';
import { useCensusEmailRecipientLists } from '@/features/census/email/hooks/useCensusEmailRecipientLists';
import { buildCensusEmailBody } from '@/constants/email';
import {
  formatCensusEmailBlockReason,
  resolveCensusEmailBlockingIssues,
  type CensusEmailBlockingIssue,
} from '@/shared/census/censusEmailPreflightPolicy';

const EMPTY_BLOCKING_ISSUES: CensusEmailBlockingIssue[] = [];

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

function recipientAccess(role: string, user: UseCensusEmailParams['user']) {
  const actor = { role, userId: user?.uid || user?.email || null };
  return {
    canReadGlobalRecipientLists: canReadGlobalCensusEmailRecipients(actor),
    canManageGlobalRecipientLists: canManageGlobalCensusEmailRecipients(actor),
  };
}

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
  const { confirm, warning, error: notifyError } = useConfirmDialog();
  const [showEmailConfig, setShowEmailConfig] = useState(false);
  const [pendingPreSend, setPendingPreSend] = useState<{
    date: string;
    params: PreSendReviewPromptParams;
  } | null>(null);
  const preSendResolverRef = useRef<((confirmed: boolean) => void) | null>(null);

  const settlePreSendReview = useCallback((confirmed: boolean) => {
    const resolve = preSendResolverRef.current;
    preSendResolverRef.current = null;
    setPendingPreSend(null);
    resolve?.(confirmed);
  }, []);

  useEffect(() => {
    return () => {
      if (preSendResolverRef.current) {
        const resolve = preSendResolverRef.current;
        preSendResolverRef.current = null;
        resolve(false);
      }
    };
  }, []);

  const confirmWithPreSendReview = useCallback(
    (params: PreSendReviewPromptParams): Promise<boolean> => {
      if (preSendResolverRef.current) {
        preSendResolverRef.current(false);
        preSendResolverRef.current = null;
      }
      return new Promise<boolean>(resolve => {
        preSendResolverRef.current = resolve;
        setPendingPreSend({ date: currentDateString, params });
      });
    },
    [currentDateString]
  );

  const activeShowEmailConfig = enabled && showEmailConfig;
  const isAdminUser = canUseAdminMaintenanceActions(role);
  const access = recipientAccess(role, user);
  const lists = useCensusEmailRecipientLists({
    ...access,
    browserRuntime: defaultCensusEmailBrowserRuntime,
    bootstrapEnabled: enabled,
    enabled: access.canManageGlobalRecipientLists && activeShowEmailConfig,
    user,
  });
  const { flushRecipients, recipientReview, recipients } = lists;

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

  const [draft, setDraft] = useState<{ date: string; value: string } | null>(null);
  const message =
    draft?.date === currentDateString
      ? draft.value
      : buildCensusEmailBody(currentDateString, nurseSignature);
  const onMessageChange = useCallback(
    (value: string) => setDraft({ date: currentDateString, value }),
    [currentDateString]
  );
  const onResetMessage = useCallback(() => setDraft(null), []);

  const [testModeEnabled, setTestModeEnabled] = useAdminGuardedState(false, isAdminUser);
  const [testRecipient, setTestRecipient] = useAdminGuardedState('', isAdminUser);

  const [delivery, setDelivery] = useState<{
    date: string;
    status: CensusEmailSendStatus;
    error: string | null;
  } | null>(null);
  const { status, error } =
    delivery?.date === currentDateString ? delivery : { status: 'idle' as const, error: null };
  const setStatus = useCallback(
    (status: CensusEmailSendStatus, error: string | null = null) => {
      setDelivery({ date: currentDateString, status, error });
    },
    [currentDateString]
  );
  const resetStatus = useCallback(() => setStatus('idle'), [setStatus]);

  const { sendEmail: deliver } = useCensusEmailDeliveryActions({
    record,
    currentDateString,
    nurseSignature,
    selectedYear,
    selectedMonth,
    selectedDay,
    recipients,
    message,
    status,
    testModeEnabled,
    testRecipient,
    isAdminUser,
    setStatus,
    confirm,
    confirmWithPreSendReview,
    warning,
    error: notifyError,
  });

  const sendEmail = useCallback(async () => {
    if (recipientReview) {
      setShowEmailConfig(true);
      return;
    }
    await deliver();
  }, [recipientReview, deliver]);
  const rawEmailBlockingIssues = recipientReview
    ? EMPTY_BLOCKING_ISSUES
    : resolveCensusEmailBlockingIssues(record, currentDateString);
  const emailBlockingIssuesKey =
    rawEmailBlockingIssues.length === 0 ? '' : JSON.stringify(rawEmailBlockingIssues);
  const emailBlockingIssues = useMemo<CensusEmailBlockingIssue[]>(
    () =>
      emailBlockingIssuesKey
        ? (JSON.parse(emailBlockingIssuesKey) as CensusEmailBlockingIssue[])
        : EMPTY_BLOCKING_ISSUES,
    [emailBlockingIssuesKey]
  );
  const emailBlockedReason = recipientReview
    ? 'Revisa los destinatarios en la configuración de envío.'
    : formatCensusEmailBlockReason(emailBlockingIssues);
  useEffect(() => {
    if (!pendingPreSend) return;
    if (!enabled || pendingPreSend.date !== currentDateString) {
      const resolve = preSendResolverRef.current;
      if (resolve) {
        preSendResolverRef.current = null;
        resolve(false);
      }
    }
  }, [currentDateString, enabled, pendingPreSend]);

  const preSendReview = useMemo<CensusEmailPreSendReviewState | null>(() => {
    if (!enabled || !pendingPreSend || pendingPreSend.date !== currentDateString) return null;
    return {
      ...pendingPreSend.params,
      onConfirm: () => settlePreSendReview(true),
      onCancel: () => settlePreSendReview(false),
    };
  }, [currentDateString, enabled, pendingPreSend, settlePreSendReview]);

  return useMemo(() => {
    const { flushRecipients: _flush, ...recipientState } = lists;
    return {
      ...recipientState,
      showEmailConfig: activeShowEmailConfig,
      setShowEmailConfig: setEnabledShowEmailConfig,
      preSendReview,
      message,
      onMessageChange,
      onResetMessage,
      status,
      error,
      emailBlockedReason,
      emailBlockingIssues,
      resetStatus,
      sendEmail,
      testModeEnabled,
      setTestModeEnabled,
      testRecipient,
      setTestRecipient,
      isAdminUser,
    };
  }, [
    activeShowEmailConfig,
    setEnabledShowEmailConfig,
    preSendReview,
    lists,
    message,
    onMessageChange,
    onResetMessage,
    status,
    error,
    emailBlockedReason,
    emailBlockingIssues,
    resetStatus,
    sendEmail,
    testModeEnabled,
    setTestModeEnabled,
    testRecipient,
    setTestRecipient,
    isAdminUser,
  ]);
};
