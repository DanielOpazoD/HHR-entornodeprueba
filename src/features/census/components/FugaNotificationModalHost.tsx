import React, { Suspense, useEffect, useMemo, useSyncExternalStore } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import {
  closeFugaNotificationModal,
  getFugaNotificationRequest,
  registerFugaNotificationHost,
  subscribeFugaNotificationHost,
} from './fugaNotificationHostStore';

const LazyFugaNotificationModal = lazyWithRetry(() =>
  import('./FugaNotificationModal').then(module => ({
    default: module.FugaNotificationModal,
  }))
);

/**
 * Shell-level host for FugaNotificationModal so minimized drafts survive
 * switching census days or navigating to another module, while still receiving
 * live same-day discharge corrections when the owning census day is active.
 */
export const FugaNotificationModalHost: React.FC = () => {
  useEffect(() => registerFugaNotificationHost(), []);

  const request = useSyncExternalStore(
    subscribeFugaNotificationHost,
    getFugaNotificationRequest,
    () => null
  );
  const currentRecord = useDailyRecordRecord();

  const liveDischargeItem = useMemo(() => {
    if (!request) return null;
    if (currentRecord && currentRecord.date === request.recordDate) {
      const updated = currentRecord.discharges?.find(
        item => item.id === request.dischargeItem.id && !item.deletedAt
      );
      if (updated) return updated;
    }
    return request.dischargeItem;
  }, [currentRecord, request]);

  if (!request || !liveDischargeItem) return null;

  return (
    <Suspense fallback={null}>
      <LazyFugaNotificationModal
        isOpen
        onClose={closeFugaNotificationModal}
        dischargeItem={liveDischargeItem}
        recordDate={request.recordDate}
        restoreSignal={request.openSignal}
      />
    </Suspense>
  );
};
