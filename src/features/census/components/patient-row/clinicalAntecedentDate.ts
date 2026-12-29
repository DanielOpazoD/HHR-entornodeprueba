/** HCC summary dates are local wall-clock values, often YYYYMMDD HH:mm. */
const parseClinicalAntecedentDate = (
  raw: string
): {
  year: string;
  month: string;
  day: string;
  hour?: string;
  minute?: string;
  sortKey: number;
} | null => {
  const match = raw.match(/^(\d{4})-?(\d{2})-?(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  if (!year || !month || !day) return null;
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  const h = hour === undefined ? 0 : Number(hour);
  const min = minute === undefined ? 0 : Number(minute);
  const sec = second === undefined ? 0 : Number(second);
  const calendar = new Date(Date.UTC(y, m - 1, d, 12));
  if (
    calendar.getUTCFullYear() !== y ||
    calendar.getUTCMonth() + 1 !== m ||
    calendar.getUTCDate() !== d ||
    (hour !== undefined && h > 23) ||
    (minute !== undefined && min > 59) ||
    (second !== undefined && sec > 59)
  ) {
    return null;
  }
  return {
    year,
    month,
    day,
    hour,
    minute,
    sortKey: Date.UTC(y, m - 1, d, h, min, sec),
  };
};

export const formatClinicalAntecedentDate = (raw: string): string => {
  const parsed = parseClinicalAntecedentDate(raw);
  if (!parsed) return raw;
  return `${parsed.day}-${parsed.month}-${parsed.year}${parsed.hour === undefined ? '' : ` ${parsed.hour}:${parsed.minute}`}`;
};

export const clinicalAntecedentDateSortKey = (raw: string): number | null =>
  parseClinicalAntecedentDate(raw)?.sortKey ?? null;
