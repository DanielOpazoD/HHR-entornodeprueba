/**
 * MINSAL/DEIS Statistics Types
 * Types for Chilean Ministry of Health hospital statistics
 * Based on DEIS (Departamento de Estadísticas e Información de Salud) standards
 */

import type { Specialty } from '@/types/domain/patientClassification';
import type { MinsalMovementKind } from '@/types/domain/minsal';

/**
 * Date range preset options for statistics filtering
 */
export type DateRangePreset =
  | 'today'
  | 'last7days'
  | 'lastMonth'
  | 'currentMonth'
  | 'yearToDate'
  | 'last3Months'
  | 'last6Months'
  | 'last12Months'
  | 'custom';

export interface AnalyticsSpecialtyReclassificationRecord {
  date: string;
  movementKind: MinsalMovementKind;
  movementId: string;
  originalSpecialty: Specialty | string;
  reportingSpecialty: Specialty | string | null;
  active: boolean;
  updatedAt: string;
  updatedByUid?: string | null;
  updatedByEmail?: string | null;
  updatedByName?: string | null;
  clientIp?: string | null;
  userAgent?: string | null;
}

export type AnalyticsDataQualityIssueSeverity = 'critico' | 'advertencia' | 'info';

export interface AnalyticsDataQualityIssue {
  reclassify?: { date: string; movementId: string; movementKind: MinsalMovementKind };
  id: string;
  severity: AnalyticsDataQualityIssueSeverity;
  title: string;
  description: string;
  date?: string;
  movementKind?: MinsalMovementKind | 'bed';
  movementId?: string;
  patientName?: string;
  rut?: string;
}

export interface MinsalComparisonMetric {
  current: number;
  previous: number | null;
  absoluteDelta: number | null;
  relativeDelta: number | null;
  direction: 'up' | 'down' | 'flat' | 'unavailable';
}

export interface MinsalComparisonSummary {
  periodStart: string;
  periodEnd: string;
  previousPeriodStart: string;
  previousPeriodEnd: string;
  tasaOcupacion: MinsalComparisonMetric;
  egresosTotal: MinsalComparisonMetric;
  promedioDiasEstada: MinsalComparisonMetric;
  cmaTotal: MinsalComparisonMetric;
  mortalidadHospitalaria: MinsalComparisonMetric;
}

/**
 * Type of indicator for specialty traceability
 */
export type SpecialtyTraceabilityType =
  'dias-cama' | 'egresos' | 'fallecidos' | 'traslados' | 'aerocardal' | 'fach' | 'cma' | 'estada';

/**
 * Configuration for date range selection
 */
export interface DateRangeConfig {
  preset: DateRangePreset;
  startDate?: string;
  endDate?: string;
  currentYearMonth?: number;
}

/**
 * Labels for date range presets (Spanish)
 */
export const DATE_RANGE_LABELS: Record<DateRangePreset, string> = {
  today: 'Hoy',
  last7days: 'Últimos 7 días',
  lastMonth: 'Últimos 30 días',
  currentMonth: 'Mes actual',
  yearToDate: 'Inicio de año',
  last3Months: 'Últimos 3 meses',
  last6Months: 'Últimos 6 meses',
  last12Months: 'Últimos 12 meses',
  custom: 'Personalizado',
};
