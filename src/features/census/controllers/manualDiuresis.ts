/** Diuresis typed in HHR: what can be saved, and how it joins the records of Eloísa. Pure. */
import type { ManualDiuresis } from '@/services/repositories/fluidBalanceArchive';
import type { VitalsDayHours } from '@/services/storage/tableConfigDefaults';
import type { FluidBalanceRecord } from '@/types/domain/patient';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import { balanceCloseOf, fluidDay, fluidHour, showMl } from './fluidBalanceWindows';

const ALIKE_MS = 3_600_000;
export const MAX_DIURESIS_ML = 5_000;

export interface DiuresisDraft {
  /** `YYYY-MM-DD` and `HH:mm` on the hospital clock, as the fields give them. */
  day: string;
  time: string;
  volume: string;
}

/** Now while the census is open; of a past one, only its day is known. */
export const newDiuresisDraft = (
  censusDate: string,
  dayHours: VitalsDayHours,
  now: Date = new Date()
): DiuresisDraft => {
  const { iso, hhmm } = calendarStampInClinicalTimeZone(now);
  const isOpen = Date.parse(`${iso}T${hhmm}:00Z`) < balanceCloseOf(censusDate, dayHours);
  return { day: isOpen ? iso : censusDate, time: isOpen ? hhmm : '', volume: '' };
};

/** Whole millilitres; a point is the thousands one, so "1.500" is never a millilitre and a half. */
const parseVolume = (text: string): number | null => {
  const clean = text.trim();
  if (!/^(\d{1,4}|\d\.\d{3})$/.test(clean)) return null;
  const ml = Number(clean.replace('.', ''));
  return ml <= MAX_DIURESIS_ML ? ml : null;
};

export const readDiuresisDraft = (
  { day, time, volume }: DiuresisDraft,
  {
    censusDate,
    admissionDate,
    dayHours,
    records,
    now = new Date(),
  }: {
    censusDate: string;
    admissionDate?: string;
    dayHours: VitalsDayHours;
    /** What is already shown, of either origin. */
    records: readonly FluidBalanceRecord[];
    now?: Date;
  }
): { at: number; ml: number } | { error: string } => {
  const at = Date.parse(`${day}T${time}:00Z`);
  if (!Number.isFinite(at)) return { error: 'Indica la fecha y la hora.' };
  const ml = parseVolume(volume);
  if (ml === null) return { error: `Indica un volumen entre 0 y ${showMl(MAX_DIURESIS_ML)} ml.` };
  const { iso, hhmm } = calendarStampInClinicalTimeZone(now);
  if (at > Date.parse(`${iso}T${hhmm}:00Z`)) return { error: 'Esa hora aún no llega.' };
  const close = balanceCloseOf(censusDate, dayHours);
  if (at >= close) {
    return { error: `Este censo llega hasta el ${fluidDay(close)} a las ${fluidHour(close)}.` };
  }
  if (admissionDate && day < admissionDate) return { error: 'Es anterior al ingreso.' };
  if (records.some(record => record.isUrine && record.at === at && record.ml === ml)) {
    return { error: 'Esa diuresis ya está registrada.' };
  }
  return { at, ml };
};

export const diuresisDayOf = ({ at }: Pick<FluidBalanceRecord, 'at'>): string => {
  // clinical-clock-allow instant-calendar-slice: a balance hour is the hospital wall clock anchored in UTC.
  return new Date(at).toISOString().slice(0, 10);
};

/**
 * Both origins in one list, oldest first. What Eloísa also has at the same minute and with the same
 * volume counts once; something close to it is counted and returned apart, for a person to decide.
 */
export const joinManualDiuresis = (
  records: readonly FluidBalanceRecord[],
  entries: readonly ManualDiuresis[]
): {
  records: FluidBalanceRecord[];
  alike: Array<{ manual: FluidBalanceRecord; eloisa: FluidBalanceRecord }>;
} => {
  const alike: Array<{ manual: FluidBalanceRecord; eloisa: FluidBalanceRecord }> = [];
  const added: FluidBalanceRecord[] = [];
  for (const { id, at, ml, isVoided } of entries) {
    if (isVoided) continue;
    const near = records.filter(
      record => record.isUrine && record.ml === ml && Math.abs(record.at - at) <= ALIKE_MS
    );
    if (near.some(record => record.at === at)) continue;
    const manual: FluidBalanceRecord = {
      key: `hhr-${id}`,
      manualId: id,
      at,
      kind: 'out',
      name: 'Diuresis',
      isUrine: true,
      ml,
    };
    added.push(manual);
    if (near[0]) alike.push({ manual, eloisa: near[0] });
  }
  return {
    records: added.length
      ? [...records, ...added].sort((left, right) => left.at - right.at)
      : [...records],
    alike,
  };
};
