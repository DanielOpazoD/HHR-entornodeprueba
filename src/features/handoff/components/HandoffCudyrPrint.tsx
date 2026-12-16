import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import React, { useMemo } from 'react';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import { HandoffCudyrPrintHeader } from './HandoffCudyrPrintHeader';
import { HandoffCudyrPrintTable } from './HandoffCudyrPrintTable';
import {
  buildCudyrPrintMetrics,
  resolveResponsibleNightNurses,
} from '@/services/cudyr/handoffCudyrPrintSupport';
import { resolveVisibleCudyrBeds } from '@/services/cudyr/cudyrSummary';
import { resolveCudyrNightApplicationDate } from '@/domain/cudyr/cudyrEligibility';

export const HandoffCudyrPrint: React.FC = () => {
  const record = useDailyRecordRecord();

  const visibleBeds = useMemo(() => (record ? resolveVisibleCudyrBeds(record) : []), [record]);
  const metrics = useMemo(() => buildCudyrPrintMetrics(record), [record]);

  if (!record) return null;

  const printDate = formatDateDDMMYYYY(record.date);
  const applicationDate = formatDateDDMMYYYY(resolveCudyrNightApplicationDate(record.date));
  const responsibleNurses = resolveResponsibleNightNurses(record);
  const hasCompletionAttribution = Boolean(
    record.cudyrCompletedAt &&
    !Number.isNaN(Date.parse(record.cudyrCompletedAt)) &&
    record.cudyrCompletedBy?.trim()
  );
  const hasUpdateAttribution = Boolean(
    record.cudyrUpdatedAt &&
    !Number.isNaN(Date.parse(record.cudyrUpdatedAt)) &&
    record.cudyrUpdatedBy?.trim()
  );

  return (
    <div className="handoff-cudyr-print list-none bg-white print:m-0 print:bg-white print:p-0">
      <HandoffCudyrPrintHeader
        occupied={metrics.occupied}
        categorized={metrics.categorized}
        index={metrics.index}
        printDate={printDate}
        applicationDate={applicationDate}
        responsibleNurses={responsibleNurses}
        recordedAt={
          hasCompletionAttribution
            ? record.cudyrCompletedAt
            : hasUpdateAttribution
              ? record.cudyrUpdatedAt
              : undefined
        }
        recordedBy={
          hasCompletionAttribution
            ? record.cudyrCompletedBy
            : hasUpdateAttribution
              ? record.cudyrUpdatedBy
              : undefined
        }
      />
      <HandoffCudyrPrintTable record={record} visibleBeds={visibleBeds} />
    </div>
  );
};
