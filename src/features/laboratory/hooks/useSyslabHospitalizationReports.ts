import { useEffect, useMemo, useState } from 'react';
import { focusManager, useQuery, useQueryClient } from '@tanstack/react-query';
import { queryClient as appQueryClient } from '@/config/queryClient';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import {
  SYSLAB_LIST_RETENTION_MS,
  SYSLAB_LIST_REUSE_MS,
} from '@/features/laboratory/services/syslabLinkPolicy';
import {
  cleanRutForSyslab,
  fetchSyslabExamDetails,
  searchSyslabExams,
} from '@/features/laboratory/services/syslabService';
import { isSyslabExtensionLink } from '@/features/laboratory/services/syslabExtensionBridge';
import { onSessionChange, sessionEpochGuard } from '@/services/session/sessionStorageTransition';
import type { LabAnalysisData } from '@/types/domain/labAnalyticsTypes';
import type { LabResultRow, SyslabExamItem } from '@/types/domain/labExamTypes';
import { buildAnalysisData } from '../controllers/labAnalyticsController';
import { parseDateDDMMYYYY } from '../controllers/labFormattingController';
import { useSyslabAccess, type SyslabAccessModel } from './useSyslabAccess';

export type SyslabHospitalizationPhase =
  | 'checking'
  | 'login-required'
  | 'unavailable'
  | 'listing'
  | 'reading'
  | 'empty'
  | 'ready'
  | 'error';

export interface SyslabHospitalizationReports {
  phase: SyslabHospitalizationPhase;
  access: SyslabAccessModel;
  message: string;
  progress: { completed: number; total: number; status?: 'queued' | 'running' } | null;
  exams: SyslabExamItem[];
  analysis: LabAnalysisData | null;
  /** Reports Syslab listed but could not deliver yet; they are asked again on the next refresh. */
  pending: number;
  /** Links of those pending reports, to tell which days they belong to. */
  pendingLinks: string[];
  /**
   * A cached list or report set is being renewed, or Syslab access is still being re-verified
   * before reuse: what is shown may lack the newest reports or require a fresh login. The explorer
   * card keeps showing it; a download waits for the verified, renewed read.
   */
  refreshing: boolean;
  retry: () => void;
}

/** One shared empty list, so a consumer's effect does not rerun on every render. */
const NO_PENDING_LINKS: string[] = [];

interface HospitalizationAnalysis {
  analysis: LabAnalysisData;
  pendingReports: string[];
}

interface UseSyslabHospitalizationReportsParams {
  rut: string;
  episodeId: string;
  /** ISO day; reports before it belong to an earlier attention and are left out. */
  admissionDate: string;
  enabled: boolean;
}

/** Reports of one hospitalization; under the laboratory namespace of the query cache. */
const HOSPITALIZATION_KEY = ['laboratory', 'hospitalization'] as const;

type LinkedExam = SyslabExamItem & { link: string };
type ConfirmedFindings = Record<string, LabResultRow[]>;

const hasValidationState = (exam: LinkedExam) => /\((?:V|P)\)/.test(exam.validationSignature ?? '');

/** A renewed opaque link still names the same report in its original transport. */
const reportKey = (exam: LinkedExam) =>
  JSON.stringify([
    isSyslabExtensionLink(exam.link)
      ? 'extension'
      : exam.link.startsWith('hhr-syslab-remote://report/')
        ? 'remote'
        : exam.link,
    exam.id,
    exam.date,
    exam.time,
    exam.origin,
    exam.exams,
    exam.validationSignature,
  ]);

/** Reports of this hospitalization: with a link, and not before the admission day. */
const filterHospitalizationExams = (
  items: SyslabExamItem[] | undefined,
  admissionDate: string
): LinkedExam[] =>
  (items ?? []).filter(
    (exam): exam is LinkedExam =>
      Boolean(exam.link) && (!admissionDate || parseDateDDMMYYYY(exam.date) >= admissionDate)
  );

// Several people share one computer: a new Eloísa session forgets every hospitalization read,
// whether or not a reader is mounted at that moment; the session epoch keeps old keys from coming
// back.
onSessionChange(() => {
  void appQueryClient.removeQueries({ queryKey: HOSPITALIZATION_KEY });
});

/**
 * Lab reports of one patient's hospitalization: the Syslab list, then every report read once and
 * kept in memory for this tab only. A failed read is a failure, never an empty list (SAVE-01).
 * The census clinical explorer renders this; the laboratory feature owns how Syslab is read.
 */
export const useSyslabHospitalizationReports = ({
  rut,
  episodeId,
  admissionDate,
  enabled,
}: UseSyslabHospitalizationReportsParams): SyslabHospitalizationReports => {
  const access = useSyslabAccess(enabled);
  const queryClient = useQueryClient();
  const rutBody = cleanRutForSyslab(rut);
  const [progress, setProgress] = useState<{
    completed: number;
    total: number;
    status?: 'queued' | 'running';
  } | null>(null);
  // Part of every key: what was on screen leaves with the session that read it.
  const generation = useSessionEpoch();

  const connected = enabled && access.state === 'connected' && rutBody.length > 0;
  const listKey = [...HOSPITALIZATION_KEY, generation, 'exams', rutBody];
  const list = useQuery({
    queryKey: listKey,
    enabled: connected,
    staleTime: SYSLAB_LIST_REUSE_MS,
    gcTime: SYSLAB_LIST_RETENTION_MS,
    retry: false,
    queryFn: async () => {
      const response = await searchSyslabExams(rut);
      if (!response.success) throw new Error(response.error || 'Syslab no respondió.');
      return response.data;
    },
  });

  // Search links expire (see syslabLinkPolicy). A stale list is renewed before any report is asked.
  // While disabled (`!connected`), TanStack Query reports `isStale: false` even for expired lists.
  const listFresh = connected && list.isSuccess && !list.isStale;
  useEffect(() => {
    // TanStack Query renews stale data on focus. Do not start a search behind another tab.
    if (connected && list.isSuccess && list.isStale && !list.isFetching && focusManager.isFocused())
      void list.refetch();
  }, [connected, list]);

  const exams = useMemo(
    () => filterHospitalizationExams(list.data, admissionDate),
    [list.data, admissionDate]
  );
  const reportsKey = useMemo(() => JSON.stringify(exams.map(reportKey)), [exams]);
  const scopeKey = [...HOSPITALIZATION_KEY, generation, rutBody, episodeId, admissionDate];
  const confirmedKey = [...scopeKey, 'confirmed-findings'];
  // An unchanged list can still contain new results on legacy transports. Their
  // analysis is valid only for this search. The confirmed cache still covers the rest.
  const analysisKey = [
    ...scopeKey,
    'analysis',
    reportsKey,
    exams.every(hasValidationState) ? null : list.dataUpdatedAt,
  ];

  const analysis = useQuery<HospitalizationAnalysis, Error>({
    queryKey: analysisKey,
    enabled: listFresh && exams.length > 0,
    // Reports already read do not change; reports Syslab could not deliver are asked again.
    staleTime: query => (query.state.data?.pendingReports.length ? SYSLAB_LIST_REUSE_MS : Infinity),
    gcTime: SYSLAB_LIST_RETENTION_MS,
    retry: false,
    queryFn: async ({ signal }): Promise<HospitalizationAnalysis> => {
      const isSessionShown = sessionEpochGuard(generation);
      const isCurrent = () => isSessionShown() && !signal.aborted;
      // A retry after renewing the list uses the current links, not the expired batch.
      const current = filterHospitalizationExams(
        queryClient.getQueryData<SyslabExamItem[]>(listKey),
        admissionDate
      );
      if (!isCurrent() || JSON.stringify(current.map(reportKey)) !== reportsKey) {
        throw new Error('Análisis cancelado.');
      }
      const cached = episodeId
        ? queryClient.getQueryData<ConfirmedFindings>(confirmedKey)
        : undefined;
      const missing = current.filter(exam => !cached?.[reportKey(exam)]);
      const completed = current.length - missing.length;
      const links = [...new Set(missing.map(exam => exam.link))];
      let pendingLinks: ReadonlySet<string> = new Set();
      const confirmed: ConfirmedFindings = { ...cached };

      if (links.length > 0) {
        setProgress({ completed, total: current.length });
        const response = await fetchSyslabExamDetails(links, {
          isCurrent,
          signal,
          onProgress: value => {
            if (isCurrent())
              setProgress({
                ...value,
                completed: completed + value.completed,
                total: current.length,
              });
          },
        });
        if (!isCurrent()) throw new Error('Análisis cancelado.');
        if (!response.success)
          throw new Error(response.error || 'No se pudieron leer los informes.');
        pendingLinks = new Set(response.omittedUrls);
        const findingsByLink = new Map(response.data.map(detail => [detail.url, detail.findings]));
        const newlyConfirmed: ConfirmedFindings = {};
        for (const exam of missing) {
          const findings = findingsByLink.get(exam.link);
          if (!findings) continue;
          const key = reportKey(exam);
          confirmed[key] = findings;
          // Older transports may omit validation state for results that can still change.
          if (hasValidationState(exam)) newlyConfirmed[key] = findings;
        }
        if (episodeId && Object.keys(newlyConfirmed).length > 0)
          queryClient.setQueryData<ConfirmedFindings>(confirmedKey, previous => ({
            ...previous,
            ...newlyConfirmed,
          }));
      }
      const detailsByLink = new Map<string, LabResultRow[]>();
      for (const exam of current) {
        const findings = confirmed[reportKey(exam)];
        if (findings) detailsByLink.set(exam.link, findings);
      }
      return {
        analysis: buildAnalysisData(
          Array.from(detailsByLink, ([url, findings]) => ({ url, findings })),
          current
        ),
        pendingReports: current.filter(exam => pendingLinks.has(exam.link)).map(reportKey),
      };
    },
  });
  const pendingReports = analysis.data?.pendingReports;
  const pendingLinks = useMemo(() => {
    if (!pendingReports?.length) return NO_PENDING_LINKS;
    const keys = new Set(pendingReports);
    return [...new Set(exams.filter(exam => keys.has(reportKey(exam))).map(exam => exam.link))];
  }, [exams, pendingReports]);

  // A hospitalization already read in this Eloísa session can show immediately while Syslab access
  // is re-checked on remount; `refreshing` stays true so downloads still wait for session + freshness.
  const cachedAnswer =
    list.isSuccess && (exams.length === 0 || (analysis.isSuccess && Boolean(analysis.data)));
  const servingCache = enabled && rutBody.length > 0 && access.state === 'checking' && cachedAnswer;

  const phase: SyslabHospitalizationPhase =
    access.state === 'checking' && !servingCache
      ? 'checking'
      : access.state === 'login-required'
        ? 'login-required'
        : access.state === 'unavailable'
          ? 'unavailable'
          : list.isError || analysis.isError
            ? 'error'
            : list.isPending || (list.isFetching && !list.data)
              ? 'listing'
              : exams.length === 0
                ? 'empty'
                : analysis.data
                  ? 'ready'
                  : 'reading';

  const error = (list.error ?? analysis.error) as Error | null;
  const message =
    phase === 'error'
      ? error?.message || 'No se pudo leer Syslab.'
      : phase === 'unavailable' || phase === 'login-required' || phase === 'checking'
        ? access.message
        : '';

  const retry = (): void => {
    const isSessionShown = sessionEpochGuard(generation);
    if (!isSessionShown()) return;
    if (access.state !== 'connected') {
      void access.refresh();
      return;
    }
    // A failed read may come from expired links: renew the list first, then read again.
    void list.refetch().then(result => {
      if (!isSessionShown() || !result.isSuccess || (!analysis.isError && !pendingReports?.length))
        return;
      const renewed = filterHospitalizationExams(result.data, admissionDate);
      // A changed selection starts its own read. Recheck this one if only the links changed.
      if (JSON.stringify(renewed.map(reportKey)) === reportsKey) {
        void queryClient.invalidateQueries(
          { queryKey: analysisKey, exact: true },
          { cancelRefetch: false }
        );
      }
    });
  };

  return {
    phase,
    access,
    message,
    progress: phase === 'reading' ? progress : null,
    exams,
    analysis: analysis.data?.analysis ?? null,
    pending: pendingLinks.length,
    pendingLinks,
    refreshing:
      servingCache || list.isFetching || analysis.isFetching || (list.isSuccess && list.isStale),
    retry,
  };
};
