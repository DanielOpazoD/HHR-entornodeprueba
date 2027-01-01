import { useEffect, useRef, useState } from 'react';
import { BaseModal } from '@/components/shared/BaseModal';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import type { CudyrReportDayCoverage, CudyrReportRow } from '@/types/domain/cudyrReport';
import { canCorrectCudyrRowDischarge } from '@/services/cudyr/cudyrReportFacts';
import {
  cudyrMomentLabel,
  cudyrSystemDischargeLabel,
  CUDYR_MODALITY_LABELS,
} from '@/features/cudyr/services/cudyrReportPresentation';
import { CudyrActualDischargeDialog } from './CudyrActualDischargeDialog';

export const CudyrMovementsDialog = ({
  row,
  allRows,
  coverage,
  canOpenDischarge = false,
  canSubmitDischarge = false,
  onDischargeSaved,
  onClose,
}: {
  row: CudyrReportRow;
  allRows?: readonly CudyrReportRow[];
  coverage?: readonly CudyrReportDayCoverage[];
  canOpenDischarge?: boolean;
  canSubmitDischarge?: boolean;
  onDischargeSaved?: (savedDate: string, savedSessionEpoch: number) => void;
  onClose: () => void;
}) => {
  const sessionEpoch = useSessionEpoch();
  const [openedEpoch] = useState(() => sessionEpoch);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [correcting, setCorrecting] = useState(false);
  const hasValidAuthority = canCorrectCudyrRowDischarge(row, { allRows, coverage });

  if (correcting && canOpenDischarge && hasValidAuthority) {
    return (
      <CudyrActualDischargeDialog
        key={`${sessionEpoch}:${row.key}`}
        clinicalEpisodeId={row.clinicalEpisodeId}
        authorityDate={row.authorityDate}
        patientName={row.patientName}
        admissionDate={row.admissionDate}
        sourceDischargeLabel={cudyrSystemDischargeLabel(row)}
        correction={row.correction}
        canEdit={canSubmitDischarge}
        onClose={() => {
          if (mountedRef.current) setCorrecting(false);
        }}
        onSaved={() => {
          onDischargeSaved?.(row.date, openedEpoch);
          if (mountedRef.current) {
            setCorrecting(false);
            onClose();
          }
        }}
      />
    );
  }

  const actual = row.correction?.actualDischarge;
  const systemDischarge = cudyrSystemDischargeLabel(row);

  return (
    <BaseModal isOpen onClose={onClose} title="Movimientos de camas" size="lg">
      <div className="space-y-3 text-sm">
        <p className="font-semibold text-slate-900">{row.patientName}</p>
        <div className="rounded-lg bg-teal-50 p-3 text-teal-900">
          <p className="text-xs">Primer ingreso registrado a Hospitalizados</p>
          <p className="font-semibold">
            {row.hospitalAdmissionAt ? cudyrMomentLabel(row.hospitalAdmissionAt) : 'Por confirmar'}
          </p>
          <p className="mt-1 text-xs">{row.hospitalAdmissionSource}</p>
        </div>
        {row.hospitalStayAdmissionAt && row.hospitalStayAdmissionAt !== row.hospitalAdmissionAt && (
          <p className="text-xs text-slate-600">
            Tramo continuo para las 8 horas: {cudyrMomentLabel(row.hospitalStayAdmissionAt)}. No
            incluye permanencia intermedia en UEA, CMA o cuna.
          </p>
        )}
        <p className="text-xs text-slate-500">
          Asignaciones archivadas en HHR desde Eloísa para este episodio. La lista puede estar
          incompleta; un inicio de cama puede ser un traslado interno. Horario de Rapa Nui.
        </p>
        {row.bedHistory?.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-slate-50 text-slate-500">
                <tr>
                  {['Cama · Eloísa', 'Entrada', 'Salida', 'Evidencia'].map(label => (
                    <th key={label} scope="col" className="p-2 font-medium">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {row.bedHistory.map(item => (
                  <tr key={item.key} className="border-b border-slate-100">
                    <td className="p-2">
                      <span className="font-medium">{item.bed}</span>
                      <div className="text-[11px] text-slate-500">
                        {item.service || CUDYR_MODALITY_LABELS[item.modality]}
                      </div>
                    </td>
                    <td className="p-2 tabular-nums">{cudyrMomentLabel(item.startAt)}</td>
                    <td className="p-2 tabular-nums">
                      {item.endAt ? cudyrMomentLabel(item.endAt) : 'No informada'}
                    </td>
                    <td
                      className="p-2"
                      title={`Última captura: ${cudyrMomentLabel(item.observedAt)}`}
                    >
                      {item.status === 'anulada'
                        ? 'Anulada'
                        : item.status === 'contradictoria'
                          ? 'Datos contradictorios'
                          : item.status === 'finalizada'
                            ? 'Intervalo cerrado'
                            : 'Sin cierre informado'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="rounded-lg border border-dashed p-4 text-xs text-slate-600">
            No hay movimientos de camas archivados para este episodio. Esto no significa que no haya
            tenido movimientos.
          </p>
        )}

        <section className="rounded-lg border border-slate-200/90 bg-slate-50/70 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-slate-800">Egreso y alta real</h3>
            {canOpenDischarge && hasValidAuthority && (
              <button
                type="button"
                disabled={!canSubmitDischarge}
                onClick={() => setCorrecting(true)}
                className="rounded-md border border-teal-700/70 bg-white px-2.5 py-1 text-xs font-medium text-teal-800 transition-colors hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-45"
              >
                Verificar o corregir alta real
              </button>
            )}
          </div>
          <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2">
            <div>
              <dt className="text-[11px] text-slate-500">Egreso informado por el sistema</dt>
              <dd className="font-medium text-slate-800">{systemDischarge || 'No informado'}</dd>
            </div>
            <div>
              <dt className="text-[11px] text-slate-500">Alta física verificada · Rapa Nui</dt>
              <dd className="font-medium text-slate-800 tabular-nums">
                {actual
                  ? `${actual.date} ${actual.time || '(hora desconocida)'}`
                  : 'Sin verificación'}
              </dd>
            </div>
            {row.correction?.reason && (
              <div className="sm:col-span-2">
                <dt className="text-[11px] text-slate-500">
                  Motivo de verificación
                  {row.correction.updatedBy.name ? ` · ${row.correction.updatedBy.name}` : ''}
                </dt>
                <dd className="text-slate-700">{row.correction.reason}</dd>
              </div>
            )}
          </dl>
        </section>
      </div>
    </BaseModal>
  );
};
