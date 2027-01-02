/**
 * Vital signs controls and fluid balance of a stay, read from Eloísa on demand and only shown,
 * never stored.
 * Light surface: it does not load census reconciliation or import runners.
 */
import type { FluidBalanceRecord } from '@/types/domain/patient';
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { requestClinicalAuthorizationSnapshot } from './bridge/clinicalAuthorizationSnapshot';
import { requestHistoryScales } from './bridge/rayenImportBridge';
import { requestRayenExtensionHealth } from './bridge/extensionHealthBridge';
import { requestFluidBalance } from './bridge/patientClinicalBundleChannel';
import { listFluidBalance } from './mapping/parseFluidBalance';
import { mergeVitalSources, parseHistoryVitalSigns } from './mapping/parseHistoryVitalSigns';

const DAY_MS = 86_400_000;
/** A mistyped admission year must not ask Eloísa for decades. */
const MAX_LOOKBACK_DAYS = 400;

export interface StayVitalsRequest {
  encounterId: string;
  admissionDate: string;
  censusDate: string;
  /** What the census already holds: it stays authoritative and is never lost. */
  stored: PatientVitalSigns[];
}

export type StayVitalsResult =
  | { status: 'ready'; records: PatientVitalSigns[]; complete: boolean }
  | { status: 'error'; message: string };

export const readStayVitals = async (
  { encounterId, admissionDate, censusDate, stored }: StayVitalsRequest,
  signal?: AbortSignal
): Promise<StayVitalsResult> => {
  // Without the extension the history read would only end at its 55 s deadline.
  const { report } = await requestRayenExtensionHealth(undefined, { signal });
  if (!report) return { status: 'error', message: 'No se detecta la extensión de Eloísa.' };

  // The extension answers for whole days from the second one back, hence the two extra days.
  const today = calendarStampInClinicalTimeZone().iso;
  const elapsed = Math.round((Date.parse(today) - Date.parse(admissionDate)) / DAY_MS);
  const lookbackDays = Math.min(MAX_LOOKBACK_DAYS, Math.max(3, elapsed + 2));
  const result = await requestHistoryScales(
    encounterId,
    censusDate,
    { lookbackDays },
    undefined,
    signal
  );
  if (result.error) return { status: 'error', message: result.error };
  if (!result.vitalEvents) {
    return { status: 'error', message: 'La extensión instalada no entrega los signos vitales.' };
  }
  const read = parseHistoryVitalSigns(result.vitalEvents).filter(
    record => record.recordedDate >= admissionDate && record.recordedDate <= censusDate
  );
  return {
    status: 'ready',
    records: mergeVitalSources(stored, read),
    complete: Boolean(
      result.coverageWindowStartIsoDay && result.coverageWindowStartIsoDay <= admissionDate
    ),
  };
};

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
