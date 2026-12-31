import { CudyrHistoricalSourceDialog } from './CudyrHistoricalSourceDialog';
import { cudyrHasHistoricalEvidence } from '@/services/cudyr/cudyrReportPresentation';
import { useState } from 'react';
import {
  CircleAlert,
  CircleMinus,
  FileSpreadsheet,
  History,
  SlidersHorizontal,
} from 'lucide-react';
import { CudyrMovementsDialog } from './CudyrMovementsDialog';
import type { CudyrReportRow } from '@/types/domain/cudyrReport';
import { CUDYR_EXCLUSION_SHORT_LABELS } from '@/types/domain/cudyrExclusion';
import { CUDYR_GROUP_LABELS } from '@/services/cudyr/cudyrReportPresentation';
import { cudyrControlStatus, cudyrCompactMoment } from '@/features/cudyr/report/cudyrDailyControl';
import { cudyrDailyExclusionTarget } from '@/services/cudyr/cudyrReportFacts';

const resolveCategoryBadgeClass = (category: string): string => {
  const group = category.trim().charAt(0).toUpperCase();
  if (group === 'A') return 'border-rose-200 bg-rose-50 text-rose-800';
  if (group === 'B') return 'border-amber-200 bg-amber-50 text-amber-800';
  if (group === 'C') return 'border-sky-200 bg-sky-50 text-sky-800';
  if (group === 'D') return 'border-emerald-200 bg-emerald-50 text-emerald-800';
  return 'border-slate-200 bg-slate-50 text-slate-700';
};

export const CudyrDailyTable = ({
  rows,
  onReview,
  canEditExclusions,
}: {
  rows: CudyrReportRow[];
  onReview: (key: string) => void;
  canEditExclusions: boolean;
}) => {
  const [sourceKey, setSourceKey] = useState('');
  const sourceRow = rows.find(row => row.key === sourceKey);
  const [movementKey, setMovementKey] = useState('');
  const movementRow = rows.find(row => row.key === movementKey);

  // Separate unlinked monthly report positives from clinical beds at presentation time only;
  // review counts, source inspection, and closure blocking stay unchanged.
  const clinicalRows = rows.filter(row => row.contextSource !== 'eloisa_monthly_report');
  const unlinkedRows = rows.filter(row => row.contextSource === 'eloisa_monthly_report');

  return (
    <>
      <div className="relative max-h-[calc(100vh-14rem)] overflow-auto rounded-lg border border-slate-200 bg-white lg:max-h-none lg:overflow-visible">
        <table className="w-full min-w-[960px] border-separate border-spacing-0 table-fixed text-left text-xs">
          <caption className="sr-only">Medias: NEO 1–2 y H1C1–H6C2 · Intermedias: R1–R4.</caption>
          <thead className="hhr-table-head sticky top-0 z-10 text-[11px] lg:top-[var(--hhr-chrome-height)] lg:z-20">
            <tr>
              {[
                ['Cama · Eloísa', 'w-36'],
                ['Tipo de cama', 'w-20'],
                ['Paciente', 'w-auto'],
                ['P. DEP', 'w-14'],
                ['P. RIESGO', 'w-16'],
                ['Categoría', 'w-16'],
                ['Ingreso hosp.', 'w-32'],
                ['Registro CUDYR', 'w-36'],
                ['Estado', 'w-36'],
                ['Excepción', 'w-12'],
              ].map(([label, width]) => (
                <th
                  key={label}
                  scope="col"
                  className={`border-b border-slate-200 px-2 py-0.5 font-medium first:rounded-tl-[7px] last:rounded-tr-[7px] ${width}`}
                >
                  {label === 'Excepción' ? (
                    <span title="Excepción manual">
                      <span className="sr-only">Excepción</span>
                      <SlidersHorizontal size={14} aria-hidden="true" />
                    </span>
                  ) : (
                    label
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {clinicalRows.map(row => (
              <tr
                key={row.key}
                className="h-7 [&_td]:border-b [&_td]:border-slate-100 last:[&_td]:border-b-0 hover:bg-[var(--hhr-table-row-hover)]"
              >
                <td
                  className="truncate px-2 py-0.5 font-medium leading-tight"
                  title={row.bedName || row.bedId}
                >
                  {row.bedName || row.bedId || '—'}
                </td>
                <td
                  className="px-2 py-0.5 text-slate-600"
                  title="Clasificación de camas médico-quirúrgicas, independiente de UPC"
                >
                  {row.modality === 'hospitalizacion' && row.group !== 'sin_grupo'
                    ? CUDYR_GROUP_LABELS[row.group]
                    : '—'}
                </td>
                <td
                  className="truncate px-2 py-0.5 text-slate-900"
                  title={`${row.patientName} · ${row.rut} · ${row.diagnosis}`}
                >
                  {row.patientName}
                </td>
                <td className="px-2 py-0.5 tabular-nums text-slate-700">
                  {row.evaluation?.dependencyScore ?? '—'}
                </td>
                <td className="px-2 py-0.5 tabular-nums text-slate-700">
                  {row.evaluation?.riskScore ?? '—'}
                </td>
                <td className="px-2 py-0.5">
                  {row.evaluation?.category ? (
                    <span
                      className={`inline-flex min-w-[2.1rem] items-center justify-center rounded-md border px-1.5 py-0.5 text-[11px] font-semibold leading-none tabular-nums ${resolveCategoryBadgeClass(row.evaluation.category)}`}
                    >
                      {row.evaluation.category}
                    </span>
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </td>
                <td
                  className="px-2 py-0.5 tabular-nums text-slate-600"
                  title={row.hospitalAdmissionSource}
                >
                  <div className="flex items-center gap-1">
                    <span>
                      {row.hospitalAdmissionAt
                        ? cudyrCompactMoment(row.hospitalAdmissionAt)
                        : 'Por confirmar'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setMovementKey(row.key)}
                      title="Ver movimientos de camas"
                      aria-label={`Movimientos de ${row.patientName}`}
                      className="shrink-0 rounded p-1 text-slate-400 hover:bg-teal-50 hover:text-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                    >
                      <History size={13} />
                    </button>
                  </div>
                </td>
                <td
                  className="px-2 py-0.5 text-slate-600"
                  title={`${row.evaluation?.author || 'Autor no informado'} · ${row.evaluation?.recordedAt || 'Fecha no informada'}`}
                >
                  <div className="flex items-center gap-1">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[11px] leading-3">
                        {row.evaluation?.author || '—'}
                      </div>
                      <div className="text-[10px] leading-3 tabular-nums">
                        {cudyrCompactMoment(row.evaluation?.recordedAt)}
                      </div>
                    </div>
                    {cudyrHasHistoricalEvidence(row) && (
                      <button
                        type="button"
                        onClick={() => setSourceKey(row.key)}
                        aria-label={`Fuente del CUDYR de ${row.patientName}`}
                        title={
                          row.evaluation?.adjustmentReason
                            ? 'Ver fuente: excepción CUDYR justificada'
                            : 'Ver fuente: Excel de categorización de Eloísa'
                        }
                        className="shrink-0 rounded p-1 text-teal-700 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                      >
                        <FileSpreadsheet size={14} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                </td>
                <td className="truncate px-2 py-0.5 text-slate-600" title={row.eligibilityReason}>
                  <div>{cudyrControlStatus(row)}</div>
                  {row.eligibility === 'no_elegible' && (
                    <span className="inline-flex items-center gap-1 text-[10px] text-amber-800">
                      <CircleMinus size={12} aria-hidden="true" />
                      <span className="truncate">
                        {row.exclusion?.reason
                          ? CUDYR_EXCLUSION_SHORT_LABELS[row.exclusion.reason]
                          : row.modality === 'cma'
                            ? 'CMA'
                            : row.modality === 'cuna'
                              ? 'Cuna RN'
                              : row.modality === 'uea'
                                ? 'UEA'
                                : 'Excluido'}
                      </span>
                    </span>
                  )}
                  {row.eligibility === 'por_revisar' && (
                    <span className="block text-[10px] text-amber-800">Elegibilidad pendiente</span>
                  )}
                </td>
                <td className="px-2 py-0.5">
                  <button
                    type="button"
                    onClick={() => onReview(row.key)}
                    aria-label={
                      canEditExclusions && cudyrDailyExclusionTarget(row)
                        ? `${row.exclusion?.reason ? 'Editar' : 'Agregar'} excepción manual de ${row.patientName}`
                        : `Ver detalle de elegibilidad de ${row.patientName}`
                    }
                    title="Elegibilidad y excepción CUDYR"
                    className={`rounded p-1 text-teal-800 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 ${row.exclusion?.reason ? 'bg-amber-50 ring-1 ring-amber-200' : ''}`}
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!clinicalRows.length && !unlinkedRows.length && (
          <p className="p-4 text-center text-xs text-slate-500">
            No hay pacientes para este día y filtro.
          </p>
        )}
      </div>

      {unlinkedRows.length > 0 && (
        <section
          aria-label="Evidencias de Eloísa sin asociar"
          className="rounded-lg border border-amber-200/80 bg-amber-50/40 px-3 py-2 text-xs"
        >
          <div className="flex items-center gap-1.5 font-medium text-amber-950">
            <CircleAlert size={13} className="shrink-0 text-amber-700" aria-hidden="true" />
            <span>Evidencias de Eloísa sin asociar al censo ({unlinkedRows.length})</span>
          </div>
          <ul className="mt-1.5 divide-y divide-amber-200/50">
            {unlinkedRows.map(row => (
              <li
                key={row.key}
                className="flex flex-wrap items-center justify-between gap-2 py-1 first:pt-0 last:pb-0"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  {row.evaluation?.category && (
                    <span
                      className={`inline-flex min-w-[2.1rem] items-center justify-center rounded-md border px-1.5 py-0.5 text-[11px] font-semibold leading-none tabular-nums ${resolveCategoryBadgeClass(row.evaluation.category)}`}
                    >
                      {row.evaluation.category}
                    </span>
                  )}
                  <span className="font-medium text-slate-900">{row.patientName}</span>
                  {row.rut && (
                    <span className="text-[11px] tabular-nums text-slate-500">{row.rut}</span>
                  )}
                  <span className="text-[11px] text-amber-900">
                    {row.warnings[0] || row.eligibilityReason}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  {cudyrHasHistoricalEvidence(row) && (
                    <button
                      type="button"
                      onClick={() => setSourceKey(row.key)}
                      aria-label={`Fuente del CUDYR de ${row.patientName}`}
                      title="Ver fuente: Excel de categorización de Eloísa"
                      className="rounded p-1 text-teal-700 hover:bg-amber-100/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                    >
                      <FileSpreadsheet size={14} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onReview(row.key)}
                    aria-label={`Ver detalle de elegibilidad de ${row.patientName}`}
                    title="Ver detalle de elegibilidad"
                    className="rounded p-1 text-amber-900 hover:bg-amber-100/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                  >
                    <SlidersHorizontal size={14} aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {sourceRow && (
        <CudyrHistoricalSourceDialog row={sourceRow} onClose={() => setSourceKey('')} />
      )}
      {movementRow && <CudyrMovementsDialog row={movementRow} onClose={() => setMovementKey('')} />}
    </>
  );
};
