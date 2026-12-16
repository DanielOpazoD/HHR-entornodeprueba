import React from 'react';
import { CloudOff } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { useAuth } from '@/context/AuthContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { useLocalSyncQueue } from './useLocalSyncQueue';
import { RayenSyncQueueDetails } from './RayenSyncQueueDetails';

interface LocalSyncQueueModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export const LocalSyncQueueModal: React.FC<LocalSyncQueueModalProps> = ({ isOpen, onClose }) => {
  const { role } = useAuth();
  const { hasDetails, details } = useLocalSyncQueue(isOpen ? 'details' : 'closed');
  const isAdmin = isAdminAppRole(role);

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
        {hasDetails ? (
          <RayenSyncQueueDetails {...details} working={false} isAdmin={isAdmin} />
        ) : (
          <p className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-4 text-xs text-slate-600">
            No hay envíos pendientes ni detenidos en este equipo.
          </p>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
          <button
            type="button"
            onClick={() => void details.refresh()}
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
