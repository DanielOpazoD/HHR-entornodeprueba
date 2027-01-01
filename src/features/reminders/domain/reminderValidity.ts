/**
 * Fecha de término que marca un aviso de vigencia indefinida. Es una fecha ISO válida y posterior a
 * cualquier otra, así que el esquema y la visibilidad por comparación de fechas la aceptan sin cambios.
 */
export const REMINDER_INDEFINITE_END_DATE = '9999-12-31';

export const isIndefiniteReminder = (endDate: string | null | undefined): boolean =>
  endDate === REMINDER_INDEFINITE_END_DATE;
