import { useEffect, useState } from 'react';
import { useRepositories } from '@/context/RepositoryContext';
import { useAuth } from '@/context/AuthContext';
import { isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import type { RayenSyncEvent } from '@/types/domain/rayenSync';
import { recurringIssues } from '../domain/recurringIssues';
import { formatClinicalDayMonthYearClock } from '@/utils/clinicalTimeZone';
import { addCalendarDays } from '@/utils/clinicalDateUtils';
import { formatRayenSyncTargetDate } from './rayenSyncPresentation';

type Props = { day: string; history: RayenSyncEvent[] };
const labels: Record<string, string> = {
  'census / bed-difference': 'Cama distinta',
  'census / missing-from-ficha': 'Ausencia en Ficha Médica',
  'census / identity': 'Identidad diferente',
  'census / occupied-local-bed': 'Cama ocupada',
  'census / principal-bed-collision': 'Dos episodios en la misma cama',
  'devices / structural_conflict': 'Dispositivos distintos',
  'devices / source_timeout': 'Tiempo de espera de dispositivos agotado',
};

function Report({ day, history }: Props) {
  const [dailyRecord] = useState(useRepositories().dailyRecord);
  const { role } = useAuth();
  const [report, setReport] = useState<Awaited<ReturnType<typeof recurringIssues>>>();
  const [failed, setFailed] = useState(false);
  const allowed = isAdminAppRole(role);
  useEffect(() => {
    if (!allowed) return;
    const controller = new AbortController();
    const session = guardAuthoringSession({ signal: controller.signal });
    void recurringIssues(
      day,
      history,
      async date => {
        const record = await dailyRecord.getAuthoritativeForDate(date);
        return record?.date === date ? record.rayenSyncHistory : undefined;
      },
      session.check
    )
      .then(result => {
        if (session.isCurrent()) setReport(result);
      })
      .catch(() => {
        if (session.isCurrent()) setFailed(true);
      });
    return () => controller.abort();
  }, [allowed, dailyRecord, day, history]);
  if (!allowed) return null;
  if (failed) return <p role="status">Consulta incompleta. Vuelve a abrir el informe.</p>;
  if (!report) return <p role="status">Consultando historial…</p>;
  return (
    <div className="mt-2 space-y-2">
      <p>
        {formatRayenSyncTargetDate(addCalendarDays(day, -6))} al {formatRayenSyncTargetDate(day)} ·{' '}
        {report.days} de 7 días con historial · {report.attempts} intentos conservados
      </p>
      {!!report.unavailable && (
        <p>Consulta incompleta · {report.unavailable} días sin conexión al registro.</p>
      )}
      {report.rows.length ? (
        <>
          <p>Una vez por causa e intento. Primero las que aparecen en más días.</p>
          <table className="w-full text-left">
            <thead>
              <tr>
                <th>Causa</th>
                <th>Días</th>
                <th>Intentos</th>
                <th>Última vez</th>
              </tr>
            </thead>
            <tbody>
              {report.rows.map(row => (
                <tr key={row.cause} className="border-t">
                  <td className="break-words py-1 pr-2">
                    {labels[row.cause] && <strong className="block">{labels[row.cause]}</strong>}
                    {row.cause}
                  </td>
                  <td>{row.days}</td>
                  <td>{row.count}</td>
                  <td>{formatClinicalDayMonthYearClock(new Date(row.last), ' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <p>Sin incidencias en el historial disponible.</p>
      )}
    </div>
  );
}
export function RayenRecurringIssues(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <section className="my-2 rounded-lg bg-slate-50 p-3 text-xs text-slate-700">
      <button
        type="button"
        className="font-semibold text-teal-800"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Ocultar' : 'Ver'} incidencias de los últimos 7 días
      </button>
      {open && <Report {...props} />}
    </section>
  );
}
