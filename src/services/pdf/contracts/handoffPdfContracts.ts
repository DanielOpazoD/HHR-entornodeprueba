import type { DailyRecordHandoffPdfState as HandoffPdfRecord } from '@/types/domain/dailyRecordSlices';

export type HandoffPdfStaffingRecord = Pick<
  HandoffPdfRecord,
  | 'date'
  | 'nurses'
  | 'nurseName'
  | 'nursesDayShift'
  | 'nursesNightShift'
  | 'tensDayShift'
  | 'tensNightShift'
  | 'staffingDetailsV1'
  | 'handoffNightReceives'
>;

export type HandoffPdfPatientTableRecord = Pick<
  HandoffPdfRecord,
  'date' | 'beds' | 'activeExtraBeds'
>;
export type HandoffPdfMovementsRecord = Pick<
  HandoffPdfRecord,
  'date' | 'discharges' | 'transfers' | 'cma'
>;
export type HandoffPdfChecklistRecord = Pick<
  HandoffPdfRecord,
  'handoffSharedChecklist' | 'handoffDayChecklist' | 'handoffNightChecklist'
>;
export type HandoffPdfNovedadesRecord = Pick<
  HandoffPdfRecord,
  'handoffNovedadesDayShift' | 'handoffNovedadesNightShift'
>;
