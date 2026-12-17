import {
  cancelRayenSyncBundleRequest,
  requestRayenSyncBundle,
} from '../bridge/rayenSnapshotBridge';

const SYNC_TIMEOUT_MS = 75_000;

/** Owns one correlated sync request so superseded or timed-out responses become inert. */
export const createRayenSyncRequestController = () => {
  let activeRequest: {
    requestId: string;
    runId: string;
    timeout: ReturnType<typeof setTimeout>;
  } | null = null;

  const cancel = (): void => {
    if (!activeRequest) return;
    const { timeout, requestId } = activeRequest;
    activeRequest = null;
    clearTimeout(timeout);
    cancelRayenSyncBundleRequest(requestId);
  };

  const start = (
    dateStart: string,
    dateEnd: string,
    runId: string,
    onTimeout: () => void
  ): string => {
    cancel();
    const requestId = requestRayenSyncBundle(dateStart, dateEnd);
    const timeout = setTimeout(() => {
      if (activeRequest?.requestId !== requestId) return;
      cancel();
      onTimeout();
    }, SYNC_TIMEOUT_MS);
    activeRequest = { requestId, runId, timeout };
    return requestId;
  };

  const getRunId = (requestId: string): string | null =>
    activeRequest?.requestId === requestId ? activeRequest.runId : null;

  return Object.freeze({ cancel, start, getRunId });
};

export type RayenSyncRequestController = ReturnType<typeof createRayenSyncRequestController>;
