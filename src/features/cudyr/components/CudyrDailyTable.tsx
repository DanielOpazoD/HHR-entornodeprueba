import { CUDYR_ADMIN_ADJUSTMENT_SOURCE } from '@/domain/evaluationScales/importedCudyr';
import { BaseModal } from '@/components/shared/BaseModal';
import {
  CUDYR_GROUP_LABELS,
  cudyrCompactMoment,
  cudyrControlStatus,
  cudyrHasHistoricalEvidence,
  cudyrMomentLabel,
} from '@/features/cudyr/services/cudyrReportPresentation';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CircleAlert,
  CircleMinus,
  FileSpreadsheet,
  History,
  SlidersHorizontal,
} from 'lucide-react';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { CudyrMovementsDialog } from './CudyrMovementsDialog';
import type { CudyrReportDayCoverage, CudyrReportRow } from '@/types/domain/cudyrReport';
import { CUDYR_EXCLUSION_SHORT_LABELS } from '@/types/domain/cudyrExclusion';
import { cudyrDailyExclusionTarget } from '@/services/cudyr/cudyrReportFacts';

const CudyrHistoricalSourceDialog = ({
  row,
  onClose,
}: {
  row: CudyrReportRow;
  onClose: () => void;
}) => (
  <BaseModal isOpen onClose={onClose} title="Fuente del CUDYR" size="md">
    <div className="space-y-3 text-sm">
      <p className="font-semibold">{row.patientName}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
        {row.evaluation?.adjustmentReason && (
          <>
            <dt>Fuente del resultado</dt>
            <dd>HHR · excepción administrativa justificada</dd>
            <dt>Respaldo</dt>
            <dd className="break-all">{row.evaluation.adjustmentEvidence}</dd>
          </>
        )}
        <dt>Eloísa</dt>
        <dd>Gestión de Camas → Informes → Categorización de riesgo dependencia</dd>
        <dt>Archivo</dt>
        <dd>Excel mensual · {row.monthlyEvidence?.sourceDate.slice(0, 7)}</dd>
        <dt>Turno HHR</dt>
        <dd>{row.date} · noche</dd>
        <dt>Día en Eloísa</dt>
        <dd>{row.monthlyEvidence?.sourceDate}</dd>
        <dt>Consultado el</dt>
        <dd>{cudyrMomentLabel(row.monthlyEvidence?.checkedAt || '')}</dd>
      </dl>
      <p className="rounded bg-teal-50 p-3 text-teal-900">
        {row.evaluation?.source === CUDYR_ADMIN_ADJUSTMENT_SOURCE
          ? 'Resultado válido por excepción administrativa. Solo cuenta si el paciente es elegible.'
          : row.monthlyEvidence?.state === 'conflict'
            ? 'Datos en conflicto. Pendiente de aclarar.'
            : row.evaluation
              ? 'Resultado válido de Eloísa. Solo cuenta si el paciente es elegible.'
              : 'No registrado en el día consultado de Eloísa.'}
      </p>
      {row.evaluation?.adjustmentReason && (
        <p>
          <strong>Motivo de la excepción:</strong> {row.evaluation.adjustmentReason}
        </p>
      )}
      {row.verifiedContext && (
        <details className="rounded border border-teal-100 p-2">
          <summary>Respaldo de la conciliación</summary>
          <p className="mt-2">{row.verifiedContext.reason}</p>
          <p className="mt-2 text-xs text-slate-500">
            {row.verifiedContext.reviewedBy} · {cudyrMomentLabel(row.verifiedContext.reviewedAt)} ·
            Revisión {row.verifiedContext.revision}
          </p>
          {row.evaluation &&
            row.verifiedContext.applicationTimingBasis === 'assumed_before_0800' && (
              <p className="mt-2 text-xs">
                Sin hora original: asociado a la madrugada anterior a las 08:00, sin asignar una
                hora exacta.
              </p>
            )}
        </details>
      )}
      <p className="text-xs text-slate-500">
        «Consultado el» indica cuándo se recuperó el archivo, no cuándo se aplicó CUDYR.
      </p>
    </div>
  </BaseModal>
);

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
  allRows,
  coverage,
  date,
  onReview,
  canEditExclusions,
  canOpenDischarge = false,
  canSubmitDischarge = false,
  onDischargeSaved,
}: {
  rows: CudyrReportRow[];
  allRows?: readonly CudyrReportRow[];
  coverage?: readonly CudyrReportDayCoverage[];
  date?: string;
  onReview: (key: string) => void;
  canEditExclusions: boolean;
  canOpenDischarge?: boolean;
  canSubmitDischarge?: boolean;
  onDischargeSaved?: (savedDate: string, savedSessionEpoch: number) => void;
}) => {
  const sessionEpoch = useSessionEpoch();
  const [sourceState, setSourceState] = useState<{ key: string; epoch: number } | null>(null);
  const [movementState, setMovementState] = useState<{
    key: string;
    epoch: number;
    date: string;
  } | null>(null);
  const sourceTriggerRef = useRef<{ button: HTMLButtonElement; rowIndex: number } | null>(null);
  const movementTriggerRef = useRef<{ button: HTMLButtonElement; rowIndex: number } | null>(null);
  const pendingFocusRecoveryRef = useRef<{ button: HTMLButtonElement; rowIndex: number } | null>(
    null
  );
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const tableBodyRef = useRef<HTMLTableSectionElement>(null);

  const sourceRow =
    sourceState && sourceState.epoch === sessionEpoch
      ? rows.find(row => row.key === sourceState.key)
      : undefined;
  const movementRow =
    movementState && movementState.epoch === sessionEpoch && (!date || movementState.date === date)
      ? (allRows?.find(row => row.key === movementState.key && (!date || row.date === date)) ??
        rows.find(row => row.key === movementState.key))
      : undefined;

  if (movementState && !movementRow) setMovementState(null);
  if (sourceState && !sourceRow) setSourceState(null);

  const focusTriggerOrFallback = useCallback(
    (meta: { button: HTMLButtonElement; rowIndex: number }): boolean => {
      const active = document.activeElement;
      if (active && active !== document.body && active !== document.documentElement) {
        return true;
      }
      if (meta.button.isConnected) {
        meta.button.focus();
        return true;
      }
      const remainingTriggers = Array.from(
        tableBodyRef.current?.querySelectorAll<HTMLButtonElement>(
          'button[data-cudyr-movements-trigger="true"]'
        ) ?? []
      );
      if (remainingTriggers.length > 0) {
        const targetIndex = Math.min(Math.max(0, meta.rowIndex), remainingTriggers.length - 1);
        remainingTriggers[targetIndex]?.focus();
        return false;
      }
      tableContainerRef.current?.focus();
      return false;
    },
    []
  );

  const restoreFocus = (
    ref: React.MutableRefObject<{ button: HTMLButtonElement; rowIndex: number } | null>
  ) => {
    const meta = ref.current;
    ref.current = null;
    if (!meta) return;
    pendingFocusRecoveryRef.current = meta;
    requestAnimationFrame(() => {
      const keptTrigger = focusTriggerOrFallback(meta);
      if (!keptTrigger && pendingFocusRecoveryRef.current === meta) {
        pendingFocusRecoveryRef.current = null;
      }
    });
  };

  useEffect(() => {
    const pending = pendingFocusRecoveryRef.current;
    if (!pending || pending.button.isConnected) return;
    focusTriggerOrFallback(pending);
    pendingFocusRecoveryRef.current = null;
  }, [rows, focusTriggerOrFallback]);

  useEffect(() => {
    if (movementRow) return;
    const meta = movementTriggerRef.current;
    if (!meta) return;
    movementTriggerRef.current = null;
    requestAnimationFrame(() => {
      focusTriggerOrFallback(meta);
    });
  }, [movementRow, focusTriggerOrFallback]);

  useEffect(() => {
    if (sourceRow) return;
    const meta = sourceTriggerRef.current;
    if (!meta) return;
    sourceTriggerRef.current = null;
    requestAnimationFrame(() => {
      focusTriggerOrFallback(meta);
    });
  }, [sourceRow, focusTriggerOrFallback]);

  useEffect(() => {
    const handleFocusIn = (event: FocusEvent) => {
      const pending = pendingFocusRecoveryRef.current;
      if (!pending) return;
      const target = event.target as Node | null;
      if (target && target !== pending.button && target !== document.body) {
        pendingFocusRecoveryRef.current = null;
      }
    };
    document.addEventListener('focusin', handleFocusIn);
    return () => document.removeEventListener('focusin', handleFocusIn);
  }, []);
  const closeSource = () => {
    setSourceState(null);
    restoreFocus(sourceTriggerRef);
  };
  const closeMovements = () => {
    setMovementState(null);
    restoreFocus(movementTriggerRef);
  };

  // Separate unlinked monthly report positives from clinical beds at presentation time only;
  // review counts, source inspection, and closure blocking stay unchanged.
  const clinicalRows = rows.filter(row => row.contextSource !== 'eloisa_monthly_report');
  const unlinkedRows = rows.filter(row => row.contextSource === 'eloisa_monthly_report');

  return (
    <>
      <div
        ref={tableContainerRef}
        tabIndex={-1}
        aria-label="Tabla de control diario CUDYR"
        className="relative max-h-[calc(100vh-14rem)] overflow-auto rounded-lg border border-slate-200 bg-white focus:outline-none lg:max-h-none lg:overflow-visible"
      >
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
          <tbody ref={tableBodyRef}>
            {clinicalRows.map((row, rowIndex) => (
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
                      data-cudyr-movements-trigger="true"
                      onClick={event => {
                        movementTriggerRef.current = { button: event.currentTarget, rowIndex };
                        setMovementState({
                          key: row.key,
                          epoch: sessionEpoch,
                          date: date || row.date,
                        });
                      }}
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
                        onClick={event => {
                          sourceTriggerRef.current = { button: event.currentTarget, rowIndex };
                          setSourceState({ key: row.key, epoch: sessionEpoch });
                        }}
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
                      onClick={event => {
                        sourceTriggerRef.current = { button: event.currentTarget, rowIndex: 0 };
                        setSourceState({ key: row.key, epoch: sessionEpoch });
                      }}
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
        <CudyrHistoricalSourceDialog
          key={`${sessionEpoch}:${sourceRow.key}`}
          row={sourceRow}
          onClose={closeSource}
        />
      )}
      {movementRow && (
        <CudyrMovementsDialog
          key={`${sessionEpoch}:${movementRow.key}`}
          row={movementRow}
          allRows={allRows}
          coverage={coverage}
          canOpenDischarge={canOpenDischarge}
          canSubmitDischarge={canSubmitDischarge}
          onDischargeSaved={onDischargeSaved}
          onClose={closeMovements}
        />
      )}
    </>
  );
};
