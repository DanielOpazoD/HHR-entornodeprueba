import React from 'react';
import { formatRayenSyncIslandTime, formatRayenSyncTargetDate } from './rayenSyncPresentation';
import { Check, Circle, LoaderCircle } from 'lucide-react';
import {
  buildRayenSyncBarViewModel,
  type RayenSyncBarTone,
  type RayenSyncBarViewModel,
  type RayenSyncBarViewModelInput,
} from './rayenSyncBarViewModel';
import { SYNC_TONE, SYNC_TONE_ICON, SYNC_TONE_INFO_VARIANT } from './syncTone';

interface RayenImportFlowStatusProps extends RayenSyncBarViewModelInput {
  viewModel?: RayenSyncBarViewModel;
  compactFallback?: string;
  /** Texto técnico de la fuente; solo llega para el administrador. */
  quietPartial?: boolean;
  technicalDetail?: string | null;
}

// The status line has only the informative and review levels: a pending Eloísa read loses no edit.
const toneClass: Record<RayenSyncBarTone, string> = {
  neutral: SYNC_TONE.info.text,
  progress: SYNC_TONE_INFO_VARIANT.progress.text,
  success: SYNC_TONE_INFO_VARIANT.ok.text,
  warning: SYNC_TONE.review.text,
};
const reviewIconClass = SYNC_TONE.review.icon;

const compactLabel = (
  { executionStage, fill, persistedSync, targetDate, quietPartial }: RayenImportFlowStatusProps,
  { phase, progress, label }: RayenSyncBarViewModel
): string => {
  if (phase === 'clinical') {
    if (progress?.kind === 'determinate')
      return `Lectura clínica · ${progress.done}/${progress.total}`;
    return fill.total > 0 && fill.done >= fill.total
      ? 'Confirmando datos clínicos'
      : 'Leyendo datos clínicos';
  }
  if (phase === 'capture') {
    if (executionStage?.type === 'preparing_context') return 'Preparando censo';
    if (executionStage?.type === 'planning_structure') return 'Comparando cambios';
    return 'Leyendo censo';
  }
  if (phase === 'apply') return 'Guardando censo';
  if (phase === 'complete') {
    const at = executionStage?.type === 'complete' ? fill.lastCompletedAt : persistedSync?.at;
    const time = at && Number.isFinite(Date.parse(at)) ? formatRayenSyncIslandTime(at) : null;
    return ['Actualizado', targetDate && formatRayenSyncTargetDate(targetDate), time]
      .filter(Boolean)
      .join(' · ');
  }
  if (label.startsWith('Lectura parcial')) {
    const at = executionStage?.type === 'partial' ? fill.lastCompletedAt : persistedSync?.at;
    const text = quietPartial ? 'Última lectura' : 'Lectura parcial';
    return at && Number.isFinite(Date.parse(at))
      ? text + ' · ' + formatRayenSyncIslandTime(at)
      : text;
  }
  return label;
};

export const RayenImportFlowStatus: React.FC<RayenImportFlowStatusProps> = props => {
  const viewModel = props.viewModel ?? buildRayenSyncBarViewModel(props);
  const compact = props.compactFallback !== undefined;
  const label = compact ? compactLabel(props, viewModel) : viewModel.label;
  const visuallyHidden = viewModel.visuallyHidden && !(compact && viewModel.phase === 'complete');
  const detail =
    props.quietPartial && props.executionStage?.type === 'partial'
      ? undefined
      : (viewModel.detail ??
        (compact && viewModel.tone === 'warning' ? viewModel.label : undefined));
  const progressPercent =
    viewModel.progress?.kind === 'determinate'
      ? Math.round((viewModel.progress.done / viewModel.progress.total) * 100)
      : null;
  const StatusIcon =
    viewModel.tone === 'progress'
      ? LoaderCircle
      : viewModel.tone === 'success'
        ? Check
        : viewModel.tone === 'warning'
          ? SYNC_TONE_ICON.review
          : Circle;

  return (
    <section
      className={
        compact ? 'relative flex h-4 min-w-0 items-center gap-2' : 'relative min-w-0 px-0.5'
      }
      aria-label="Estado de sincronización con Eloísa"
      aria-busy={viewModel.ariaBusy}
      data-phase={viewModel.phase}
      data-testid="rayen-sync-pulse"
      title={props.compactFallback}
    >
      {compact && (
        <p className={visuallyHidden ? 'truncate' : 'sr-only'}>{props.compactFallback}</p>
      )}
      <div className={visuallyHidden ? 'sr-only' : 'flex min-w-0 items-center gap-2 last:flex-1'}>
        {(!compact || viewModel.tone === 'warning') && (
          <span className="inline-flex w-4 shrink-0 justify-center" aria-hidden="true">
            <StatusIcon
              size={compact ? 12 : 15}
              strokeWidth={compact ? 1.5 : 2}
              className={
                viewModel.tone === 'progress'
                  ? `animate-spin ${SYNC_TONE_INFO_VARIANT.progress.icon} motion-reduce:animate-none`
                  : viewModel.tone === 'warning'
                    ? reviewIconClass
                    : toneClass[viewModel.tone]
              }
            />
          </span>
        )}
        <p
          className={`min-w-0 font-semibold leading-snug ${compact ? 'truncate text-[10px]' : 'text-xs'} ${compact && viewModel.tone === 'success' ? 'text-slate-500' : toneClass[viewModel.tone]}`}
          title={viewModel.label}
          role="status"
          aria-live="polite"
        >
          {label}
        </p>
        {detail && (
          <details
            className={`group ml-auto shrink-0 text-[11px] ${toneClass[viewModel.tone]}`}
            data-testid="rayen-import-error"
          >
            <summary
              className={`cursor-pointer rounded px-1.5 ${compact ? 'py-0' : 'py-1'} font-semibold ${SYNC_TONE.review.hover} focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600`}
            >
              Ver detalle
            </summary>
            <p
              className={`absolute left-0 top-[calc(100%+0.45rem)] z-30 w-full rounded-lg border px-3 py-2 text-[11px] font-medium leading-relaxed shadow-lg ${SYNC_TONE.review.surface}`}
            >
              {detail}
              {props.technicalDetail && (
                <span
                  className="mt-1 block break-words font-mono text-[10px] font-normal text-slate-600"
                  data-testid="rayen-import-error-technical"
                >
                  Detalle técnico: {props.technicalDetail}
                </span>
              )}
            </p>
          </details>
        )}
      </div>

      {viewModel.progress && (
        <div
          className={`rayen-sync-track relative overflow-hidden rounded-full bg-teal-100 ${compact ? 'h-[5px] min-w-8 flex-1' : 'mt-1.5 h-[3px]'}`}
          role="progressbar"
          aria-label="Progreso de sincronización con Eloísa"
          aria-valuemin={viewModel.progress.kind === 'determinate' ? 0 : undefined}
          aria-valuemax={
            viewModel.progress.kind === 'determinate' ? viewModel.progress.total : undefined
          }
          aria-valuenow={
            viewModel.progress.kind === 'determinate' ? viewModel.progress.done : undefined
          }
          aria-valuetext={viewModel.label}
        >
          {viewModel.progress.kind === 'determinate' ? (
            <span
              className="rayen-sync-fill relative block h-full overflow-hidden rounded-full bg-teal-600 transition-[width] duration-300 motion-reduce:transition-none"
              style={{ width: `${progressPercent}%` }}
              aria-hidden="true"
            />
          ) : (
            <span className="rayen-sync-scan" aria-hidden="true" />
          )}
        </div>
      )}
    </section>
  );
};
