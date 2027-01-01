import { supplementMonths } from './cudyrSupplementService';
import { callCudyrFunction, readAllCudyrPages } from './cudyrFunctionsCall';
import type { ArchivedCudyrCensus } from '@/types/domain/cudyrHistory';
import { guardAuthoringSession } from '@/services/session/authoringSession';

/** Historical read compatibility for archived months that stored daily census XLS sources. */
export const loadCudyrCensusSources = async (from: string, to: string, signal: AbortSignal) => {
  const guard = guardAuthoringSession({ signal });
  const months = supplementMonths(from, to);
  const perMonth = await Promise.all(
    months.map(month =>
      readAllCudyrPages<
        ArchivedCudyrCensus,
        { reports: ArchivedCudyrCensus[]; nextCursor: string | null }
      >(
        cursor =>
          callCudyrFunction(
            'readCudyrHistory',
            { kind: 'daily-census-sources', month, ...(cursor ? { cursor } : {}) },
            guard
          ),
        page => page.reports,
        'Paginación censal incompleta.'
      )
    )
  );
  return perMonth.flat();
};
