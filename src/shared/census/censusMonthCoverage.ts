export const censusDatesThrough = (date: string): string[] =>
  Array.from(
    { length: Number(date.slice(8, 10)) },
    (_, i) => date.slice(0, 8) + String(i + 1).padStart(2, '0')
  );

export const censusMonthBlockReason = (
  records: readonly { date: string }[],
  through: string
): string | null => {
  const present = new Set(records.map(r => r.date));
  const missing = censusDatesThrough(through).filter(date => !present.has(date));
  return missing.length
    ? 'Envío bloqueado. Faltan registros del censo para ' +
        missing.map(date => date.split('-').reverse().join('-')).join(', ') +
        '.'
    : null;
};
