import type { AuthoringSessionGuard } from '@/services/session/authoringSession';
import { callCudyrFunction } from './cudyrFunctionsCall';
import type {
  CudyrIndicatorSummaryReply,
  CudyrMonthProjectionReply,
  CudyrRecoveryPlanReply,
} from './cudyrMonthProjectionMerge';

export {
  applyLocalPendingCudyrOverlay,
  combineCudyrMonthParts,
  hasProjectionContentMismatch,
  markLocalPendingReadIncomplete,
  mergeCudyrMonthProjection,
  missingDatesInProjection,
  sliceCudyrReportDataset,
  type CudyrIndicatorMonthEntry,
  type CudyrIndicatorSummaryReply,
  type CudyrMonthProjectionDayChange,
  type CudyrMonthProjectionReply,
  type CudyrMonthProjectionV2Reply,
  type CudyrMonthProjectionV3Reply,
  type CudyrRecoveryPlanDayEntry,
  type CudyrRecoveryPlanReply,
} from './cudyrMonthProjectionMerge';

export const readCudyrMonthProjection = (
  params: {
    month: string;
    detail?: 'control' | 'full';
    knownDays?: Record<string, number>;
    knownRevision?: number;
    knownOfficialVersion?: string;
  },
  guard: AuthoringSessionGuard,
  options?: { onResponse?: (data: CudyrMonthProjectionReply) => void }
) =>
  callCudyrFunction<CudyrMonthProjectionReply>(
    'readCudyrHistory',
    {
      kind: 'month-projection',
      month: params.month,
      detail: params.detail ?? 'control',
      ...(params.knownDays && Object.keys(params.knownDays).length
        ? { knownDays: params.knownDays }
        : {}),
      ...(params.knownRevision !== undefined ? { knownRevision: params.knownRevision } : {}),
      ...(params.knownOfficialVersion ? { knownOfficialVersion: params.knownOfficialVersion } : {}),
    },
    guard,
    options
  );

export const readCudyrIndicatorSummary = (
  throughMonth: string,
  guard: AuthoringSessionGuard,
  options?: { onResponse?: (data: CudyrIndicatorSummaryReply) => void }
) =>
  callCudyrFunction<CudyrIndicatorSummaryReply>(
    'readCudyrHistory',
    { kind: 'indicator-summary', throughMonth },
    guard,
    options
  );

export const readCudyrRecoveryPlan = (
  params: { month?: string; dates?: string[] },
  guard: AuthoringSessionGuard
) =>
  callCudyrFunction<CudyrRecoveryPlanReply>(
    'readCudyrHistory',
    {
      kind: 'recovery-plan',
      ...(params.month ? { month: params.month } : {}),
      ...(params.dates?.length ? { dates: params.dates } : {}),
    },
    guard
  );
