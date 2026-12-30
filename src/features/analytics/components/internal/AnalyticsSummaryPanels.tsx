import React from 'react';
import { SpecialtySelect, MOVEMENT_LABELS } from './SpecialtyReportingControls';
import type { ReclassificationTarget } from '../../controllers/analyticsSpecialtyReclassificationController';

import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import type { SpecialtyReclassification } from '@/types/domain/minsal';
import type {
  AnalyticsDataQualityIssue,
  MinsalComparisonMetric,
  MinsalComparisonSummary,
} from '@/features/analytics/types/minsalTypes';

const formatDelta = (value: number | null): string =>
  value === null ? '--' : `${value > 0 ? '+' : ''}${value.toFixed(1)}`;

export const AnalyticsComparisonPanel: React.FC<{
  comparison: MinsalComparisonSummary | null;
}> = ({ comparison }) => (
  <div className="rounded-xl border border-slate-200 bg-white p-4">
    <h3 className="mb-3 text-sm font-semibold text-slate-900">Comparación con período anterior</h3>
    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
      {comparison
        ? (
            [
              ['Ocupación', comparison.tasaOcupacion],
              ['Egresos', comparison.egresosTotal],
              ['Estada', comparison.promedioDiasEstada],
              ['CMA', comparison.cmaTotal],
              ['Mortalidad', comparison.mortalidadHospitalaria],
            ] as Array<[string, MinsalComparisonMetric]>
          ).map(([label, metric]) => (
            <div key={label} className="rounded-lg border border-slate-200/80 bg-slate-50/50 p-3">
              <div className="text-[11px] font-medium text-slate-500">{label}</div>
              <div className="mt-0.5 text-lg font-semibold tabular-nums text-slate-900">
                {formatDelta(metric.absoluteDelta)}
              </div>
              <div className="text-[11px] tabular-nums text-slate-500">
                {metric.previous === null
                  ? 'Sin período comparable'
                  : `${formatDelta(metric.relativeDelta)}%`}
              </div>
            </div>
          ))
        : null}
    </div>
  </div>
);

export const AnalyticsTraceabilityPanel: React.FC<{
  dataQualityIssues: AnalyticsDataQualityIssue[];
  hasRecords: boolean;
  isSaving: boolean;
  onReclassify?: (row: ReclassificationTarget, specialty: string) => void;
  reclassifications: SpecialtyReclassification[];
  reclassificationsError?: string | null;
  isReclassificationsVerified?: boolean;
  onOpenCensusDate?: (date: string) => void;
}> = ({
  dataQualityIssues,
  hasRecords,
  isSaving,
  onReclassify,
  reclassifications,
  reclassificationsError = null,
  isReclassificationsVerified = reclassificationsError === null,
  onOpenCensusDate,
}) => {
  const visible = dataQualityIssues.filter(issue =>
    issue.reclassify ? onReclassify && isReclassificationsVerified : onOpenCensusDate && issue.date
  );
  return (
    <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="mb-3 text-sm font-semibold text-slate-900">Calidad de datos</h3>
        {visible.length ? (
          visible.map(issue => (
            <div
              key={issue.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2 border-b border-slate-100 text-sm"
            >
              <div>
                <p
                  className={
                    issue.severity === 'critico'
                      ? 'font-semibold text-amber-900'
                      : 'font-semibold text-slate-800'
                  }
                >
                  {issue.title}
                </p>
                <p className="text-slate-600">
                  {[
                    formatDateDDMMYYYY(issue.date || ''),
                    issue.movementKind &&
                      (issue.movementKind === 'bed' ? 'Cama' : MOVEMENT_LABELS[issue.movementKind]),
                    issue.patientName,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="text-xs text-slate-500">{issue.description}</p>
              </div>
              {issue.reclassify && onReclassify ? (
                <div className="w-48 max-w-full">
                  <SpecialtySelect
                    patientName={issue.patientName || 'movimiento'}
                    disabled={isSaving}
                    onChange={value => {
                      if (issue.reclassify) onReclassify(issue.reclassify, value);
                    }}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => issue.date && onOpenCensusDate?.(issue.date)}
                  className="text-xs font-semibold text-teal-700 underline underline-offset-2 hover:text-teal-800"
                >
                  Ir al censo
                </button>
              )}
            </div>
          ))
        ) : (
          <p className="text-sm text-slate-500">
            {!hasRecords
              ? 'Sin registros diarios disponibles para revisar.'
              : !isReclassificationsVerified
                ? 'Revisión pendiente de verificación.'
                : 'Sin correcciones pendientes para tu perfil.'}
          </p>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="mb-3 text-sm font-semibold text-slate-900">Reclasificaciones vigentes</h3>
        {reclassificationsError ? (
          <div
            role="status"
            className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            No se pudieron verificar las reclasificaciones vigentes del período.
          </div>
        ) : !isReclassificationsVerified ? (
          <div
            role="status"
            className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600"
          >
            Verificando reclasificaciones vigentes del período...
          </div>
        ) : reclassifications.length > 0 ? (
          <div className="divide-y divide-slate-100 rounded-lg border border-slate-200">
            {reclassifications.map(item => (
              <div
                key={`${item.date}-${item.movementKind}-${item.movementId}`}
                className="px-3 py-2 text-sm"
              >
                <div className="font-semibold text-slate-800">{String(item.specialty)}</div>
                <div className="text-slate-500">
                  {formatDateDDMMYYYY(item.date || '')} · {MOVEMENT_LABELS[item.movementKind]}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-500">
            Sin reclasificaciones vigentes.
          </div>
        )}
      </div>
    </section>
  );
};
