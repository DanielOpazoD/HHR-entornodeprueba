import { normalizeLabUnit } from '../controllers/labFormattingController';
import type { LabTrendPoint } from '@/types/domain/labAnalyticsTypes';

export const LINE_COLORS = ['#10b981', '#0ea5e9', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

export const DASH_PATTERNS = ['', '8 4', '4 4', '12 4 4 4', '2 4', '8 4 2 4'];

export const LABEL_OFFSETS = [
  { position: 'top' as const, dy: -10 },
  { position: 'bottom' as const, dy: 14 },
  { position: 'top' as const, dy: -22 },
  { position: 'bottom' as const, dy: 26 },
  { position: 'top' as const, dy: -34 },
  { position: 'bottom' as const, dy: 38 },
];

const SCALE_SPLIT_RATIO = 4;

export interface UnitVariableGroup {
  unit: string;
  vars: Record<string, LabTrendPoint[]>;
}

export interface SharedReferenceBand {
  min: number;
  max: number;
}

const labNumberFormatter = new Intl.NumberFormat('es-CL', {
  maximumFractionDigits: 6,
});

/** Formats chart values without turning 1071 into 1.1 or adding false precision. */
export const formatLabTrendValue = (value: number): string => labNumberFormatter.format(value);

/** Month/year on the axis; the tooltip retains the full date and time. */
export const formatLabTrendAxisDate = (date: string): string => {
  const [, month, year] = date.match(/^\d{1,2}\/(\d{1,2})\/(\d{4})(?:\s|$)/) ?? [];
  return month && year ? `${Number(month)}/${year.slice(-2)}` : date;
};

/** A shared band is valid only when every plotted variable has the same reference range. */
export const resolveSharedReferenceBand = (
  variables: Record<string, LabTrendPoint[]>
): SharedReferenceBand | null => {
  const ranges = Object.values(variables).flatMap(points =>
    points.map(point =>
      point.refMin != null &&
      point.refMax != null &&
      Number.isFinite(point.refMin) &&
      Number.isFinite(point.refMax) &&
      point.refMin <= point.refMax
        ? { min: point.refMin, max: point.refMax }
        : null
    )
  );
  const first = ranges[0];
  if (!first || ranges.some(range => range == null)) return null;
  return ranges.every(range => range?.min === first.min && range.max === first.max) ? first : null;
};

interface VariableMagnitudeEntry {
  name: string;
  pts: LabTrendPoint[];
  mag: number;
}

/**
 * Compute the representative magnitude of a variable (median of its max values).
 */
const varMagnitude = (points: LabTrendPoint[]): number => {
  const vals = points.map(point => Math.abs(point.value)).sort((a, b) => a - b);
  return vals[Math.floor(vals.length / 2)] || 0;
};

/** Cluster sorted items by magnitude ratio. Groups split when ratio exceeds threshold. */
const clusterByMagnitude = (
  sortedItems: VariableMagnitudeEntry[],
  ratio: number
): VariableMagnitudeEntry[][] => {
  let currentCluster: VariableMagnitudeEntry[] = [];
  const clusters: VariableMagnitudeEntry[][] = [currentCluster];
  let clusterMin = sortedItems[0]?.mag || 1;

  for (const item of sortedItems) {
    const r = (item.mag || 1) / (clusterMin || 1);
    if (r > ratio && currentCluster.length > 0) {
      currentCluster = [];
      clusters.push(currentCluster);
      clusterMin = item.mag || 1;
    }

    currentCluster.push(item);
    if (item.mag < clusterMin) clusterMin = item.mag;
  }

  return clusters;
};

/**
 * Group variables by unit, then further split by scale when values differ
 * drastically (e.g., Fosfatasa Alcalina ~500 vs GOT/GPT ~15 in the same U/L group).
 * This prevents small-value lines from being squished at the bottom.
 */
export const groupVariablesByScale = (
  variables: Record<string, LabTrendPoint[]>
): UnitVariableGroup[] => {
  const byUnit: Record<string, Record<string, LabTrendPoint[]>> = {};

  for (const [name, points] of Object.entries(variables)) {
    for (const point of points) {
      const unit = normalizeLabUnit(point.unit || '')
        .toLowerCase()
        .replace(/\s/g, '');
      const unitGroup = (byUnit[unit] ??= {});
      const varPoints = (unitGroup[name] ??= []);
      varPoints.push(point);
    }
  }

  const result: UnitVariableGroup[] = [];

  for (const unitVars of Object.values(byUnit)) {
    const displayUnit = normalizeLabUnit(Object.values(unitVars)[0]?.[0]?.unit || '');
    const entries = Object.entries(unitVars);

    if (entries.length <= 1) {
      result.push({ unit: displayUnit, vars: Object.fromEntries(entries) });
      continue;
    }

    const withMag = entries.map(([name, pts]) => ({ name, pts, mag: varMagnitude(pts) }));
    withMag.sort((a, b) => a.mag - b.mag);

    const clusters = clusterByMagnitude(withMag, SCALE_SPLIT_RATIO);

    for (const cluster of clusters) {
      const vars: Record<string, LabTrendPoint[]> = {};
      for (const { name, pts } of cluster) vars[name] = pts;
      result.push({ unit: displayUnit, vars });
    }
  }

  return result;
};

/** Sort date strings that start with DD/MM/YYYY. */
export const sortByDate = (a: string, b: string): number => {
  const isoA = a.replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1');
  const isoB = b.replace(/(\d{2})\/(\d{2})\/(\d{4})/, '$3-$2-$1');
  return isoA.localeCompare(isoB);
};
