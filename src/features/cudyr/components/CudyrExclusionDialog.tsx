import { useEffect, useRef, useState } from 'react';
import { BaseModal } from '@/components/shared/BaseModal';
import type { CudyrReportRow } from '@/types/domain/cudyrReport';
import {
  CUDYR_EPISODELESS_EXCLUSION_REASONS,
  CUDYR_EXCLUSION_LABELS,
  type CudyrExclusionReason,
} from '@/types/domain/cudyrExclusion';
import { saveCudyrExclusion } from '@/services/cudyr/cudyrExclusionService';
import { cudyrEligibilityOrigin } from '@/features/cudyr/report/cudyrDailyControl';
import { cudyrDailyExclusionTarget } from '@/services/cudyr/cudyrReportFacts';
import { Info } from 'lucide-react';
import { CudyrCaseInfo } from './CudyrCaseInfo';

export const CudyrExclusionDialog = ({
  row,
  canEdit,
  onClose,
  onSaved,
}: {
  row: CudyrReportRow;
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => void;
}) => {
  const target = cudyrDailyExclusionTarget(row);
  const dischargeId = target?.dischargeId || '';
  const editable = canEdit && Boolean(target);
  const bed = row.bedName || row.bedId;
  const reasons = (
    dischargeId
      ? CUDYR_EPISODELESS_EXCLUSION_REASONS
      : (Object.keys(CUDYR_EXCLUSION_LABELS) as CudyrExclusionReason[])
  ).map(value => [value, CUDYR_EXCLUSION_LABELS[value]] as const);
  const [showInfo, setShowInfo] = useState(false);
  const [reason, setReason] = useState<CudyrExclusionReason | ''>(row.exclusion?.reason || '');
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<{ signature: string; id: string } | null>(null);
  const controller = useRef(new AbortController());
  const locked = useRef(false);
  useEffect(() => {
    const current = new AbortController();
    controller.current = current;
    return () => current.abort();
  }, []);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (locked.current || !canEdit || !confirmed || !note.trim() || !target) return;
    if (!reason && !row.exclusion?.reason) return;
    locked.current = true;
    setBusy(true);
    setError('');
    const payload = {
      date: row.date,
      ...target,
      expectedRevision: row.exclusion?.revision || 0,
      reason: reason || null,
      note: note.trim(),
    };
    const signature = JSON.stringify(payload);
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    try {
      const result = await saveCudyrExclusion(
        {
          ...payload,
          operationId: request.current.id,
          kind: 'save-daily-exclusion',
          schemaVersion: 1,
          confirmed: true,
        },
        controller.current.signal
      );
      if (
        !result.persisted ||
        result.exclusion.operationId !== request.current.id ||
        result.exclusion.date !== row.date ||
        result.exclusion.clinicalEpisodeId !== row.clinicalEpisodeId ||
        (result.exclusion.dischargeId || '') !== dischargeId
      )
        throw new Error('No se confirmó el guardado remoto. Reintente.');
      onSaved();
    } catch (caught) {
      if (!controller.current.signal.aborted)
        setError(caught instanceof Error ? caught.message : 'No se guardó la exclusión.');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return (
    <BaseModal
      isOpen
      onClose={() => {
        if (!busy) onClose();
      }}
      title={editable ? 'Excepción CUDYR' : 'Detalle de elegibilidad CUDYR'}
      size="md"
      closeOnBackdrop={!busy}
      showCloseButton={!busy}
    >
      <div className="space-y-4 text-sm">
        <p className="font-semibold">
          {row.patientName} · {row.date}
          {bed && ` · ${bed}`}
        </p>
        <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-xs">
          <span>
            {row.eligibility === 'no_elegible'
              ? 'Excluido'
              : row.eligibility === 'por_revisar'
                ? 'Sin confirmar'
                : 'Elegible'}{' '}
            · {cudyrEligibilityOrigin(row)}
          </span>
          <button
            type="button"
            aria-label="Información del caso"
            aria-expanded={showInfo}
            onClick={() => setShowInfo(!showInfo)}
            className="rounded-full p-1 text-slate-500 hover:bg-slate-200 focus-visible:outline focus-visible:outline-2"
          >
            <Info size={18} />
          </button>
        </div>
        {showInfo && <CudyrCaseInfo row={row} />}
        {editable && (
          <form onSubmit={submit} className="space-y-4">
            <p className="text-xs text-slate-500">
              Solo si falta una exclusión automática. Se aplica a este paciente y este día.
            </p>
            {dischargeId && (
              <p className="text-xs text-slate-500">
                Egreso sin episodio: la excepción queda ligada a este egreso del día.
              </p>
            )}
            <fieldset disabled={busy} className="space-y-3">
              <label className="block">
                Motivo de exclusión
                <select
                  className="mt-1 w-full rounded-lg border p-2"
                  value={reason}
                  onChange={e => setReason(e.target.value as CudyrExclusionReason | '')}
                >
                  <option value="">
                    {row.exclusion?.reason
                      ? 'Retirar exclusión manual y recalcular'
                      : 'Seleccione un motivo'}
                  </option>
                  {reasons.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                Observación breve
                <textarea
                  required
                  maxLength={500}
                  rows={2}
                  value={note}
                  onChange={e => setNote(e.target.value)}
                  className="mt-1 w-full rounded-lg border p-2"
                />
              </label>
              <label className="flex gap-2">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={e => setConfirmed(e.target.checked)}
                />
                Confirmo esta excepción para el día seleccionado.
              </label>
            </fieldset>
            <button
              type="submit"
              disabled={busy || !confirmed || !note.trim() || (!reason && !row.exclusion?.reason)}
              className="rounded-lg bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-40"
            >
              {busy
                ? 'Confirmando en HHR…'
                : !reason && row.exclusion?.reason
                  ? 'Retirar excepción'
                  : 'Guardar excepción'}
            </button>
          </form>
        )}
        {!target && (
          <p role="alert">
            Falta un episodio confirmado en el censo de este día. Revise el episodio antes de
            agregar una excepción.
          </p>
        )}
        {target && !canEdit && <p role="status">La excepción está disponible para consulta.</p>}
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
      </div>
    </BaseModal>
  );
};
