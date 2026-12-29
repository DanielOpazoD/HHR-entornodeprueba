import type { CensusEmailBlockingIssue } from '@/shared/census/censusEmailPreflightPolicy';

export type EmailStatus = 'idle' | 'loading' | 'success' | 'error';

export interface EmailDropdownProps {
  onSendEmail?: () => void;
  onConfigureEmail?: () => void;
  emailStatus?: EmailStatus;
  emailErrorMessage?: string | null;
  emailBlockedReason?: string | null;
  emailBlockingIssues?: CensusEmailBlockingIssue[];
}
