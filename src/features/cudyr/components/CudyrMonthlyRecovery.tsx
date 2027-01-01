import { CheckCircle2, CircleAlert, RefreshCw, X } from 'lucide-react';
import {
  useCudyrMonthlyRecovery,
  type CudyrMonthlyRecoveryState,
} from '@/features/cudyr/hooks/useCudyrMonthlyRecovery';
import type { MonthlyRecoveryResult } from '@/features/cudyr/recovery/cudyrMonthlyRecovery';

const formatShortDay = (day: string) => day.split('-').reverse().join('-');

/** What is left to do for the days still unverified. A failed consultation is never hidden. */
const remainingDaysHint = (
  { remainingDays = [], localPendingDays = [], failures }: MonthlyRecoveryResult,
  sourceHint: string
): string => {
  if (!localPendingDays.length) return sourceHint;
  if (!failures.length && localPendingDays.length === remainingDays.length)
    return 'Hay guardados CUDYR de este dispositivo sin sincronizar; sincronice y vuelva a actualizar.';
  return `Falta sincronizar guardados de este dispositivo: ${localPendingDays
    .map(formatShortDay)
    .join(', ')}. ${sourceHint}`;
};

const progressSummary = (
  progress: CudyrMonthlyRecoveryState['progress'],
  month: string
): string => {
  const latest = progress[0];
  if (!latest) return `Verificando pendientes de ${month} en HHR…`;
  if (latest.status === 'reading') return `Consultando informe ${latest.reportMonth} en Eloísa…`;
  if (latest.status === 'saved') return `Respaldo ${latest.reportMonth} guardado en HHR…`;
  if (latest.status === 'reused') return `Respaldo ${latest.reportMonth} confirmado en HHR…`;
  return latest.detail
    ? `${latest.reportMonth} · ${latest.detail}`
    : `Consulta de ${latest.reportMonth} incompleta.`;
};

/** Compact header trigger for CUDYRView (inline flow, no modal). */
export const CudyrMonthlyRecoveryTrigger = ({
  recovery,
  disabled = false,
}: {
  recovery: CudyrMonthlyRecoveryState;
  disabled?: boolean;
}) => {
  const label = recovery.busy
    ? 'Actualizando…'
    : recovery.result?.extensionTimeout
      ? 'Reanudar'
      : 'Actualizar CUDYR';

  return (
    <div className="inline-flex items-center gap-1.5">
      <button
        type="button"
        disabled={recovery.busy || !recovery.closed || disabled}
        title={!recovery.closed ? 'Aún no hay turnos cerrados en este mes.' : undefined}
        onClick={() => void recovery.start()}
        className="inline-flex items-center gap-1.5 rounded-lg border border-teal-700 bg-white px-2.5 py-1.5 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-50 disabled:opacity-40"
      >
        <RefreshCw
          size={12}
          className={recovery.busy ? 'animate-spin motion-reduce:animate-none' : ''}
          aria-hidden="true"
        />
        {label}
      </button>
      {recovery.busy && (
        <button
          type="button"
          disabled={recovery.stopping}
          onClick={recovery.stop}
          className="rounded-md px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40"
        >
          {recovery.stopping ? 'Deteniendo…' : 'Detener'}
        </button>
      )}
    </div>
  );
};

/** Serene 1–2 line inline status strip integrated into CudyrView's header card. */
export const CudyrMonthlyRecoveryStrip = ({
  month,
  recovery,
  reviewCount = 0,
  onShowReview,
}: {
  month: string;
  recovery: CudyrMonthlyRecoveryState;
  reviewCount?: number;
  onShowReview?: () => void;
}) => {
  const { busy, stopping, progress, result, error, dismissed, dismiss, start } = recovery;
  if (dismissed || (!busy && !result && !error)) return null;

  const hasFailures = Boolean(!busy && result && result.failures.length > 0);
  const isAlert = Boolean(
    (!busy && error) || result?.extensionTimeout || result?.verificationError || hasFailures
  );
  const hasRemaining = Boolean(
    !busy &&
    !error &&
    !result?.extensionTimeout &&
    !result?.verificationError &&
    result?.remainingDays &&
    result.remainingDays.length > 0
  );
  const isSuccess = Boolean(
    !busy &&
    !isAlert &&
    !hasRemaining &&
    result &&
    (result.pendingDays === 0 || result.remainingDays?.length === 0)
  );

  const toneClass =
    !busy && error
      ? 'border-rose-100 bg-rose-50/60 text-rose-900'
      : stopping ||
          result?.extensionTimeout ||
          result?.verificationError ||
          hasFailures ||
          hasRemaining
        ? 'border-amber-100 bg-amber-50/60 text-amber-950'
        : 'border-teal-100 bg-teal-50/50 text-teal-900';

  const latestFailureDetail = progress.find(
    item => item.status === 'failed' && item.detail
  )?.detail;

  return (
    <div
      role={isAlert ? 'alert' : 'status'}
      aria-live="polite"
      data-testid="cudyr-monthly-recovery"
      className={`flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t px-3 py-1.5 text-xs ${toneClass}`}
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
        {busy ? (
          <>
            <RefreshCw
              size={13}
              className={`shrink-0 animate-spin motion-reduce:animate-none ${
                stopping ? 'text-amber-700' : 'text-teal-700'
              }`}
              aria-hidden="true"
            />
            <span>
              {stopping ? error || 'Deteniendo actualización…' : progressSummary(progress, month)}
            </span>
          </>
        ) : result?.extensionTimeout ? (
          <>
            <CircleAlert size={13} className="shrink-0 text-amber-700" aria-hidden="true" />
            <span>
              La extensión no respondió. Abre Gestión de Camas en Eloísa, recarga (F5) y pulsa
              «Reanudar».
            </span>
          </>
        ) : error ? (
          <>
            <CircleAlert size={13} className="shrink-0 text-rose-700" aria-hidden="true" />
            <span>{error}</span>
          </>
        ) : result?.verificationError ? (
          <>
            <CircleAlert size={13} className="shrink-0 text-amber-700" aria-hidden="true" />
            <span>{result.verificationError}</span>
          </>
        ) : hasRemaining && result?.remainingDays ? (
          <>
            <CircleAlert size={13} className="shrink-0 text-amber-700" aria-hidden="true" />
            <span>
              {result.remainingDays.length === 1
                ? 'Queda 1 día sin verificar'
                : `Quedan ${result.remainingDays.length} días sin verificar`}
              : {result.remainingDays.map(formatShortDay).join(', ')}.{' '}
              {remainingDaysHint(
                result,
                hasFailures
                  ? latestFailureDetail || 'Algunas consultas no se completaron; puede reintentar.'
                  : 'Eloísa ya fue consultada; revise los casos pendientes en cada día.'
              )}
            </span>
          </>
        ) : hasFailures ? (
          <>
            <CircleAlert size={13} className="shrink-0 text-amber-700" aria-hidden="true" />
            <span>
              {latestFailureDetail ||
                'No se pudo completar la consulta en Eloísa. Puede reintentar.'}
            </span>
          </>
        ) : result?.pendingDays === 0 ? (
          <>
            <CheckCircle2 size={13} className="shrink-0 text-teal-700" aria-hidden="true" />
            <span>
              Los turnos cerrados ya están verificados. No fue necesario consultar Eloísa.
            </span>
          </>
        ) : isSuccess ? (
          <>
            <CheckCircle2 size={13} className="shrink-0 text-teal-700" aria-hidden="true" />
            <span>Todos los turnos cerrados quedaron verificados.</span>
          </>
        ) : (
          <>
            <CheckCircle2 size={13} className="shrink-0 text-teal-700" aria-hidden="true" />
            <span>Actualización de respaldos completada.</span>
          </>
        )}
      </div>

      {!busy && (
        <div className="flex shrink-0 items-center gap-2">
          {reviewCount > 0 && onShowReview && (
            <button
              type="button"
              onClick={onShowReview}
              className="font-medium text-teal-800 underline underline-offset-2 hover:text-teal-950"
            >
              Ver por revisar ({reviewCount})
            </button>
          )}
          {(result?.extensionTimeout ||
            result?.verificationError ||
            hasFailures ||
            Boolean(error)) && (
            <button
              type="button"
              onClick={() => void start()}
              className="rounded-md border border-current/25 bg-white/80 px-2 py-0.5 text-[11px] font-medium hover:bg-white"
            >
              {result?.extensionTimeout ? 'Reanudar' : 'Reintentar'}
            </button>
          )}
          <button
            type="button"
            onClick={dismiss}
            aria-label="Cerrar aviso de actualización"
            className="rounded p-0.5 opacity-60 transition-opacity hover:opacity-100"
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
};

/** Complementary source recovery; it never changes eligibility or clinical observations. */
export const CudyrMonthlyRecovery = ({
  month,
  onSaved,
  compact = false,
  disabled = false,
}: {
  month: string;
  onSaved: () => void;
  compact?: boolean;
  disabled?: boolean;
}) => {
  const recovery = useCudyrMonthlyRecovery({ month, disabled, onSaved });
  const { closed, busy, stopping, progress, result, error, start, stop } = recovery;

  if (compact) {
    return (
      <div className="inline-flex flex-col items-end gap-1">
        <CudyrMonthlyRecoveryTrigger recovery={recovery} disabled={disabled} />
        <CudyrMonthlyRecoveryStrip month={month} recovery={recovery} />
      </div>
    );
  }

  return (
    <details
      className="rounded-xl border border-slate-200 bg-white p-4 text-sm"
      data-testid="cudyr-monthly-recovery"
    >
      <summary className="cursor-pointer font-medium">Recuperación histórica del mes</summary>
      <p className="mt-3 text-slate-600">
        Consulta las fuentes de Eloísa para completar los turnos cerrados pendientes de {month},
        incluida su madrugada siguiente. Conserva los días verificados y los respaldos confirmados.
      </p>
      <p className="mt-2 text-amber-800">
        Concilia pacientes y turnos con los datos guardados. Autor y hora se conservan cuando
        existen. La aprobación oficial del mes se realiza por separado.
      </p>
      <button
        type="button"
        onClick={() => void start()}
        disabled={busy || !closed || disabled}
        className="mt-3 rounded-lg border border-teal-700 px-3 py-2 font-medium text-teal-800 disabled:opacity-50"
      >
        {busy ? 'Recuperando…' : result?.extensionTimeout ? 'Reanudar' : 'Actualizar CUDYR'}
      </button>
      {busy && (
        <button
          type="button"
          disabled={stopping}
          className="ml-3 text-slate-600 underline disabled:opacity-50"
          onClick={stop}
        >
          Detener
        </button>
      )}
      {!closed && (
        <p className="mt-2 text-slate-500">
          Disponible cuando haya al menos un turno cerrado para verificar.
        </p>
      )}
      <div role="status" className="mt-2 max-h-40 overflow-y-auto text-xs text-slate-600">
        {busy && progress.length === 0 && <p>Verificando los pendientes guardados en HHR…</p>}
        {progress.map(p => (
          <p key={p.reportMonth}>
            {p.reportMonth} ·{' '}
            {
              {
                reading: 'Consultando Eloísa',
                reused: 'Respaldo confirmado en HHR',
                saved: 'Guardado en HHR',
                failed: 'Consulta o guardado incompleto; puede reintentarse',
              }[p.status]
            }
            {p.detail && <span> · {p.detail}</span>}
          </p>
        ))}
      </div>
      {result?.extensionTimeout && (
        <p role="alert" className="mt-2 text-amber-800">
          La extensión no respondió. Comprueba que esté activa y actualizada, abre Gestión de Camas
          en Eloísa y recarga la página (F5). Pulsa «Reanudar» para continuar con lo pendiente.
        </p>
      )}
      {result?.pendingDays === 0 && !result.remainingDays?.length && (
        <p role="status" className="mt-2 text-teal-800">
          Los turnos cerrados ya están verificados. No fue necesario consultar Eloísa.
        </p>
      )}
      {result && result.pendingDays !== 0 && !result.extensionTimeout && (
        <p className="mt-2 text-slate-600">
          {result.recovered} informes guardados · {result.reused} reutilizados ·{' '}
          {result.failures.length} consultas pendientes. Resultados y elegibilidad se informan por
          separado.
        </p>
      )}
      {result?.remainingDays &&
        result.remainingDays.length > 0 &&
        !result.verificationError &&
        !result.extensionTimeout && (
          <p role="status" className="mt-2 text-sky-800">
            {result.remainingDays.length === 1
              ? 'Queda 1 día sin verificar'
              : `Quedan ${result.remainingDays.length} días sin verificar`}
            : {result.remainingDays.map(formatShortDay).join(', ')}.{' '}
            {remainingDaysHint(
              result,
              result.failures.length
                ? 'Algunas consultas no se completaron; puede volver a actualizar.'
                : 'Eloísa ya fue consultada para esos días y volver a actualizar no los completa. Requieren revisión: abra «CUDYR verificados» y el detalle de cada día para ver los pacientes por cotejar.'
            )}
          </p>
        )}
      {result?.remainingDays?.length === 0 &&
        Boolean(result.pendingDays) &&
        !result.extensionTimeout &&
        !result.verificationError && (
          <p role="status" className="mt-2 text-teal-800">
            Todos los turnos cerrados quedaron verificados.
          </p>
        )}
      {error && (
        <p role="alert" className="mt-2 text-red-800">
          {error}
        </p>
      )}
      {result?.verificationError && (
        <p role="status" className="text-amber-800">
          {result.verificationError}
        </p>
      )}
      {result?.verificationResult && !result.extensionTimeout && (
        <div className="mt-3 space-y-2">
          <p>
            Informes CUDYR verificados: {result.reports.length}/{result.expectedReports ?? 2} ·
            Censos HHR disponibles: {result.verificationResult.daysAvailable}/
            {result.verificationResult.expectedDays}.
          </p>
          {result.verificationResult.censusIncomplete && (
            <p className="text-amber-800">
              Faltan censos o hubo lecturas incompletas. No se acredita el universo del mes.
            </p>
          )}
        </div>
      )}
    </details>
  );
};
