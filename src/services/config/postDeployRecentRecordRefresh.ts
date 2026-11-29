import { guardAuthoringSession } from '@/services/session/authoringSession';
import { recordOperationalTelemetry } from '@/services/observability/operationalTelemetryRecorder';
import type { DailyRecordQueryResult } from '@/services/repositories/contracts/dailyRecordQueries';
import { getTodayISO } from '@/utils/dateCoreUtils';

export const POST_DEPLOY_RECENT_RECORD_REFRESH_KEY = 'hhr_post_deploy_recent_record_refresh_v1';

const POST_DEPLOY_RECENT_RECORD_REFRESH_MARKER_VERSION = 1;

export interface PostDeployRecentRecordRefreshMarker {
  version: typeof POST_DEPLOY_RECENT_RECORD_REFRESH_MARKER_VERSION;
  reason: 'version-change';
  fromVersion: string;
  toVersion: string;
  createdAt: string;
}

export type PostDeployRecentRecordRefreshStatus =
  | 'no_marker'
  | 'interrupted'
  | 'completed'
  | 'failed';

export interface PostDeployRecentRecordRefreshResult {
  status: PostDeployRecentRecordRefreshStatus;
  dates: string[];
  marker: PostDeployRecentRecordRefreshMarker | null;
  error?: unknown;
}

interface CreateMarkerParams {
  fromVersion: string;
  toVersion: string;
  now?: Date;
}

interface ExecutePostDeployRecentRecordRefreshParams {
  todayDateString?: string;
  readMarker?: () => PostDeployRecentRecordRefreshMarker | null;
  clearMarker?: () => void;
  readRemoteRecord: (date: string) => Promise<DailyRecordQueryResult>;
}

const canUseBrowserStorage = (): boolean =>
  typeof window !== 'undefined' && typeof localStorage !== 'undefined';

const formatIsoLocalDate = (date: Date): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
};

const getPreviousIsoDate = (dateString: string): string => {
  const [year = NaN, month = NaN, day = NaN] = dateString.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() - 1);
  return formatIsoLocalDate(date);
};

export const resolvePostDeployRecentRecordRefreshDates = (
  todayDateString: string = getTodayISO()
): string[] => [todayDateString, getPreviousIsoDate(todayDateString)];

const isPostDeployRecentRecordRefreshMarker = (
  value: unknown
): value is PostDeployRecentRecordRefreshMarker => {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const candidate = value as Partial<PostDeployRecentRecordRefreshMarker>;
  return (
    candidate.version === POST_DEPLOY_RECENT_RECORD_REFRESH_MARKER_VERSION &&
    candidate.reason === 'version-change' &&
    typeof candidate.fromVersion === 'string' &&
    candidate.fromVersion.trim().length > 0 &&
    typeof candidate.toVersion === 'string' &&
    candidate.toVersion.trim().length > 0 &&
    typeof candidate.createdAt === 'string' &&
    candidate.createdAt.trim().length > 0
  );
};

export const writePostDeployRecentRecordRefreshMarker = ({
  fromVersion,
  toVersion,
  now = new Date(),
}: CreateMarkerParams): void => {
  if (!canUseBrowserStorage()) {
    return;
  }

  const marker: PostDeployRecentRecordRefreshMarker = {
    version: POST_DEPLOY_RECENT_RECORD_REFRESH_MARKER_VERSION,
    reason: 'version-change',
    fromVersion,
    toVersion,
    createdAt: now.toISOString(),
  };

  localStorage.setItem(POST_DEPLOY_RECENT_RECORD_REFRESH_KEY, JSON.stringify(marker));
};

export const readPostDeployRecentRecordRefreshMarker =
  (): PostDeployRecentRecordRefreshMarker | null => {
    if (!canUseBrowserStorage()) {
      return null;
    }

    const raw = localStorage.getItem(POST_DEPLOY_RECENT_RECORD_REFRESH_KEY);
    if (!raw) {
      return null;
    }

    try {
      const parsed = JSON.parse(raw) as unknown;
      if (isPostDeployRecentRecordRefreshMarker(parsed)) {
        return parsed;
      }
    } catch {
      // Invalid marker payloads are cleared below and never trusted.
    }

    localStorage.removeItem(POST_DEPLOY_RECENT_RECORD_REFRESH_KEY);
    return null;
  };

export const clearPostDeployRecentRecordRefreshMarker = (): void => {
  if (!canUseBrowserStorage()) {
    return;
  }

  localStorage.removeItem(POST_DEPLOY_RECENT_RECORD_REFRESH_KEY);
};

const recordPostDeployRefreshTelemetry = (
  status: Exclude<PostDeployRecentRecordRefreshStatus, 'no_marker'>,
  result: Omit<PostDeployRecentRecordRefreshResult, 'status'>
): void => {
  recordOperationalTelemetry(
    {
      category: 'daily_record',
      operation: 'post_deploy_recent_record_refresh',
      // An attempt that did not finish keeps its marker and runs again by itself: nobody has to
      // act on it, so it is never reported as a failure. A read overtaken by another reader of the
      // day is one such case: it does not prove the day was refreshed, and the next attempt does.
      status: status === 'completed' ? 'success' : 'degraded',
      issues: status === 'completed' ? [] : [status],
      context: {
        dates: result.dates,
        marker: result.marker
          ? {
              fromVersion: result.marker.fromVersion,
              toVersion: result.marker.toVersion,
              createdAt: result.marker.createdAt,
            }
          : null,
      },
    },
    { allowSuccess: true }
  );
};

export const executePostDeployRecentRecordRefresh = async ({
  todayDateString = getTodayISO(),
  readMarker = readPostDeployRecentRecordRefreshMarker,
  clearMarker = clearPostDeployRecentRecordRefreshMarker,
  readRemoteRecord,
}: ExecutePostDeployRecentRecordRefreshParams): Promise<PostDeployRecentRecordRefreshResult> => {
  const session = guardAuthoringSession();
  const isCurrentSession = () => session.isCurrent();
  const marker = readMarker();
  const dates = resolvePostDeployRecentRecordRefreshDates(todayDateString);

  if (!marker) {
    return {
      status: 'no_marker',
      dates,
      marker: null,
    };
  }

  const interrupted = (): PostDeployRecentRecordRefreshResult => ({
    status: 'interrupted',
    dates,
    marker,
  });

  try {
    for (const date of dates) {
      if (!isCurrentSession()) return interrupted();
      // Use the same read and admission as the open census, including pending edits.
      const { runtime } = await readRemoteRecord(date);
      if (!isCurrentSession()) return interrupted();
      if (!runtime.serverConfirmed) {
        const result = { status: 'failed' as const, dates, marker };
        recordPostDeployRefreshTelemetry(result.status, result);
        return result;
      }
    }

    if (!isCurrentSession()) return interrupted();
    clearMarker();
    const result = {
      status: 'completed' as const,
      dates,
      marker,
    };
    recordPostDeployRefreshTelemetry(result.status, result);
    return result;
  } catch (error) {
    if (!isCurrentSession()) return interrupted();
    const result = {
      status: 'failed' as const,
      dates,
      marker,
      error,
    };
    recordPostDeployRefreshTelemetry(result.status, result);
    return result;
  }
};
