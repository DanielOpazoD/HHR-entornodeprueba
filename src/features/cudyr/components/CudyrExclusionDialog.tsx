import { useEffect, useRef, useState } from 'react';
import { BaseModal } from '@/components/shared/BaseModal';
import type { CudyrReportRow } from '@/types/domain/cudyrReport';
import {
  CUDYR_EPISODELESS_EXCLUSION_REASONS,
  CUDYR_EXCLUSION_LABELS,
  cudyrExclusionNoteRequired,
  type CudyrExclusionReason,
} from '@/types/domain/cudyrExclusion';
import { saveCudyrExclusion } from '@/features/cudyr/services/cudyrExclusionService';
import { cudyrEligibilityOrigin } from '@/features/cudyr/report/cudyrDailyControl';
import { cudyrDailyExclusionTarget } from '@/services/cudyr/cudyrReportFacts';
import { Info } from 'lucide-react';
import { CudyrCaseInfo } from './CudyrCaseInfo';

export const CudyrExclusionDialog = ({
  row,
  canEdit,
  refreshing = false,
  onClose,
  onSaved,
}: {
  row: CudyrReportRow;
  canEdit: boolean;
  refreshing?: boolean;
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
  const [note, setNote] = useState(row.exclusion?.note || '');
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

  const isWithdrawal = !reason && Boolean(row.exclusion?.reason);
  const noteRequired = cudyrExclusionNoteRequired(reason);
  const canSubmit =
    Boolean(target) &&
    canEdit &&
    !busy &&
    !refreshing &&
    (Boolean(reason) || isWithdrawal) &&
    (!noteRequired || Boolean(note.trim()));

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (locked.current || !canSubmit || !target) return;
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
      <div className="space-y-3.5 text-sm">
        <p className="font-semibold text-slate-900">
          {row.patientName} · {row.date}
          {bed && ` · ${bed}`}
        </p>
        <div className="flex items-center justify-between gap-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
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
            <Info size={16} />
          </button>
        </div>
        {showInfo && <CudyrCaseInfo row={row} />}
        {editable && (
          <form onSubmit={submit} className="space-y-3.5">
            <p className="text-xs text-slate-500">
              Se aplica únicamente a este paciente y al día seleccionado. No modifica el CUDYR
              registrado en Eloísa.
            </p>
            {dischargeId && (
              <p className="text-xs text-slate-500">
                Egreso sin episodio: la excepción queda ligada a este egreso del día.
              </p>
            )}
            <fieldset disabled={busy || refreshing} className="space-y-3">
              <label className="block text-xs font-medium text-slate-700">
                Motivo de exclusión
                <select
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                  value={reason}
                  onChange={e => {
                    const nextReason = e.target.value as CudyrExclusionReason | '';
                    setReason(nextReason);
                    // Withdrawing an existing exclusion always requires fresh justification,
                    // never silently reusing the original exclusion note.
                    if (!nextReason && row.exclusion?.reason) {
                      setNote('');
                    }
                  }}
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
              <label className="block text-xs font-medium text-slate-700">
                <span>Observación breve</span>{' '}
                <span className="font-normal text-slate-400">
                  {noteRequired ? '(requerida)' : '(opcional)'}
                </span>
                <textarea
                  required={noteRequired}
                  maxLength={500}
                  rows={2}
                  value={note}
                  placeholder={
                    noteRequired
                      ? 'Indique brevemente el fundamento clínico…'
                      : 'Opcional: antecedente breve…'
                  }
                  onChange={e => setNote(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-900 focus:border-teal-600 focus:outline-none"
                />
              </label>
            </fieldset>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 disabled:opacity-40"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={!canSubmit}
                className="rounded-lg bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:opacity-40"
              >
                {busy
                  ? 'Confirmando en HHR…'
                  : isWithdrawal
                    ? 'Retirar excepción'
                    : 'Guardar excepción'}
              </button>
            </div>
          </form>
        )}
        {!target && (
          <p role="alert" className="text-xs text-amber-900">
            Falta un episodio confirmado en el censo de este día. Revise el episodio antes de
            agregar una excepción.
          </p>
        )}
        {target && !canEdit && <p role="status">La excepción está disponible para consulta.</p>}
        {error && (
          <p role="alert" className="text-xs text-red-700">
            {error}
          </p>
        )}
      </div>
    </BaseModal>
  );
};
