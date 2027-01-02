/**
 * Fluid balance of a stay, read from Eloísa on demand. Whoever asks for it decides what to keep.
 * Light surface: it does not load census reconciliation or import runners.
 */
import type { FluidBalanceRecord } from '@/types/domain/patient';
import { requestClinicalAuthorizationSnapshot } from './bridge/clinicalAuthorizationSnapshot';
import { requestRayenExtensionHealth } from './bridge/extensionHealthBridge';
import { requestFluidBalance } from './bridge/patientClinicalBundleChannel';
import { listFluidBalance } from './mapping/parseFluidBalance';

export interface StayFluidBalance {
  /** Oldest first. */
  records: FluidBalanceRecord[];
  /** Entries left out of every sum because Eloísa did not give a readable hour, kind or volume. */
  unread: number;
  /** First whole day the read covers, `YYYY-MM-DD`. */
  windowStart: string;
}

export const readStayFluidBalance = async (
  {
    encounterId,
    censusDate,
    lookbackDays,
  }: { encounterId: string; censusDate: string; lookbackDays: number },
  signal?: AbortSignal
): Promise<({ status: 'ready' } & StayFluidBalance) | { status: 'error'; message: string }> => {
  const { report } = await requestRayenExtensionHealth(undefined, { signal });
  if (!report) return { status: 'error', message: 'No se detecta la extensión de Eloísa.' };
  if (!report.capabilities?.includes('fluid-balance-entries')) {
    return {
      status: 'error',
      message: 'Actualiza la extensión de Eloísa para ver el balance por horas.',
    };
  }
  const read = () => requestFluidBalance(encounterId, censusDate, lookbackDays, signal);
  let result = await read();
  if (result.errorCode === 'episode_not_authorized') {
    // The extension allows each tab the patients of its last census read, for five minutes only.
    const census = await requestClinicalAuthorizationSnapshot(
      signal ?? new AbortController().signal
    );
    // An incomplete census still renews the permit for the patients it did read.
    result = await read();
    if (result.errorCode === 'episode_not_authorized') {
      return {
        status: 'error',
        message: census
          ? 'Eloísa no muestra a este paciente entre los hospitalizados de tu sesión.'
          : 'No se pudo leer el censo de Eloísa. Revisa la conexión y vuelve a intentar.',
      };
    }
  }
  if (result.error) return { status: 'error', message: result.error };
  return {
    status: 'ready',
    ...listFluidBalance(result.entries),
    windowStart: result.windowStart || censusDate,
  };
};
