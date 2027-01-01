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
  markLocalPendingReadIncomplete,
  mergeCudyrMonthProjection,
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
    /** `full` also audits the stored evidence; required after a `data-loss` rejection. */
    detail?: 'control' | 'full';
    knownRevision?: number;
    knownDays?: Record<string, number>;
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
      ...(params.knownRevision !== undefined ? { knownRevision: params.knownRevision } : {}),
      ...(params.knownDays && Object.keys(params.knownDays).length > 0
        ? { knownDays: params.knownDays }
        : {}),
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
