/**
 * Contract for the bulk "Alta Administrativa" egreso report (Fase C).
 *
 * gestión de camas renders the day's discharges as a Jasper report. The extension downloads
 * and parses it in the background (bypassing CORS) into these plain rows. Unlike the by-RUN
 * lookup (Fase B), the report enumerates egresos WITHOUT knowing the RUNs beforehand, so it
 * also surfaces patients HHR never synced (admitted and discharged between two syncs) — and it
 * carries the discharge DESTINATION (domicilio / traslado) explicitly, which the JSON lacked.
 */

import type { DischargeKind } from '../mapping/dischargeMapping';

/** One egreso row as parsed from the report .xls by the extension. All fields are raw text. */
export interface EgresoReportRow {
  /** Patient RUN as printed (e.g. "12.345.678-9"). */
  run: string;
  /** Exact episode when this row comes from the per-patient fallback. */
  encounterId?: string;
  patientName: string;
  /** Bed label as printed by Rayen (e.g. "R2", "Neo2", "Cama 2"). */
  bedLabel: string;
  servicio: string;
  edad: string;
  /** Discharge destination text (e.g. "Domicilio", "Traslado a …"). */
  destino: string;
  motivo: string;
  /** Discharge datetime text (e.g. "09-07-2026 19:42"). */
  fechaEgreso: string;
  /** Principal discharge diagnosis (present once the extension parses that column). */
  diagnostico?: string;
  /** Rapa Nui stamp normalized from exact episode evidence (local or offset-bearing API/PDF). */
  correctedDay?: string;
  correctedTime?: string;
  /** Official Rapa Nui calendar day of that stamp; absent on rows from before it was carried. */
  correctedCalendarDay?: string;
  /** Exact admission stamp read from the per-episode statistical discharge report. */
  admissionDay?: string;
  admissionTime?: string;
  /** Exact condition from the per-episode report, when it was available. */
  dischargeStatus?: 'Vivo' | 'Fallecido';
  /** How HHR linked this report-only row to one clinical episode. */
  exactEpisodeVerification?: 'verified' | 'local-bed-turnover' | 'unverified';
  /** Internal D-1 identity evidence: this episode occupied the prior record's clinical crib. */
  fromClinicalCrib?: boolean;
}

const isEgresoReportRow = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    [
      'run',
      'patientName',
      'bedLabel',
      'servicio',
      'edad',
      'destino',
      'motivo',
      'fechaEgreso',
    ].every(field => typeof candidate[field] === 'string') &&
    (candidate.diagnostico === undefined || typeof candidate.diagnostico === 'string') &&
    (candidate.encounterId === undefined || typeof candidate.encounterId === 'string')
  );
};

export const isEgresoReportRows = (value: unknown): value is EgresoReportRow[] =>
  Array.isArray(value) && value.every(isEgresoReportRow);

/**
 * A report egreso that HHR never synced — its RUN is unknown to both the current census and the
 * snapshot. Surfaced in the preview for the nurse to review; never auto-applied, since the
 * patient never occupied an HHR bed here.
 */
export interface ReportEgreso {
  run: string;
  /** Exact hospitalization when the per-patient authority lookup supplied it. */
  encounterId?: string;
  patientName: string;
  bedLabel: string;
  destino: string;
  fechaEgreso: string;
  kind: DischargeKind;
  status: 'Vivo' | 'Fallecido';
  /** Raw age text from the report (e.g. "60 año(s), 3 mes(es)…"), for the discharge record. */
  edad?: string;
  /** Clinical service, mapped to the discharge record's specialty. */
  servicio?: string;
  /** Principal discharge diagnosis, when the report carries it. */
  diagnostico?: string;
  /** Normalized Rapa Nui egreso day + time exactly as printed by the statistical report. */
  correctedDay?: string;
  correctedTime?: string;
  correctedCalendarDay?: string;
  admissionDay?: string;
  admissionTime?: string;
  /**
   * The row belongs to a newborn in a clinical crib of an occupied HHR bed. Its movement is
   * recorded nested (like `DischargeEntry.associatedClinicalCrib`): the newborn never occupied
   * an independent bed, so it never contributes to the statistical egreso count.
   */
  fromClinicalCrib?: boolean;
}
