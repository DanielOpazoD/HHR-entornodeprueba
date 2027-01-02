import type { VitalStatus } from '@/features/census/controllers/vitalSignsView';

/** With the colours turned off by an admin, a value out of range reads like any other. */
export const visibleVitalStatus = (status: VitalStatus, colorsVisible: boolean): VitalStatus =>
  colorsVisible || status === 'neutral' ? status : 'normal';

/** One severity tone per vital status, so the census cell and its detail read the same. */
export const VITAL_STATUS_TEXT: Record<VitalStatus, string> = {
  neutral: 'text-slate-500',
  normal: 'text-slate-600',
  warn: 'text-amber-600',
  alert: 'text-red-600',
};

/** Reading cards in the detail: a tinted card for a value to review or to act on. */
export const VITAL_STATUS_CARD: Record<VitalStatus, string> = {
  neutral: 'border-slate-200 bg-slate-50',
  normal: 'border-slate-200 bg-slate-50',
  warn: 'border-amber-200 bg-amber-50',
  alert: 'border-red-200 bg-red-50',
};

/** SVG counterpart of `VITAL_STATUS_TEXT`. */
export const VITAL_STATUS_FILL: Record<VitalStatus, string> = {
  neutral: '#475569',
  normal: '#475569',
  warn: '#d97706',
  alert: '#dc2626',
};
