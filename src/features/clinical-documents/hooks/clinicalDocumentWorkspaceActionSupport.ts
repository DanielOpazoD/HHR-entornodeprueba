import type { ConfirmOptions } from '@/context/uiContracts';
import type { ApplicationOutcome } from '@/shared/contracts/applicationOutcomeTypes';
import { resolveClinicalErrorMessage } from '@/utils/errorPresentation';

export interface NotificationPort {
  success: (title: string, message?: string) => void;
  warning: (title: string, message?: string) => void;
  error: (title: string, message?: string) => void;
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

export const resolveClinicalDocumentOutcomeError = <T>(
  outcome: ApplicationOutcome<T>,
  fallback: string
): string | null => {
  if (outcome.status === 'success') {
    return null;
  }

  return (
    outcome.userSafeMessage ||
    outcome.issues[0]?.userSafeMessage ||
    resolveClinicalErrorMessage(outcome.issues[0]?.message, fallback)
  );
};

export const resolveClinicalDocumentExceptionMessage = (
  error: unknown,
  fallback: string
): string => (error instanceof Error ? resolveClinicalErrorMessage(error, fallback) : fallback);

export const shouldClearSelectedClinicalDocument = (
  selectedDocumentId: string | null,
  targetDocumentId: string
): boolean => selectedDocumentId === targetDocumentId;
