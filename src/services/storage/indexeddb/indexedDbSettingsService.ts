import { localPersistence } from '@/services/storage/localpersistence/localPersistenceService';
import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';

import { ensureDbReady, hospitalDB as db, isDatabaseInFallbackMode } from './indexedDbCore';

export const saveSettings = async (
  values: Record<string, unknown>
): Promise<'indexeddb' | 'localStorage' | undefined> => {
  const entries = Object.entries(values).map(([id, value]) => ({ id, value }));
  try {
    await ensureDbReady();
    if (isDatabaseInFallbackMode()) {
      for (const { id, value } of entries) localPersistence.settings.save(id, value);
      return 'localStorage';
    }
    await db.transaction('rw', db.settings, () => db.settings.bulkPut(entries));
    return 'indexeddb';
  } catch (error) {
    recordOperationalErrorTelemetry('indexeddb', 'indexeddb_save_setting', error, {
      code: 'indexeddb_save_setting_failed',
      message: 'No fue posible guardar la configuración local.',
      severity: 'warning',
      userSafeMessage: 'No fue posible guardar una configuracion local.',
      context: { settingIds: Object.keys(values).join(',') },
    });
    return undefined;
  }
};

export const getSetting = async <T>(id: string, defaultValue: T): Promise<T> => {
  try {
    await ensureDbReady();

    if (isDatabaseInFallbackMode()) {
      return localPersistence.settings.get(id, defaultValue);
    }

    const item = await db.settings.get(id);
    return item ? (item.value as T) : defaultValue;
  } catch (error: unknown) {
    if (
      error &&
      typeof error === 'object' &&
      (error as { name?: string }).name !== 'DatabaseClosedError'
    ) {
      recordOperationalErrorTelemetry('indexeddb', 'indexeddb_get_setting', error, {
        code: 'indexeddb_get_setting_failed',
        message: `No fue posible obtener la configuracion ${id}.`,
        severity: 'warning',
        userSafeMessage: 'No fue posible recuperar una configuracion local.',
        context: { settingId: id },
      });
    }
    return defaultValue;
  }
};
