const CHANNEL_NAME = 'hhr_records_sync_channel';

const TAB_ID: string =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `tab_${Math.random().toString(36).slice(2)}`;

export interface SyncDailyRecordStoreChangedDetail {
  dates?: string[];
  operation: 'save' | 'delete' | 'clear' | 'release';
  paths?: string[];
}

export type SyncBroadcastMessage = {
  type: 'DAILY_RECORD_STORE_CHANGED';
  detail: SyncDailyRecordStoreChangedDetail;
  tabId: string;
};

let channel: BroadcastChannel | null = null;

const isStoreChangedOperation = (
  operation: unknown
): operation is SyncDailyRecordStoreChangedDetail['operation'] =>
  operation === 'save' ||
  operation === 'delete' ||
  operation === 'clear' ||
  operation === 'release';

const isStoreChangedDetail = (detail: unknown): detail is SyncDailyRecordStoreChangedDetail => {
  if (!detail || typeof detail !== 'object') return false;
  const candidate = detail as Partial<SyncDailyRecordStoreChangedDetail>;
  if (!isStoreChangedOperation(candidate.operation)) return false;
  const isTextList = (list: unknown) =>
    list === undefined || (Array.isArray(list) && list.every(item => typeof item === 'string'));
  return isTextList(candidate.dates) && isTextList(candidate.paths);
};

const isSyncBroadcastMessage = (message: unknown): message is SyncBroadcastMessage => {
  if (!message || typeof message !== 'object') return false;
  const candidate = message as Partial<SyncBroadcastMessage>;
  return (
    candidate.type === 'DAILY_RECORD_STORE_CHANGED' &&
    typeof candidate.tabId === 'string' &&
    isStoreChangedDetail(candidate.detail)
  );
};

const registeredHandlers = new Set<(event: MessageEvent<unknown>) => void>();

const getChannel = (): BroadcastChannel | null => {
  if (typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    try {
      channel = new BroadcastChannel(CHANNEL_NAME);
      for (const handler of registeredHandlers) {
        channel.addEventListener('message', handler);
      }
    } catch {
      // empty-on-failure-allow optional-capability: BroadcastChannel unavailable; skip cross-tab notifications and retain local events.
      return null;
    }
  }
  return channel;
};

export const broadcastDailyRecordStoreChanged = (
  detail: SyncDailyRecordStoreChangedDetail
): void => {
  const activeChannel = getChannel();
  if (!activeChannel) return;
  try {
    activeChannel.postMessage({
      type: 'DAILY_RECORD_STORE_CHANGED',
      detail,
      tabId: TAB_ID,
    } satisfies SyncBroadcastMessage);
  } catch {
    // Channel may have been closed (e.g., bfcache/tab lifecycle); drop handle so next broadcast reopens it.
    channel = null;
  }
};

export const onSyncBroadcastMessage = (
  callback: (message: SyncBroadcastMessage) => void
): (() => void) => {
  const handler = (event: MessageEvent<unknown>) => {
    if (!isSyncBroadcastMessage(event.data)) return;
    if (event.data.tabId === TAB_ID) return;
    callback(event.data);
  };

  registeredHandlers.add(handler);
  const ch = getChannel();
  if (!ch) {
    registeredHandlers.delete(handler);
    return () => {};
  }

  return () => {
    registeredHandlers.delete(handler);
    channel?.removeEventListener('message', handler);
  };
};

export const resetSyncBroadcastChannelForTests = (): void => {
  channel?.close();
  channel = null;
  registeredHandlers.clear();
};
