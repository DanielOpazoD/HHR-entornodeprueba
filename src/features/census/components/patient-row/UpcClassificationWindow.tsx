import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, LoaderCircle, ShieldCheck } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { useDailyRecordBedActions } from '@/context/useDailyRecordScopedActions';
import { useDailyRecordBeds } from '@/context/DailyRecordContext';
import { useAuth } from '@/context/AuthContext';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import type { PatientData } from '@/types/domain/patient';
import type { UpcChecklistAuditActor, UpcRoundEvaluation } from '@/domain/upc/upcContracts';
import { resolveUpcClassification } from '@/domain/upc/upcClassification';
import { resolveUpcEpisodeIdentity } from '@/domain/upc/upcRoundSubject';
import { useSingleFlightAsyncCommand } from '@/features/census/hooks/useSingleFlightAsyncCommand';
import { UpcChecklistPanel } from './UpcChecklistPanel';
import { UpcEvaluationHistoryPanel } from './UpcEvaluationHistoryPanel';
import { UpcClassificationRowItem } from './UpcClassificationRowItem';
import {
  buildUpcClassificationRows,
  buildUpcRoundEvaluation,
  createUpcRowDraft,
  hasUpcDraftChanges,
  upcDraftStillMatches,
  type UpcClassificationRow,
  type UpcRowDraft,
} from './upcClassificationWindowModel';

interface UpcBedCriteriaDraftPanelProps {
  row: UpcClassificationRow;
  patient: PatientData;
  criteria: { uci: string[]; uti: string[] };
  readOnly: boolean;
  saving?: boolean;
  date: string;
  onToggleUci: (id: string) => void;
  onToggleUti: (id: string) => void;
}

/**
 * Criteria editor of the day panel: the same checklist and history as the census, but the draft
 * lives in the window and is signed once with «Confirmar cambios» — no nurse field or per-bed save.
 */
export const UpcBedCriteriaDraftPanel: React.FC<UpcBedCriteriaDraftPanelProps> = ({
  row,
  patient,
  criteria,
  readOnly,
  saving = false,
  date,
  onToggleUci,
  onToggleUti,
}) => {
  const uci = new Set(criteria.uci);
  const uti = new Set(criteria.uti);

  return (
    <UpcChecklistPanel
      bedId={row.bedName}
      readOnly={readOnly}
      saving={saving}
      draftUci={uci}
      draftUti={uti}
      draftClassification={resolveUpcClassification({ uciCriteria: uci, utiCriteria: uti })}
      hasDraftCriteria={uci.size > 0 || uti.size > 0}
      uciAllowed={row.uciAllowed}
      onToggleUci={onToggleUci}
      onToggleUti={onToggleUti}
      embedded
      historyContent={<UpcEvaluationHistoryPanel patient={patient} date={date} />}
    />
  );
};

interface UpcClassificationWindowProps {
  currentDateString: string;
  readOnly?: boolean;
  initialBedId?: string | null;
  onClose: () => void;
}

export const UpcClassificationWindow: React.FC<UpcClassificationWindowProps> = props => {
  const { currentUser } = useAuth();
  const epoch = useSessionEpoch();
  const actor = currentUser?.uid
    ? {
        uid: currentUser.uid,
        displayName:
          currentUser.displayName?.trim() || currentUser.email?.trim() || currentUser.uid,
      }
    : null;
  return (
    <UpcRound key={`${props.currentDateString}:${actor?.uid}:${epoch}`} {...props} actor={actor} />
  );
};

const UpcRound: React.FC<
  UpcClassificationWindowProps & { actor: UpcChecklistAuditActor | null }
> = ({ currentDateString, readOnly = false, initialBedId = null, onClose, actor }) => {
  const beds = useDailyRecordBeds();
  const { confirmUpcRound } = useDailyRecordBedActions();
  const [selection, setSelection] = useState({ key: initialBedId, visit: 0 });
  const selectRow = (key: string) => setSelection(current => ({ key, visit: current.visit + 1 }));
  const [drafts, setDrafts] = useState<Record<string, UpcRowDraft>>({});
  const [message, setMessage] = useState('');
  const [retry, setRetry] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const initialPatient = useRef<HTMLButtonElement>(null);
  const { runSingleFlightAsync, isInFlight, isMounted } = useSingleFlightAsyncCommand();
  const pending = useRef<Record<string, UpcRoundEvaluation>>({});
  const rows = useMemo(
    () => buildUpcClassificationRows(beds, currentDateString),
    [beds, currentDateString]
  );
  const [hasVerifiedInitialBed, setHasVerifiedInitialBed] = useState(!initialBedId);
  const initialRowPresent = !initialBedId || rows.some(row => row.key === initialBedId);
  if (!hasVerifiedInitialBed && initialRowPresent) {
    setHasVerifiedInitialBed(true);
  }
  const missingRequestedInitialRow = !hasVerifiedInitialBed && !initialRowPresent;
  useLayoutEffect(() => {
    if (missingRequestedInitialRow) {
      onClose();
    }
  }, [missingRequestedInitialRow, onClose]);
  const selectedRow = missingRequestedInitialRow
    ? undefined
    : (rows.find(row => row.key === selection.key) ??
      rows.find(row => row.pendingReason) ??
      rows[0]);
  if (!missingRequestedInitialRow && selectedRow && selection.key !== selectedRow.key)
    setSelection({ ...selection, key: selectedRow.key });
  const currentDraft = (row: UpcClassificationRow) => {
    const draft = drafts[row.key];
    return draft?.row.episodeIdentity === row.episodeIdentity ? draft : undefined;
  };
  const confirmedCount = rows.filter(row => !row.pendingReason && !currentDraft(row)).length;
  const subjectOf = (row: UpcClassificationRow) =>
    row.isCrib ? beds?.[row.bedId]?.clinicalCrib : beds?.[row.bedId];
  const selectedPatient = selectedRow && subjectOf(selectedRow);
  const selectedCount = Object.keys(drafts).length;
  const canEdit = Boolean(actor && !readOnly);

  const draftFor = (row: UpcClassificationRow) => {
    return currentDraft(row) ?? createUpcRowDraft(row, subjectOf(row)?.upcChecklist);
  };

  const editDraft = (row: UpcClassificationRow, change: (draft: UpcRowDraft) => UpcRowDraft) => {
    if (!canEdit || isInFlight()) return;
    const draft = change(draftFor(row));
    setDrafts(current => {
      const next = { ...current };
      if (hasUpcDraftChanges(draft)) next[row.key] = draft;
      else delete next[row.key];
      return next;
    });
    delete pending.current[row.key];
    setMessage('');
    setRetry(false);
  };
  const toggleCriterion = (row: UpcClassificationRow, level: 'uci' | 'uti', id: string) =>
    editDraft(row, draft => {
      const criteria = draft.noCriteria ? { uci: [], uti: [] } : draft;
      const previous: string[] = criteria[level];
      return {
        ...draft,
        ...criteria,
        noCriteria: false,
        [level]: previous.includes(id) ? previous.filter(value => value !== id) : [...previous, id],
      };
    });

  const requestClose = () => {
    if (isInFlight()) return;
    if (selectedCount)
      setMessage(
        'Tienes marcaciones sin confirmar. Pulsa «Confirmar cambios» o «Cancelar» para cerrar.'
      );
    else onClose();
  };

  const confirmChanges = async () => {
    if (!actor || !canEdit || !selectedCount || isInFlight()) return;
    const changes = Object.values(drafts);
    const stale = changes.filter(
      draft => !upcDraftStillMatches(draft, subjectOf(draft.row), pending.current[draft.row.key])
    );
    const firstStale = stale[0];
    if (firstStale) {
      const next = { ...drafts };
      for (const draft of stale) {
        const { row } = draft;
        const subject = subjectOf(row);
        delete pending.current[row.key];
        if (resolveUpcEpisodeIdentity(subject) !== row.episodeIdentity) delete next[row.key];
        else next[row.key] = { ...draft, previousChecklist: subject?.upcChecklist };
      }
      setDrafts(next);
      selectRow(firstStale.row.key);
      setMessage(
        `Cambió el paciente o la evaluación en ${stale.map(draft => draft.row.bedName).join(', ')}. Revisa la ronda antes de confirmar.`
      );
      return;
    }
    const evaluatedAt = new Date().toISOString();
    const evaluations = changes.map(
      draft =>
        (pending.current[draft.row.key] ??= buildUpcRoundEvaluation(
          draft,
          actor,
          currentDateString,
          evaluatedAt
        ))
    );
    await runSingleFlightAsync(async () => {
      setIsSaving(true);
      setMessage('');
      setRetry(false);
      try {
        // The shared census writer presents the single server outcome for this round.
        const confirmed = await confirmUpcRound(evaluations);
        if (!isMounted()) return;
        if (confirmed) onClose();
        else setRetry(true);
      } catch {
        if (isMounted()) setRetry(true);
      } finally {
        if (isMounted()) setIsSaving(false);
      }
    });
  };

  const selectedDraft = selectedRow && draftFor(selectedRow);
  if (missingRequestedInitialRow) {
    return null;
  }

  return (
    <BaseModal
      isOpen
      onClose={requestClose}
      initialFocusRef={initialPatient}
      title={
        <>
          Clasificación UPC{' '}
          <span className="block text-xs font-medium text-slate-500 sm:ml-1 sm:inline-block">
            <span className="max-sm:sr-only">·</span> {confirmedCount} de {rows.length}{' '}
            {rows.length === 1 ? 'confirmada' : 'confirmadas'}
          </span>
        </>
      }
      icon={<ShieldCheck aria-hidden="true" />}
      headerIconColor="text-teal-700"
      size="5xl"
      closeOnBackdrop
      className="flex max-h-[calc(100dvh-2rem)] flex-col [&>div:first-child]:shrink-0 [&>div:first-child]:py-2"
      bodyClassName="flex min-h-0 max-h-none flex-col"
    >
      {message && (
        <p
          role="alert"
          className="border-b border-amber-100 bg-amber-50 px-4 py-2 text-xs text-amber-800"
        >
          {message}
        </p>
      )}

      <div className="grid min-h-0 grid-cols-1 overflow-hidden md:max-h-[min(72dvh,30rem)] md:grid-cols-[minmax(310px,34%)_1fr] max-md:grid-rows-[auto_minmax(0,1fr)]">
        <ul className="min-h-0 overflow-y-auto overscroll-contain border-b border-slate-200 max-md:max-h-[25dvh] md:border-b-0 md:border-r">
          {rows.map(row => (
            <UpcClassificationRowItem
              key={row.key}
              row={row}
              isSelected={row.key === selectedRow?.key}
              buttonRef={row.key === selectedRow?.key ? initialPatient : undefined}
              draft={currentDraft(row)}
              canEdit={canEdit}
              saving={isSaving}
              onToggleMark={checked => {
                selectRow(row.key);
                // Desmarcar tras quitar el último criterio recupera la evaluación guardada.
                editDraft(row, draft =>
                  !checked && !draft.noCriteria
                    ? createUpcRowDraft(row, draft.previousChecklist)
                    : { ...draft, noCriteria: checked }
                );
              }}
              onSelect={selectRow}
            />
          ))}
          {rows.length === 0 && (
            <li className="px-3 py-6 text-center text-xs text-slate-500">
              No hay pacientes en camas clasificables (R1–R4, Neo 1-2).
            </li>
          )}
        </ul>

        <div key={selection.visit} className="min-h-0 min-w-0 overflow-y-auto overscroll-contain">
          {selectedRow && selectedPatient && selectedDraft ? (
            <UpcBedCriteriaDraftPanel
              key={`${selectedRow.key}:${selectedRow.episodeIdentity}`}
              row={selectedRow}
              criteria={selectedDraft.noCriteria ? { uci: [], uti: [] } : selectedDraft}
              readOnly={!canEdit}
              saving={isSaving}
              onToggleUci={id => toggleCriterion(selectedRow, 'uci', id)}
              onToggleUti={id => toggleCriterion(selectedRow, 'uti', id)}
              patient={selectedPatient}
              date={currentDateString}
            />
          ) : (
            <p className="px-2 py-6 text-center text-xs text-slate-500">
              Selecciona una cama para ver su evaluación.
            </p>
          )}
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-slate-200 px-4 py-2.5">
        <span className="sr-only" role="status">
          {selectedRow && `Cama seleccionada: ${selectedRow.bedName}, ${selectedRow.patientName}`}
        </span>
        <button
          type="button"
          onClick={onClose}
          disabled={isSaving}
          className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300"
        >
          Cancelar
        </button>
        <button
          type="button"
          onClick={() => void confirmChanges()}
          disabled={isSaving || selectedCount === 0 || !canEdit}
          className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-teal-800 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-500"
        >
          {isSaving ? (
            <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
          ) : (
            <Check size={14} aria-hidden="true" />
          )}
          {isSaving
            ? 'Confirmando…'
            : selectedCount > 0
              ? `${retry ? 'Reintentar confirmación' : 'Confirmar cambios'} (${selectedCount})`
              : 'Confirmar cambios'}
        </button>
      </footer>
    </BaseModal>
  );
};
