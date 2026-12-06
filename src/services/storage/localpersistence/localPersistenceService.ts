import { DailyRecord } from '@/types/domain/dailyRecord';
import { safeJsonParse } from '@/utils/jsonUtils';
import { buildMonthRecordPrefix } from '@/utils/dateCoreUtils';

const SETTINGS_INDEX_KEY = 'hhr_fallback_settings_index';

const getSettingsIndex = (): string[] => readLocalStorageJson<string[]>(SETTINGS_INDEX_KEY, []);

const saveSettingsIndex = (keys: string[]): void => {
  writeLocalStorageJson(SETTINGS_INDEX_KEY, Array.from(new Set(keys)).sort());
};

const trackSettingKey = (key: string): void => {
  const keys = getSettingsIndex();
  if (!keys.includes(key)) {
    saveSettingsIndex([...keys, key]);
  }
};

const untrackSettingKey = (key: string): void => {
  const keys = getSettingsIndex();
  if (keys.includes(key)) {
    saveSettingsIndex(keys.filter(current => current !== key));
  }
};

const getRecords = (key: string): Record<string, DailyRecord> =>
  readLocalStorageJson<Record<string, DailyRecord>>(key, {});

const saveRecords = (key: string, records: Record<string, DailyRecord>): void => {
  writeLocalStorageJson(key, records);
};

const getSortedRecordValues = (records: Record<string, DailyRecord>): DailyRecord[] =>
  Object.values(records).sort((a, b) => b.date.localeCompare(a.date));

const createRecordStore = (key: string) => ({
  getAll: (): Record<string, DailyRecord> => getRecords(key),
  getForDate: (date: string): DailyRecord | null => getRecords(key)[date] || null,
  save: (record: DailyRecord): void => {
    const records = getRecords(key);
    records[record.date] = record;
    saveRecords(key, records);
  },
  deleteForDate: (date: string): void => {
    const records = getRecords(key);
    delete records[date];
    saveRecords(key, records);
  },
  clear: (): void => {
    if (!hasBrowserLocalStorage()) return;
    window.localStorage.removeItem(key);
  },
  getAllDates: (): string[] => Object.keys(getRecords(key)).sort().reverse(),
  getRecordsForMonth: (year: number, month: number): DailyRecord[] => {
    const prefix = buildMonthRecordPrefix(year, month);
    return getSortedRecordValues(getRecords(key)).filter(record => record.date.startsWith(prefix));
  },
  getRecordsRange: (startDate: string, endDate: string): DailyRecord[] =>
    getSortedRecordValues(getRecords(key)).filter(
      record => record.date >= startDate && record.date <= endDate
    ),
  getPreviousDayRecord: (currentDate: string): DailyRecord | null =>
    getClosestPreviousRecord(getRecords(key), currentDate),
});

export const STORAGE_KEY = 'hanga_roa_hospital_data';

const records = createRecordStore(STORAGE_KEY);

const settings = {
  get: <T>(id: string, defaultValue: T): T => {
    if (!hasBrowserLocalStorage()) return defaultValue;
    const raw = window.localStorage.getItem(id);
    if (raw == null) return defaultValue;
    return safeJsonParse<T>(raw, raw as T);
  },
  save: (id: string, value: unknown): void => {
    if (!hasBrowserLocalStorage()) return;
    if (value === null || value === undefined) {
      window.localStorage.removeItem(id);
      untrackSettingKey(id);
      return;
    }
    window.localStorage.setItem(id, JSON.stringify(value));
    trackSettingKey(id);
  },
  clearAll: (): void => {
    if (!hasBrowserLocalStorage()) return;
    const keys = getSettingsIndex();
    keys.forEach(key => window.localStorage.removeItem(key));
    window.localStorage.removeItem(SETTINGS_INDEX_KEY);
  },
};

export const localPersistence = {
  records,
  settings,
};

export const hasBrowserLocalStorage = (): boolean =>
  typeof window !== 'undefined' && !!window.localStorage;

export const readLocalStorageJson = <T>(key: string, fallback: T): T => {
  try {
    if (!hasBrowserLocalStorage()) return fallback;
    const data = window.localStorage.getItem(key);
    return data ? safeJsonParse<T>(data, fallback) : fallback;
  } catch {
    return fallback;
  }
};

export const writeLocalStorageJson = <T>(key: string, value: T): void => {
  if (!hasBrowserLocalStorage()) return;
  window.localStorage.setItem(key, JSON.stringify(value));
};

export const getClosestPreviousRecord = (
  records: Record<string, DailyRecord>,
  currentDate: string
): DailyRecord | null => {
  const dates = Object.keys(records).sort();
  let closestDate: string | null = null;

  for (const date of dates) {
    if (date < currentDate) {
      closestDate = date;
    } else {
      break;
    }
  }

  return closestDate ? (records[closestDate] ?? null) : null;
};
