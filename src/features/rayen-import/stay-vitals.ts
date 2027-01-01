/**
 * Every vital signs control of a stay, read from Eloísa on demand and only shown, never stored.
 * Light surface: it does not load census reconciliation or import runners.
 */
import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { requestHistoryScales } from './bridge/rayenImportBridge';
import { requestRayenExtensionHealth } from './bridge/extensionHealthBridge';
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
