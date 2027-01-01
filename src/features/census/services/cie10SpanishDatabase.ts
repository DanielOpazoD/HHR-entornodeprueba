/**
 * CIE-10 Spanish Database
 *
 * Comprehensive CIE-10 codes with official Spanish descriptions.
 * Fetches data asynchronously from a static JSON file to prevent bundle bloat.
 */

import { recordOperationalErrorTelemetry } from '@/services/observability/operationalTelemetryOutcomeRecorder';
import { fetchWithTimeout } from '@/utils/fetchWithTimeout';

const CIE10_DATABASE_TIMEOUT_MS = 15_000;

export interface CIE10Entry {
  code: string;
  description: string;
  category?: string;
}

// La misma promesa cubre las lecturas simultáneas y conserva el resultado hasta recargar.
let fetchPromise: Promise<CIE10Entry[]> | null = null;

export const loadCIE10Database = (): Promise<CIE10Entry[]> => {
  fetchPromise ??= fetchWithTimeout('/data/cie10_spanish.json', {
    timeoutMs: CIE10_DATABASE_TIMEOUT_MS,
    timeoutMessage: 'La carga de la base CIE-10 tardó demasiado en responder.',
  })
    .then(response => {
      if (!response.ok) {
        throw new Error(`Failed to load CIE-10 database: ${response.statusText}`);
      }
      return response.json();
    })
    .then((data: unknown) => {
      if (!Array.isArray(data)) {
        throw new Error('La base local CIE-10 devolvió un formato no válido.');
      }
      return data as CIE10Entry[];
    })
    .catch(error => {
      fetchPromise = null;
      recordOperationalErrorTelemetry('integration', 'load_cie10_database', error, {
        code: 'cie10_database_load_failed',
        message: 'No fue posible cargar la base local CIE-10.',
        severity: 'warning',
        userSafeMessage: 'No fue posible cargar la base local de diagnosticos.',
      });
      throw error;
    });

  return fetchPromise;
};
