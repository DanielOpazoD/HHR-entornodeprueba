/** The totals of a fluid balance period in words: the boxes of the window, and the copied text. */
import {
  describeUrineRate,
  fluidDay,
  fluidHour,
  showMl,
  showSignedMl,
  type FluidContent,
  type FluidWindows,
} from './fluidBalanceWindows';

export const FLUID_CONTENT_NAME: Record<FluidContent, string> = {
  balance: 'Balance hídrico',
  urine: 'Diuresis',
  output: 'Egresos',
  intake: 'Ingresos',
  empty: 'Balance hídrico',
};

export interface FluidTotal {
  label: string;
  value: string;
  unit: string;
  note?: string;
}

/** Only what was recorded: one side alone is never shown as a balance. */
export const fluidTotals = (windows: FluidWindows, weightKg: number | null): FluidTotal[] => {
  const { content, intake, output, urine, net } = windows;
  const rate = describeUrineRate(windows, weightKg);
  const hours = Math.round(windows.urineHours ?? 0);
  const urineTotal = { label: 'Diuresis', value: showMl(urine), unit: 'ml' };
  const totals: FluidTotal[] = [];
  if (intake !== null) totals.push({ label: 'Ingresos', value: showMl(intake), unit: 'ml' });
  if (content === 'balance' || content === 'output')
    totals.push({ label: 'Egresos', value: showMl(output), unit: 'ml' });
  if (content === 'urine') {
    totals.push(urineTotal, {
      label: 'Por hora',
      value: rate.perHour,
      unit: 'ml/h',
      note: hours ? `en ${hours} h con registro` : undefined,
    });
    if (weightKg) totals.push({ label: 'Por peso', value: rate.perKg, unit: 'ml/kg/h' });
  } else if (urine !== null) {
    const perKg = weightKg ? ` · ${rate.perKg} ml/kg/h` : '';
    totals.push({ ...urineTotal, note: `${rate.perHour} ml/h${perKg}` });
  }
  if (content === 'balance')
    totals.push({ label: 'Balance', value: showSignedMl(net), unit: 'ml' });
  return totals;
};

export const joinFluidTotals = (totals: readonly FluidTotal[]): string =>
  totals
    .map(item => `${item.label} ${item.value} ${item.unit}${item.note ? ` (${item.note})` : ''}`)
    .join(', ');

/** Diuresis of the period that Eloísa does not have; empty without any. */
export const describeManualShare = ({ records }: Pick<FluidWindows, 'records'>): string => {
  const added = records.filter(record => record.manualId);
  const ml = added.reduce((total, record) => total + record.ml, 0);
  return added.length ? `incluye ${showMl(ml)} ml agregados en HHR` : '';
};

/** One line to paste elsewhere; away from the window, it also says what it does not cover. */
export const fluidSummaryText = (
  windows: FluidWindows,
  {
    periodName,
    weightKg,
    windowStart,
    readUntil,
  }: {
    periodName: string;
    weightKg: number | null;
    windowStart: string | null;
    readUntil?: number;
  }
): string =>
  `${[
    `${FLUID_CONTENT_NAME[windows.content]}, ${periodName}: ${joinFluidTotals(fluidTotals(windows, weightKg)) || 'sin registros'}`,
    describeManualShare(windows),
    windowStart === null
      ? 'sin lectura de Eloísa'
      : windows.cut && `Eloísa leída desde el ${fluidDay(Date.parse(`${windowStart}T00:00:00Z`))}`,
    readUntil !== undefined &&
      `Eloísa leída hasta el ${fluidDay(readUntil)} ${fluidHour(readUntil)}`,
  ]
    .filter(Boolean)
    .join(' · ')}.`;
