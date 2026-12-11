import React from 'react';
import { CloudOff } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { useAuth } from '@/context/AuthContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { useSyncQueueMonitor } from '@/features/rayen-import/hooks/useSyncQueueMonitor';
import { RayenSyncQueueDetails } from './RayenSyncQueueDetails';

const LOCAL_SYNC_QUEUE_PAGE_SIZE = 12;

interface LocalSyncQueueModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const LocalSyncQueueModal: React.FC<LocalSyncQueueModalProps> = ({ isOpen, onClose }) => {
  const { role } = useAuth();
  const [operationLimit, setOperationLimit] = React.useState(LOCAL_SYNC_QUEUE_PAGE_SIZE);
  const queue = useSyncQueueMonitor({
    enabled: isOpen,
    operationLimit: operationLimit + 1,
  });

  const isAdmin = isAdminAppRole(role);
  const totalQueued = queue.stats.pending + queue.stats.failed + queue.stats.conflict;
  const unavailable =
    queue.stats.readState === 'unavailable' ||
    queue.stats.recentOperationsReadState === 'unavailable';
  const hasItems = totalQueued > 0 || unavailable;

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Cola local de sincronización"
      icon={<CloudOff size={16} aria-hidden="true" />}
      headerIconColor="text-teal-700"
      size="md"
      dataTestId="local-sync-queue-modal"
    >
      <div className="space-y-3">
        {hasItems ? (
          <RayenSyncQueueDetails
            stats={queue.stats}
            operations={queue.operations.slice(0, operationLimit)}
            refresh={queue.refresh}
            working={false}
            isAdmin={isAdmin}
            pagination={{
              hasMore: queue.operations.length > operationLimit,
              onShowMore: () => setOperationLimit(limit => limit + LOCAL_SYNC_QUEUE_PAGE_SIZE),
            }}
          />
        ) : (
          <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-4 text-xs text-slate-600">
            No hay envíos pendientes ni detenidos en este equipo.
          </p>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => void queue.refresh()}
            className={buttonClassName('outline', 'sm')}
          >
            Actualizar
          </button>
          <button type="button" onClick={onClose} className={buttonClassName('primary', 'sm')}>
            Cerrar
          </button>
        </div>
      </div>
    </BaseModal>
  );
};
