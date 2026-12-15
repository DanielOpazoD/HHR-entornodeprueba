import { recordCudyrOperation } from '@/features/cudyr/report/cudyrOperationTelemetry';
import { useEffect, useRef, useState } from 'react';
import { BaseModal } from '@/components/shared/BaseModal';
import {
  monthlyRecoveryWindow,
  recoverCudyrMonthlyReports,
  type MonthlyRecoveryProgress,
  type MonthlyRecoveryResult,
} from '@/features/cudyr/recovery/cudyrMonthlyRecovery';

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
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<MonthlyRecoveryProgress[]>([]);
  const [result, setResult] = useState<MonthlyRecoveryResult | null>(null);
  const [error, setError] = useState('');
  const [stopping, setStopping] = useState(false);
  const active = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
    };
  }, []);

  const [closed, setClosed] = useState(() => Boolean(monthlyRecoveryWindow(month)));
  useEffect(() => {
    const update = () => {
      const next = Boolean(monthlyRecoveryWindow(month));
      setClosed(next);
      return next;
    };
    if (update()) return;
    const timer = setInterval(() => {
      if (update()) clearInterval(timer);
    }, 60_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && update()) clearInterval(timer);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [month]);
  const start = async () => {
    if (active.current || !closed || disabled) return;
    const startedAt = performance.now();
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setStopping(false);
    setError('');
    setResult(null);
    setProgress([]);
    try {
      const value = await recoverCudyrMonthlyReports(month, controller.signal, item => {
        if (!controller.signal.aborted)
          setProgress(previous => [
            item,
            ...previous.filter(p => p.reportMonth !== item.reportMonth),
          ]);
      });
      if (!controller.signal.aborted) {
        setResult(value);
        onSaved();
        recordCudyrOperation(
          'cudyr_monthly_recovery',
          startedAt,
          value.failures.length ||
            value.verificationError ||
            value.remainingDays?.length ||
            value.verificationResult?.censusIncomplete
            ? 'partial'
            : 'success',
          {
            recordCount: value.recovered,
            unchangedCount: value.reused,
            failedCount: value.failures.length,
          }
        );
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        recordCudyrOperation('cudyr_monthly_recovery', startedAt, 'failed');
        setError(e instanceof Error ? e.message : 'No se pudo consultar el archivo.');
      }
    } finally {
      if (active.current === controller) active.current = null;
      if (mounted.current) {
        setBusy(false);
        if (controller.signal.aborted) {
          setProgress(previous => previous.filter(item => item.status !== 'reading'));
          setStopping(false);
          setError(
            'Actualización detenida. Puedes reanudarla sin perder los respaldos confirmados.'
          );
        }
      }
    }
  };
  const content = (
    <>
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
          onClick={() => {
            active.current?.abort();
            setStopping(true);
            setError(
              'Deteniendo: se espera la respuesta del guardado en curso antes de permitir otro intento.'
            );
          }}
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
      {result?.pendingDays === 0 && (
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
            : {result.remainingDays.map(day => day.split('-').reverse().join('-')).join(', ')}.{' '}
            {result.failures.length
              ? 'Algunas consultas no se completaron; puede volver a actualizar.'
              : 'Eloísa ya fue consultada para esos días y volver a actualizar no los completa. Requieren revisión: abra «CUDYR verificados» y el detalle de cada día para ver los pacientes por cotejar.'}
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
            {result.verificationResult.expectedDays}. Censos cotejados con Eloísa:{' '}
            {result.verificationResult.censusVerified}/{result.verificationResult.expectedDays}.
          </p>
          <p>
            {result.verificationResult.checks.filter(c => c.state === 'found').length} categorías en
            fuente · {result.verificationResult.checks.filter(c => c.state === 'empty').length}{' '}
            celdas consultadas sin categoría · {result.verificationResult.unresolved} casos por
            cotejar.
          </p>
          {result.verificationResult.censusIncomplete && (
            <p className="text-amber-800">
              Faltan censos o hubo lecturas incompletas. No se acredita el universo del mes.
            </p>
          )}
          <details>
            <summary className="cursor-pointer text-teal-800">
              Ver comprobaciones del informe
            </summary>
            <div className="mt-2 max-h-80 overflow-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr>
                    <th>Fecha Eloísa</th>
                    <th>Paciente</th>
                    <th>Categoría</th>
                    <th>Comprobación</th>
                  </tr>
                </thead>
                <tbody>
                  {result.verificationResult.checks.map(c => (
                    <tr key={c.key} className="border-t">
                      <td className="p-1 whitespace-nowrap">{c.date}</td>
                      <td className="p-1">{c.patientName}</td>
                      <td className="p-1">{c.result}</td>
                      <td className="p-1">{c.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      )}
    </>
  );
  if (compact)
    return (
      <>
        <button
          type="button"
          disabled={!closed || disabled}
          title={!closed ? 'Aún no hay turnos cerrados en este mes.' : undefined}
          className="inline-flex items-center rounded-lg border border-teal-700 bg-white px-2.5 py-1.5 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-50 disabled:opacity-40"
          onClick={() => {
            setOpen(true);
            if (!busy) void start();
          }}
        >
          {busy ? 'Ver progreso' : 'Actualizar CUDYR'}
        </button>
        {open && (
          <BaseModal
            isOpen={open}
            onClose={() => setOpen(false)}
            title={`Recuperación del mes · ${month}`}
            size="lg"
          >
            <div className="text-sm" data-testid="cudyr-monthly-recovery">
              {content}
            </div>
          </BaseModal>
        )}
      </>
    );
  return (
    <details
      className="rounded-xl border border-slate-200 bg-white p-4 text-sm"
      data-testid="cudyr-monthly-recovery"
    >
      <summary className="cursor-pointer font-medium">Recuperación histórica del mes</summary>
      {content}
    </details>
  );
};
