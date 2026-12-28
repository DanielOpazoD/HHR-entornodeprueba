import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { SyncTaskContract } from '@/services/storage/syncQueueTypes';
import type {
  DailyRecordAuthorityCallableResponse,
  DailyRecordAuthorityRecordDelta,
} from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';

const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'prototype', 'constructor']);

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const isSameIsoTimestamp = (left: string | undefined, right: string | undefined): boolean => {
  if (!left || !right) return false;
  if (left === right) return true;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  return Number.isFinite(leftMs) && leftMs === rightMs;
};

const readRevision = (record: DailyRecord | undefined): number | undefined => {
  const revision = (record as { meta?: { revision?: unknown } } | undefined)?.meta?.revision;
  return typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0
    ? revision
    : undefined;
};

/**
 * Only request a delta response when the local base record carries an exact positive revision and
 * timestamp matching what the patch sends to the authority callable.
 */
export const canRequestAuthorityPatchDelta = (
  baseRecord: DailyRecord | undefined,
  syncContract: SyncTaskContract | undefined,
  expectedLastUpdated: string | undefined
): boolean => {
  const baseRevision = readRevision(baseRecord);
  if (baseRevision === undefined || !baseRecord?.lastUpdated) {
    return false;
  }
  return (
    syncContract?.baseRevision === baseRevision &&
    isSameIsoTimestamp(baseRecord.lastUpdated, expectedLastUpdated)
  );
};

const setValueAtImmutableDotPath = (
  root: Record<string, unknown>,
  path: string,
  value: unknown,
  clonedNodes: WeakSet<object>
): boolean => {
  const parts = path
    .split('.')
    .map(part => part.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.some(part => FORBIDDEN_PATH_SEGMENTS.has(part))) {
    return false;
  }

  let cursor: Record<string, unknown> = root;
  for (const part of parts.slice(0, -1)) {
    const existing = cursor[part];
    if (!isPlainObject(existing)) {
      const created: Record<string, unknown> = {};
      clonedNodes.add(created);
      cursor[part] = created;
      cursor = created;
    } else if (clonedNodes.has(existing)) {
      cursor = existing;
    } else {
      const shallowCopy: Record<string, unknown> = { ...existing };
      clonedNodes.add(shallowCopy);
      cursor[part] = shallowCopy;
      cursor = shallowCopy;
    }
  }

  const lastPart = parts[parts.length - 1];
  if (!lastPart) return false;
  cursor[lastPart] = value === undefined ? null : structuredClone(value);
  return true;
};

const isValidDelta = (value: unknown): value is DailyRecordAuthorityRecordDelta =>
  isPlainObject(value) &&
  typeof value.baseRevision === 'number' &&
  Number.isSafeInteger(value.baseRevision) &&
  value.baseRevision > 0 &&
  typeof value.baseLastUpdated === 'string' &&
  value.baseLastUpdated.length > 0 &&
  isPlainObject(value.values) &&
  Object.keys(value.values).length > 0;

/**
 * Reconstructs `recordState.record` from a compact delta response against `baseRecord`.
 * Fails closed (strips `recordState`) if the base revision, timestamp, or delta payload does not
 * match cleanly, letting the repository controller fall back to an authoritative server readback.
 */
export const reconstructAuthorityPatchResponse = (
  response: DailyRecordAuthorityCallableResponse,
  baseRecord: DailyRecord | undefined
): DailyRecordAuthorityCallableResponse => {
  const recordState = response?.recordState;
  if (!recordState || recordState.record) {
    return response;
  }

  const failClosed = (): DailyRecordAuthorityCallableResponse => ({
    ...response,
    recordState: undefined,
  });

  if (
    !baseRecord ||
    typeof recordState.lastUpdated !== 'string' ||
    !recordState.lastUpdated ||
    !isPlainObject(recordState.meta) ||
    !isValidDelta(recordState.delta)
  ) {
    return failClosed();
  }

  const baseRevision = readRevision(baseRecord);
  if (
    baseRevision !== recordState.delta.baseRevision ||
    !isSameIsoTimestamp(baseRecord.lastUpdated, recordState.delta.baseLastUpdated)
  ) {
    return failClosed();
  }

  const clonedNodes = new WeakSet<object>();
  const mutableView: Record<string, unknown> = { ...baseRecord };
  clonedNodes.add(mutableView);
  for (const [path, value] of Object.entries(recordState.delta.values)) {
    if (!setValueAtImmutableDotPath(mutableView, path, value, clonedNodes)) {
      return failClosed();
    }
  }
  const reconstructed: DailyRecord = Object.assign({ ...baseRecord }, mutableView, {
    lastUpdated: recordState.lastUpdated,
    meta: structuredClone(recordState.meta),
  });

  return {
    ...response,
    recordState: {
      lastUpdated: recordState.lastUpdated,
      meta: recordState.meta,
      record: reconstructed,
    },
  };
};

/**
 * Reconstructs `recordState.record` from a compact fullSave response (`acceptedAsSent: true`)
 * using the exact record sent by the client plus server-authoritative `lastUpdated` and `meta`.
 * Fails closed (strips `recordState`) if required metadata is absent or invalid.
 */
export const reconstructAuthorityFullSaveResponse = (
  response: DailyRecordAuthorityCallableResponse,
  sentRecord: DailyRecord | undefined
): DailyRecordAuthorityCallableResponse => {
  const recordState = response?.recordState;
  if (!recordState || recordState.record) {
    return response;
  }

  if (
    recordState.acceptedAsSent !== true ||
    !sentRecord ||
    typeof recordState.lastUpdated !== 'string' ||
    !recordState.lastUpdated ||
    !isPlainObject(recordState.meta)
  ) {
    return {
      ...response,
      recordState: undefined,
    };
  }

  const reconstructed: DailyRecord = Object.assign(
    { ...sentRecord },
    {
      lastUpdated: recordState.lastUpdated,
      meta: structuredClone(recordState.meta),
    }
  );

  return {
    ...response,
    recordState: {
      lastUpdated: recordState.lastUpdated,
      meta: recordState.meta,
      record: reconstructed,
    },
  };
};
