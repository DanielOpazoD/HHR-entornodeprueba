/**
 * Permanent copy of each stay's fluid balance, one document per Eloísa encounter and without any
 * patient identity. Eloísa stays the source: a read replaces the days it covers whole, so its
 * corrections arrive, and every other day stays as it was. Nothing here deletes a day. Diuresis
 * added by hand in HHR goes apart from the days, so no read of Eloísa can replace it.
 */
import { doc, getDoc, runTransaction, serverTimestamp, setDoc } from 'firebase/firestore';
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
const MANUAL_TIMEOUT_MS = 10_000;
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

/** A diuresis typed in HHR. It is never rewritten: a mistake is voided and added again. */
export interface ManualDiuresis {
  id: string;
  /** Hospital wall clock anchored in UTC. */
  at: number;
  ml: number;
  isVoided: boolean;
}

export interface StoredFluidBalance {
  days: FluidDays;
  unread: number;
  weightKg: number | null;
  manual: ManualDiuresis[];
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
const parseManual = (value: unknown): ManualDiuresis[] =>
  Object.entries((value as object | undefined) ?? {}).flatMap(([id, entry]) => {
    const { at, ml, voidedAt } = (entry ?? {}) as Record<string, unknown>;
    return Number.isFinite(at) && Number.isFinite(ml)
      ? [{ id, at: at as number, ml: ml as number, isVoided: voidedAt !== undefined }]
      : [];
  });

/** Entries are only added and voided, so joining two readings in any order gives the latest. */
export const mergeManualDiuresis = (
  ...readings: ReadonlyArray<readonly ManualDiuresis[]>
): ManualDiuresis[] => {
  const merged = new Map<string, ManualDiuresis>();
  for (const entry of readings.flat()) {
    const isVoided = entry.isVoided || Boolean(merged.get(entry.id)?.isVoided);
    merged.set(entry.id, { ...entry, isVoided });
  }
  return [...merged.values()].sort((left, right) => left.at - right.at);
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
    manual: parseManual(data.manual),
  };
};

/** What this tab already knows to be saved, so an unchanged read costs neither a read nor a write. */
const known = new Map<string, StoredFluidBalance | null>();
onSessionChange(() => known.clear());

const referenceTo = (encounterId: string, adapter: FirebaseConfigRuntimeAdapter) =>
  doc(adapter.getDb(), `${getHospitalPath()}/${HOSPITAL_COLLECTIONS.FLUID_BALANCES}`, encounterId);

const withTimeout = async <T>(work: Promise<T>, timeoutMs: number, message: string): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** The saved balance, `null` when there is none; rejects when it cannot be known. */
export const readSavedFluidBalance = async (
  encounterId: string,
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter,
  timeoutMs = READ_TIMEOUT_MS
): Promise<StoredFluidBalance | null> => {
  if (!isFirestoreEnabled()) throw new Error('Firestore no está disponible.');
  const session = guardAuthoringSession();
  const snapshot = await withTimeout(
    Promise.resolve(adapter.readyFirestore).then(() => getDoc(referenceTo(encounterId, adapter))),
    timeoutMs,
    'El balance guardado no respondió.'
  );
  session.check();
  const stored = snapshot.exists() ? parseStored(snapshot.data()) : null;
  known.set(encounterId, stored);
  return stored;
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
    manual: latest?.manual ?? [],
  });
};

/** Saves the weight used to read the diuresis per kilogram; `null` takes it off. */
export const savePatientWeight = (
  encounterId: string,
  weightKg: number | null,
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter
): Promise<void> => write(encounterId, { weightKg }, ['weightKg'], adapter);

/**
 * Changes one manual entry and returns all of them. A transaction needs the server: without
 * connection it fails instead of staying queued, and repeating one that did arrive changes nothing.
 */
const changeManual = async (
  encounterId: string,
  id: string,
  change: (
    entry: Record<string, unknown> | undefined,
    uid: string
  ) => Record<string, unknown> | null,
  adapter: FirebaseConfigRuntimeAdapter
): Promise<ManualDiuresis[]> => {
  if (!isFirestoreEnabled()) throw new Error('Firestore no está disponible.');
  const session = guardAuthoringSession();
  const work = async () => {
    await adapter.readyFirestore;
    session.check();
    return runTransaction(adapter.getDb(), async transaction => {
      const reference = referenceTo(encounterId, adapter);
      const snapshot = await transaction.get(reference);
      session.check();
      const uid = adapter.getAuth().currentUser?.uid;
      if (!uid) throw new Error('La sesión no está activa.');
      const manual = (snapshot.data()?.manual ?? {}) as Record<string, Record<string, unknown>>;
      const fields = change(manual[id], uid);
      if (!fields) return parseManual(manual);
      transaction.set(
        reference,
        {
          encounterId,
          manual: { [id]: fields },
          manualId: id,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        },
        {
          mergeFields: [
            ...Object.keys(fields).map(field => `manual.${id}.${field}`),
            'manualId',
            'encounterId',
            'updatedAt',
            'updatedBy',
          ],
        }
      );
      return parseManual({ ...manual, [id]: { ...manual[id], ...fields } });
    });
  };
  const entries = await withTimeout(work(), MANUAL_TIMEOUT_MS, 'Firebase no respondió.');
  session.check();
  return entries;
};

export const addManualDiuresis = (
  encounterId: string,
  { id, at, ml }: Pick<ManualDiuresis, 'id' | 'at' | 'ml'>,
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter
): Promise<ManualDiuresis[]> =>
  changeManual(
    encounterId,
    id,
    (entry, uid) => (entry ? null : { at, ml, createdAt: serverTimestamp(), createdBy: uid }),
    adapter
  );

/** It stops counting; who added it, who took it off and when stay written. */
export const voidManualDiuresis = (
  encounterId: string,
  id: string,
  adapter: FirebaseConfigRuntimeAdapter = defaultFirebaseConfigRuntimeAdapter
): Promise<ManualDiuresis[]> =>
  changeManual(
    encounterId,
    id,
    (entry, uid) =>
      !entry || entry.voidedAt ? null : { voidedAt: serverTimestamp(), voidedBy: uid },
    adapter
  );
