import type { DailyRecord } from '@/types/domain/dailyRecord';

/**
 * A reconciliation that stops on purpose. Its message is written for the person who syncs; any
 * other error raised while planning is a technical failure whose text only the administrator sees.
 */
export class RayenPlanningStop extends Error {}

export const assertPreviousCensusDate = (day: string, record: DailyRecord | null): void => {
  if (record && record.date !== day) {
    throw new RayenPlanningStop(
      'El censo previo quedó por verificar porque la fecha recibida no corresponde. Vuelve a sincronizar.'
    );
  }
};
