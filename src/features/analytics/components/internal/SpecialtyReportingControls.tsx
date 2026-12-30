import React from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { SPECIALTY_OPTIONS } from '@/constants/clinicalSpecialtyConstants';
import type { SpecialtyGroupingMode } from '@/types/domain/minsal';
import type { AnalyticsMovementReclassificationRow } from '@/features/analytics/controllers/analyticsSpecialtyReclassificationController';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';

interface SpecialtyReportingControlsProps {
  groupingMode: SpecialtyGroupingMode;
  rows: AnalyticsMovementReclassificationRow[];
  canEdit?: boolean;
  isSaving?: boolean;
  reclassificationsError?: string | null;
  isReclassificationsVerified?: boolean;
  onGroupingModeChange: (mode: SpecialtyGroupingMode) => void;
  onReclassificationChange: (
    row: AnalyticsMovementReclassificationRow,
    specialty: string
  ) => void | Promise<void>;
}

export const MOVEMENT_LABELS: Record<AnalyticsMovementReclassificationRow['movementKind'], string> =
  {
    discharge: 'Alta',
    transfer: 'Traslado',
    cma: 'CMA',
  };

const buttonClass = (active: boolean): string =>
  [
    'px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors',
    active ? 'bg-teal-700 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
  ].join(' ');

export const SpecialtyReportingControls: React.FC<SpecialtyReportingControlsProps> = ({
  groupingMode,
  rows,
  canEdit = false,
  isSaving = false,
  reclassificationsError = null,
  isReclassificationsVerified = reclassificationsError === null,
  onGroupingModeChange,
  onReclassificationChange,
}) => (
  <section className="rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
      <div className="space-y-2.5">
        <h3 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <SlidersHorizontal className="h-4 w-4 text-teal-700" />
          Especialidades estadísticas
        </h3>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={buttonClass(groupingMode === 'detailed')}
            aria-pressed={groupingMode === 'detailed'}
            onClick={() => onGroupingModeChange('detailed')}
          >
            Detalle
          </button>
          <button
            type="button"
            className={buttonClass(groupingMode === 'group-other')}
            aria-pressed={groupingMode === 'group-other'}
            onClick={() => onGroupingModeChange('group-other')}
          >
            Agrupar otras
          </button>
        </div>
      </div>

      <div className="w-full lg:max-w-3xl">
        <h4 className="text-sm font-bold text-slate-700 mb-2">Reclasificación estadística</h4>
        {reclassificationsError ? (
          <div
            role="status"
            className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
          >
            No se pudieron leer las reclasificaciones actuales. La edición queda deshabilitada hasta
            recuperar la lectura.
          </div>
        ) : !isReclassificationsVerified ? (
          <div
            role="status"
            className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600"
          >
            Verificando reclasificaciones actuales...
          </div>
        ) : rows.length > 0 ? (
          <div className="max-h-72 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full text-sm">
              <thead className="bg-slate-50 sticky top-0">
                <tr>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">Fecha</th>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">Tipo</th>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">Paciente</th>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">Original</th>
                  <th className="text-left px-3 py-2 font-semibold text-slate-600">Estadística</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map(row => (
                  <tr key={row.key} className="hover:bg-slate-50">
                    <td
                      className="px-3 py-2 whitespace-nowrap text-slate-600"
                      title={
                        row.effectiveDate && row.effectiveDate !== row.date
                          ? `Registrado en censo ${formatDateDDMMYYYY(row.date)}`
                          : undefined
                      }
                    >
                      {formatDateDDMMYYYY(row.effectiveDate || row.date)}
                    </td>
                    <td className="px-3 py-2 text-slate-600">
                      {MOVEMENT_LABELS[row.movementKind]}
                    </td>
                    <td className="px-3 py-2 font-medium text-slate-800">{row.patientName}</td>
                    <td className="px-3 py-2 text-slate-600">{row.originalSpecialty}</td>
                    <td className="px-3 py-2">
                      {canEdit ? (
                        <SpecialtySelect
                          patientName={row.patientName}
                          value={
                            row.reportingSpecialtySource === 'manual' ? row.reportingSpecialty : ''
                          }
                          onChange={value => onReclassificationChange(row, value)}
                          disabled={isSaving}
                        />
                      ) : (
                        <span className="text-xs text-slate-600">
                          {row.reportingSpecialtySource === 'manual'
                            ? row.reportingSpecialty
                            : 'Sin cambio'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-400">
            Sin movimientos para reclasificar en el período seleccionado.
          </div>
        )}
      </div>
    </div>
  </section>
);

export default SpecialtyReportingControls;

export const SpecialtySelect = ({
  patientName,
  value = '',
  disabled,
  onChange,
}: {
  patientName: string;
  value?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) => (
  <select
    className="w-full min-w-40 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-700 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
    value={value}
    onChange={event => onChange(event.target.value)}
    disabled={disabled}
    aria-label={`Reclasificar ${patientName}`}
  >
    <option value="">Sin cambio</option>
    {SPECIALTY_OPTIONS.map(option => (
      <option key={option} value={option}>
        {option}
      </option>
    ))}
  </select>
);
