/** Names, units and plain text of the vital signs window. Pure. */
import {
  formatVitalValue,
  type VitalMeasure,
  type VitalsHistoryCell,
  type VitalsHistoryRow,
} from './vitalSignsView';
import type { VitalsSummary } from './vitalsHistoryPeriod';

export type VitalSignKey = 'pa' | 'pam' | 'fc' | 'spo2' | 'temp' | 'fr' | 'eva' | 'hgt';

export const VITAL_SIGNS: ReadonlyArray<{
  key: VitalSignKey;
  label: string;
  unit: string;
  measure: VitalMeasure;
}> = [
  { key: 'pa', label: 'PA', unit: 'mmHg', measure: 'systolic' },
  { key: 'pam', label: 'PAM', unit: 'mmHg', measure: 'pam' },
  { key: 'fc', label: 'FC', unit: 'lpm', measure: 'fc' },
  { key: 'spo2', label: 'SatO₂', unit: '%', measure: 'spo2' },
  { key: 'temp', label: 'T°', unit: '°C', measure: 'temp' },
  { key: 'fr', label: 'FR', unit: 'rpm', measure: 'fr' },
  { key: 'eva', label: 'EVA', unit: '/10', measure: 'eva' },
  { key: 'hgt', label: 'HGT', unit: 'mg/dL', measure: 'hgt' },
];

/** Decimal comma, as the hospital writes it. */
export const showVital = (value: string): string => value.replace('.', ',');

export const showVitalNumber = (value: number): string => showVital(formatVitalValue(value));

/** Temperature keeps one decimal; every other average is a whole number. */
export const showVitalMean = (measure: VitalMeasure, summary: VitalsSummary): string =>
  measure === 'temp'
    ? showVital(summary.mean.toFixed(1))
    : showVitalNumber(Math.round(summary.mean));

export const showVitalRange = (summary: VitalsSummary): string =>
  `${showVitalNumber(summary.min)}–${showVitalNumber(summary.max)}`;

export const VITAL_DEVIATION_TEXT = { low: ', bajo rango', high: ', sobre rango' } as const;

export const vitalMark = (cell: VitalsHistoryCell | undefined): string =>
  cell?.deviation ? (cell.deviation === 'high' ? '▲' : '▼') : '';

/** One control as plain text, ready for a note: values only, without judging them. */
export const describeVitalsControl = (row: VitalsHistoryRow): string => {
  const readings = VITAL_SIGNS.flatMap(({ key, label, unit }) => {
    const cell = row.cells[key];
    return cell ? [`${label} ${showVital(cell.value)}${unit === '/10' ? '' : ' '}${unit}`] : [];
  });
  if (row.cells.ins) readings.push(`Insulina ${showVital(row.cells.ins.value)}`);
  return [`SV (${row.when}): ${readings.join(' · ')}`, row.observations?.trim()]
    .filter(Boolean)
    .join('. ');
};
