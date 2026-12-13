export const censusDatesThrough = (date: string): string[] =>
  Array.from(
    { length: Number(date.slice(8, 10)) },
    (_, i) => date.slice(0, 8) + String(i + 1).padStart(2, '0')
  );

export const missingCensusDates = (records: readonly { date: string }[], through: string) => {
  const present = new Set(records.map(r => r.date));
  return censusDatesThrough(through).filter(date => !present.has(date));
};

export const censusMonthBlockReason = (
  records: readonly { date: string }[],
  through: string,
  action: 'Envío' | 'Respaldo' = 'Envío'
): string | null => {
  const missing = missingCensusDates(records, through);
  return missing.length
    ? action +
        ' bloqueado. Faltan registros del censo para ' +
        missing.map(date => date.split('-').reverse().join('-')).join(', ') +
        '.'
    : null;
};
