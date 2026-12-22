import { useCallback } from 'react';
import { useUI } from '@/context/UIContext';
import { resetLocalDatabase } from '@/services/storage/indexeddb/indexedDbMaintenanceService';

/**
 * Exposes the local IndexedDB reset action behind a hook boundary so shared UI
 * components stay decoupled from storage maintenance services.
 */
export const useLocalDatabaseReset = (): (() => Promise<void>) => {
  const { confirm } = useUI();
  return useCallback(
    () =>
      resetLocalDatabase(message =>
        confirm({
          title: 'Reiniciar guardado local',
          message,
          confirmText: 'Reiniciar',
          cancelText: 'Cancelar',
          variant: 'danger',
        })
      ),
    [confirm]
  );
};
