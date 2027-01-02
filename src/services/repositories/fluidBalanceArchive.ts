/**
 * Permanent copy of each stay's fluid balance, one document per Eloísa encounter and without any
 * patient identity. Eloísa stays the source: a read replaces the days it covers whole, so its
 * corrections arrive, and every other day stays as it was. Nothing here deletes a day.
 */
import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { getHospitalPath, HOSPITAL_COLLECTIONS } from '@/constants/firestorePaths';
import {
  defaultFirebaseConfigRuntimeAdapter,
  type FirebaseConfigRuntimeAdapter,
} from '@/services/firebase-runtime/firebaseConfigRuntimeAdapter';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { onSessionChange } from '@/services/session/sessionStorageTransition';
import type { FluidBalanceRecord } from '@/types/domain/patient';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';

const DAY_MS = 86_400_000;
const READ_TIMEOUT_MS = 5_000;
/** Eloísa closes its window at midnight on its own clock, up to six hours ahead of Rapa Nui. */
const LAST_COMPLETE_HOUR = '18:00';

/** A day as it was last read, and the hospital moment until which that read could see it. */
export interface FluidDay {
  records: FluidBalanceRecord[];
  until: number;
}
export type FluidDays = Record<string, FluidDay>;

export interface FluidBalanceReading {
  /** Oldest first. */
  records: FluidBalanceRecord[];
  /** Entries Eloísa gave without a readable hour, kind or volume. */
  unread: number;
  /** First whole day of the read, `YYYY-MM-DD`. */
  windowStart: string;
}

export interface StoredFluidBalance {
  days: FluidDays;
  unread: number;
  weightKg: number | null;
}

// clinical-clock-allow instant-calendar-slice: a balance hour is the hospital wall clock anchored in UTC.
const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);

const endOf = (day: string): number => Date.parse(`${day}T00:00:00Z`) + DAY_MS;
const isComplete = (day: string, saved: FluidDay | undefined): boolean =>
  saved !== undefined && saved.until >= endOf(day);

/** The days a read covers whole; one it could only see in part never replaces a saved day. */
export const groupCompleteFluidDays = (
  { records, windowStart }: Pick<FluidBalanceReading, 'records' | 'windowStart'>,
  censusDate: string,
  now: Date = new Date()
): FluidDays => {
  const { iso: today, hhmm } = calendarStampInClinicalTimeZone(now);
  const next = addCalendarDays(censusDate, 1);
  const last =
    censusDate > today ? today : next === today && hhmm < LAST_COMPLETE_HOUR ? next : censusDate;
  const days: FluidDays = {};
  const clock = Date.parse(`${today}T${hhmm}:00Z`);
  for (let day = windowStart; day <= last; day = addCalendarDays(day, 1)) {
    days[day] = { records: [], until: Math.min(clock, endOf(day)) };
  }
  for (const record of records) days[dayOf(record.at)]?.records.push(record);
  return days;
};

/**
 * Saved days up to `lastDay` without a gap: a day nobody read, or read only until noon, must not
 * look like one without records.
 */
const savedRun = (days: FluidDays, lastDay: string): { first: string; last: string } | null => {
  const last = Object.keys(days)
    .filter(day => day <= lastDay)
    .sort()
    .at(-1);
  if (!last) return null;
  let first = last;
  for (
    let eve = addCalendarDays(first, -1);
    isComplete(eve, days[eve]);
    eve = addCalendarDays(eve, -1)
  ) {
    first = eve;
  }
  return { first, last };
};
const recordsBetween = (days: FluidDays, from: string, before: string): FluidBalanceRecord[] =>
  Object.keys(days)
    .filter(day => day >= from && day < before)
    .sort()
    .flatMap(day => days[day]!.records);

/** Eloísa gives up to a month; the saved days that end right where a read starts go before it. */
export const extendWithSavedDays = (
  reading: FluidBalanceReading,
  stored: StoredFluidBalance | null
): FluidBalanceReading => {
  const { windowStart } = reading;
  const eve = addCalendarDays(windowStart, -1);
  const first = stored && isComplete(eve, stored.days[eve]) && savedRun(stored.days, eve)?.first;
  if (!stored || !first) return reading;
  return {
    ...reading,
    windowStart: first,
    records: [...recordsBetween(stored.days, first, windowStart), ...reading.records],
  };
};

/** What is saved for a census, and the hospital moment until which it is known. */
export const readingFromSavedDays = (
  stored: StoredFluidBalance | null,
  censusDate: string
): (FluidBalanceReading & { readUntil: number }) | null => {
  const closing = addCalendarDays(censusDate, 1);
  const run = stored && savedRun(stored.days, closing);
  if (!stored || !run) return null;
  return {
    records: recordsBetween(stored.days, run.first, addCalendarDays(closing, 1)),
    unread: stored.unread,
    windowStart: run.first,
    readUntil: stored.days[run.last]!.until,
  };
};

const isRecord = (value: unknown): value is FluidBalanceRecord => {
  const record = value as Partial<FluidBalanceRecord> | null;
  return (
    typeof record?.key === 'string' &&
    Number.isFinite(record.at) &&
    (record.kind === 'in' || record.kind === 'out') &&
    typeof record.name === 'string' &&
    typeof record.isUrine === 'boolean' &&
    Number.isFinite(record.ml)
  );
};
const parseStored = (data: Record<string, unknown>): StoredFluidBalance => {
  const days: FluidDays = {};
  for (const [day, value] of Object.entries((data.days as object | undefined) ?? {})) {
    const { records, until } = (value ?? {}) as Partial<FluidDay>;
    // A day with an unreadable record is left out whole: a shorter sum would pass for the real one.
    if (Array.isArray(records) && records.every(isRecord) && Number.isFinite(until)) {
      days[day] = { records, until: until! };
    }
  }
  return {
    days,
    unread: typeof data.unread === 'number' ? data.unread : 0,
    weightKg: typeof data.weightKg === 'number' ? data.weightKg : null,
  };
};

/** What this tab already knows to be saved, so an unchanged read costs neither a read nor a write. */
const known = new Map<string, StoredFluidBalance | null>();
onSessionChange(() => known.clear());

const referenceTo = (encounterId: string, adapter: FirebaseConfigRuntimeAdapter) =>
  doc(adapter.getDb(), `${getHospitalPath()}/${HOSPITAL_COLLECTIONS.FLUID_BALANCES}`, encounterId);

/** The saved balance, `null` when there is none; rejects when it cannot be known. */
export const readSavedFluidBalance = async (
  encounterId: string,
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter,
  timeoutMs = READ_TIMEOUT_MS
): Promise<StoredFluidBalance | null> => {
  if (!isFirestoreEnabled()) throw new Error('Firestore no está disponible.');
  const session = guardAuthoringSession();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const snapshot = await Promise.race([
      Promise.resolve(adapter.readyFirestore).then(() => getDoc(referenceTo(encounterId, adapter))),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('El balance guardado no respondió.')), timeoutMs);
      }),
    ]);
    session.check();
    const stored = snapshot.exists() ? parseStored(snapshot.data()) : null;
    known.set(encounterId, stored);
    return stored;
  } finally {
    clearTimeout(timer);
  }
};

const write = async (
  encounterId: string,
  data: Record<string, unknown>,
  fields: string[],
  adapter: FirebaseConfigRuntimeAdapter
): Promise<void> => {
  const updatedBy = adapter.getAuth().currentUser?.uid;
  if (!updatedBy) throw new Error('La sesión no está activa.');
  await setDoc(
    referenceTo(encounterId, adapter),
    { ...data, encounterId, updatedAt: serverTimestamp(), updatedBy },
    { mergeFields: [...fields, 'encounterId', 'updatedAt', 'updatedBy'] }
  );
};

const signature = (day: FluidDay | undefined): string =>
  JSON.stringify(
    day?.records
      .map(({ key, at, kind, name, isUrine, ml }) => [key, at, kind, name, isUrine, ml].join('|'))
      .sort()
  ) ?? '';

/** Saves the days of a read that changed. Rules let census editors write; others are refused. */
export const saveFluidBalanceReading = async (
  encounterId: string,
  censusDate: string,
  reading: FluidBalanceReading,
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter
): Promise<void> => {
  const session = guardAuthoringSession();
  const days = groupCompleteFluidDays(reading, censusDate);
  const stored = known.has(encounterId)
    ? known.get(encounterId)!
    : await readSavedFluidBalance(encounterId, adapter);
  const read = Object.keys(days);
  // A stay without any balance needs no document.
  if (!stored && !reading.unread && read.every(day => days[day]!.records.length === 0)) return;
  // An open day without changes is not written again; once it ends it is, a single time.
  const changed = read.filter(
    day =>
      signature(days[day]) !== signature(stored?.days[day]) ||
      (isComplete(day, days[day]) && !isComplete(day, stored?.days[day]))
  );
  const coversAll = Object.keys(stored?.days ?? {}).every(day => day in days);
  const unread = coversAll ? reading.unread : Math.max(reading.unread, stored?.unread ?? 0);
  if ((!changed.length && unread === stored?.unread) || !session.isCurrent()) return;
  const written: FluidDays = Object.fromEntries(changed.map(day => [day, days[day]!]));
  await write(
    encounterId,
    { days: written, unread, readAt: serverTimestamp() },
    [...changed.map(day => `days.${day}`), 'unread', 'readAt'],
    adapter
  );
  if (!session.isCurrent()) return;
  const latest = known.get(encounterId) ?? stored;
  known.set(encounterId, {
    days: { ...latest?.days, ...written },
    unread,
    weightKg: latest?.weightKg ?? null,
  });
};

/** Saves the weight used to read the diuresis per kilogram; `null` takes it off. */
export const savePatientWeight = (
  encounterId: string,
  weightKg: number | null,
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter
): Promise<void> => write(encounterId, { weightKg }, ['weightKg'], adapter);
