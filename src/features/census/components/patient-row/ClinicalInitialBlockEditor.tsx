import type { PatientData } from '@/types/domain/patient';

import { buildPatientRowSaveScopeKey } from '@/features/census/controllers/patientRowInputController';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { Check, RotateCcw, X } from 'lucide-react';
import { SPECIALTY_OPTIONS } from '@/constants/clinicalSpecialtyConstants';
import { buildRestoreEloisaDiagnosisPatch } from '@/shared/census/diagnosisManualOverridePolicy';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { useStaffContext } from '@/context/StaffContext';
import {
  professionalSpecialtyToPatientSpecialty,
  findProfessionalByCatalogKey,
} from '@/services/staff/treatingPhysicianCatalog';
import { TreatingPhysicianSelect } from './TreatingPhysicianSelect';
import type { PatientRowPatientPatch } from '@/features/census/components/patient-row/patientRowContracts';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useSessionEpoch } from '@/hooks/useSessionEpoch';
import { useClinicalDraftRecovery } from './useClinicalDraftRecovery';
import { useClinicalDraftGuard } from './useClinicalDraftGuard';
import { usePatientRowSaveState } from './usePatientRowSaveState';
import type { PatientRowSaveResult } from '@/features/census/components/patient-row/inputCellTypes';
import { usePortalPopoverRuntime } from '@/hooks/usePortalPopoverRuntime';
import { resolveClinicalInitialBlockEditorPosition } from '@/features/census/controllers/clinicalInitialBlockEditorPosition';
import {
  buildClinicalInitialBlockDraft,
  buildClinicalInitialBlockPatch,
  isKnownSpecialtyOption,
  type ClinicalInitialBlockDraft,
} from '@/features/census/controllers/clinicalInitialBlockEditorController';
interface ClinicalInitialBlockEditorProps {
  data: PatientData;
  currentDateString?: string;
  readOnly?: boolean;
  diagnosisPaddingClassName?: string;
  onMultipleUpdate?: (fields: PatientRowPatientPatch) => PatientRowSaveResult;
}

const clinicalBlockButtonClassName = clsx(
  'census-inline-field min-h-7 w-full rounded border border-transparent bg-transparent px-2 text-left text-[13px] transition-colors',
  'hover:bg-neutral-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-neutral-500'
);

interface ClinicalInitialBlockPopoverProps {
  data: PatientData;
  scopeKey: string;
  dated: boolean;
  readOnly: boolean;
  triggerLabel: string;
  triggerRef: React.RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onMultipleUpdate?: (fields: PatientRowPatientPatch) => PatientRowSaveResult;
}

const ClinicalInitialBlockPopover: React.FC<ClinicalInitialBlockPopoverProps> = ({
  data,
  scopeKey,
  dated,
  readOnly,
  triggerLabel,
  triggerRef,
  onClose,
  onMultipleUpdate,
}) => {
  const saveState = usePatientRowSaveState(scopeKey);
  const { professionalsCatalog = [] } = useStaffContext();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [author] = useState(() => guardAuthoringSession());
  const latest = useMemo(
    () => buildClinicalInitialBlockDraft(data, professionalsCatalog),
    [data, professionalsCatalog]
  );
  const [initial, setInitial] = useState(latest);
  const [draft, setDraft] = useState(initial);
  const epoch = useSessionEpoch();
  const [openedAt] = useState(epoch);
  const recovery = useClinicalDraftRecovery(
    author,
    data,
    dated && !readOnly ? scopeKey : undefined,
    initial,
    draft
  );
  const { delta, offer } = recovery;
  const dirty = !!delta;
  const online = useOnlineStatus();
  const specialtyOffline =
    !online &&
    delta?.specialtySelection !== undefined &&
    delta.specialtySelection !== latest.specialtySelection;
  const hasOfflineSaveableChanges =
    delta != null && (delta.pathology !== undefined || delta.treatingPhysicianKey !== undefined);
  const onlySpecialtyBlockedOffline = specialtyOffline && !hasOfflineSaveableChanges;
  const physician = offer?.delta.treatingPhysicianKey ?? delta?.treatingPhysicianKey;
  const selected = physician
    ? findProfessionalByCatalogKey(professionalsCatalog, physician)
    : undefined;
  const concurrent: Partial<ClinicalInitialBlockDraft> = {};
  if (delta && latest !== initial) {
    for (const field of Object.keys(delta) as (keyof ClinicalInitialBlockDraft)[]) {
      if (latest[field] !== initial[field] && latest[field] !== delta[field])
        concurrent[field] = latest[field];
    }
  }
  const overlap = Object.keys(concurrent).length > 0;
  const conflict = overlap || recovery.conflict || !!(physician && !selected);
  const cannotSave = !!offer || conflict || onlySpecialtyBlockedOffline;
  useEffect(() => {
    if (epoch !== openedAt) onClose();
  }, [epoch, openedAt, onClose]);
  const guard = useClinicalDraftGuard(popoverRef, !readOnly && dirty, saveState.isSaving);
  const syncing = guard.review === 'sync';

  useEffect(() => {
    if (guard.review) popoverRef.current?.querySelector<HTMLElement>('[data-resume]')?.focus();
  }, [guard.review]);

  const closeEditor = useCallback(() => {
    const shouldRestoreFocus = Boolean(popoverRef.current?.contains(document.activeElement));
    onClose();
    if (shouldRestoreFocus) {
      triggerRef.current?.focus();
    }
  }, [onClose, triggerRef]);

  useEffect(() => {
    const popover = popoverRef.current;
    if (!popover) return;
    const field = readOnly ? null : popover.querySelector<HTMLElement>('textarea, select, input');
    (field ?? popover.querySelector('button'))?.focus();
  }, [readOnly]);

  const resolvePosition = useCallback(() => {
    const anchorRect = triggerRef.current?.getBoundingClientRect();
    if (!anchorRect) return null;

    const panelRect = popoverRef.current?.getBoundingClientRect();
    return resolveClinicalInitialBlockEditorPosition({
      anchorRect,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      panelWidth: panelRect?.width,
      panelHeight: panelRect?.height,
    });
  }, [triggerRef]);

  const returnToDraft = () => {
    guard.finish(false);
    popoverRef.current?.querySelector('textarea')?.focus();
  };
  const requestClose = () => {
    if (saveState.isSaving) return;
    if (guard.review) return returnToDraft();
    if (guard.pending) return guard.requestClose();
    closeEditor();
  };
  const complete = () => {
    if (!offer) recovery.remove();
    guard.finish(author.isCurrent());
    closeEditor();
  };

  const { position } = usePortalPopoverRuntime({
    isOpen: true,
    anchorRef: triggerRef,
    popoverRef,
    initialPosition: { top: 8, left: 8, placement: 'bottom' as const },
    resolvePosition,
    closeOnScroll: !guard.pending,
    closeOnOutsideClick: !guard.pending,
    onClose: requestClose,
  });

  const saveDraft = async (action: 'save' | 'restore' = 'save') => {
    const restoreSource = action === 'restore';
    if (readOnly || cannotSave || !author.isCurrent()) return;
    if (restoreSource && dirty) return;
    const effectiveDelta = specialtyOffline
      ? { ...delta, specialtySelection: undefined }
      : (delta ?? {});
    const patch = restoreSource
      ? buildRestoreEloisaDiagnosisPatch()
      : buildClinicalInitialBlockPatch(
          effectiveDelta,
          latest,
          professionalsCatalog,
          data,
          selected
        );
    if (!patch) return;
    if (!Object.keys(patch).length || (await saveState.save(() => onMultipleUpdate?.(patch))))
      complete();
    else guard.finish(false);
  };

  if (openedAt !== epoch) return null;
  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-label={triggerLabel}
      className="fixed z-[120] max-h-[calc(100dvh-16px)] w-96 max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-xl"
      style={{ top: position.top, left: position.left }}
      data-testid={`clinical-block-editor-${data.bedId}`}
      onKeyDown={event => {
        // ESC cierra; Enter sin Shift guarda desde el campo de texto — así Enter sobre
        // Cancelar/Cerrar o el select de especialidad conserva su acción y Shift+Enter inserta salto.
        const targetTag = (event.target as HTMLElement).tagName;
        if (event.key === 'Escape') {
          event.stopPropagation();
          requestClose();
        } else if (
          event.key === 'Enter' &&
          !event.shiftKey &&
          (targetTag === 'INPUT' || targetTag === 'TEXTAREA')
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!guard.review) void saveDraft();
        }
      }}
    >
      <button
        type="button"
        className="absolute right-2 top-2 rounded p-0.5 text-slate-400 hover:text-slate-600"
        title="Cerrar"
        aria-label="Cerrar bloque clínico"
        onClick={requestClose}
        disabled={saveState.isSaving}
      >
        <X size={13} />
      </button>

      {readOnly && (
        <div className="space-y-2 p-3 pt-5" role="region" aria-label="Diagnóstico">
          <p className="text-[11px] font-semibold text-slate-600">Diagnóstico</p>
          <p className="whitespace-pre-wrap break-words text-[13px] text-slate-800">
            {data.pathology || 'Sin información registrada'}
          </p>
        </div>
      )}
      {!readOnly && (
        <fieldset disabled={saveState.isSaving} className="space-y-2 p-3 pt-4">
          {offer && (
            <div className="rounded-md border border-teal-100 bg-teal-50 p-2 text-xs text-teal-950">
              <p className="font-semibold">Borrador sin guardar en este equipo</p>
              {conflict && (
                <p className="mt-1">
                  Los datos cambiaron. Puedes consultar el borrador sin reemplazar el registro
                  actual.
                </p>
              )}
              <div className="my-1 max-h-24 overflow-auto break-words">
                {offer.delta.pathology !== undefined && (
                  <p>Diagnóstico · {offer.delta.pathology || 'Sin diagnóstico'}</p>
                )}
                {offer.delta.specialtySelection !== undefined && (
                  <p>Especialidad · {offer.delta.specialtySelection || 'Sin asignar'}</p>
                )}
                {physician !== undefined && (
                  <p>
                    Médico ·{' '}
                    {selected ? selected.name : physician ? 'Fuera del catálogo' : 'Sin asignar'}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-3">
                {!conflict && !dirty && (
                  <button
                    type="button"
                    className="rounded bg-teal-700 px-2 py-1 font-semibold text-white"
                    onClick={() => {
                      const recovered = recovery.restore();
                      if (recovered) setDraft(recovered);
                    }}
                  >
                    Restaurar borrador
                  </button>
                )}
                <button
                  type="button"
                  className="py-1 text-slate-700 underline"
                  onClick={recovery.remove}
                >
                  Descartar borrador
                </button>
              </div>
            </div>
          )}
          {!offer && overlap && !recovery.conflict && (
            <div role="alert" className="text-xs text-amber-800">
              Estos datos cambiaron mientras editabas.
              {concurrent.pathology !== undefined && (
                <p>Diagnóstico actual · {data.pathology || 'Sin diagnóstico'}</p>
              )}
              {concurrent.specialtySelection !== undefined && (
                <p>Especialidad actual · {data.specialty || 'Sin asignar'}</p>
              )}
              {concurrent.treatingPhysicianKey !== undefined && (
                <p>Médico actual · {data.treatingPhysicianName || 'Sin asignar'}</p>
              )}
              <button
                type="button"
                className="underline"
                onClick={() => {
                  setInitial({ ...initial, ...concurrent });
                  setDraft({ ...draft, ...concurrent });
                }}
              >
                Usar datos actuales y mantener mis otros cambios
              </button>
            </div>
          )}
          {!offer && conflict && (!overlap || recovery.conflict) && (
            <p role="alert" className="text-xs text-amber-800">
              El registro cambió. Vuelve a abrirlo antes de guardar.
            </p>
          )}
          {dirty && recovery.failed && (
            <p role="status" className="text-xs text-amber-800">
              Sin respaldo temporal. Guarda antes de salir.
            </p>
          )}
          <fieldset disabled={syncing || !!offer} className="space-y-2">
            <TreatingPhysicianSelect
              bedId={data.bedId}
              currentPhysicianName={data.treatingPhysicianName}
              professionals={professionalsCatalog}
              value={draft.treatingPhysicianKey}
              onChange={(key, professional) => {
                const configuredSpecialty = professionalSpecialtyToPatientSpecialty(
                  professional?.specialty
                );
                setDraft(current => ({
                  ...current,
                  treatingPhysicianKey: key,
                  ...(configuredSpecialty
                    ? {
                        specialtySelection: isKnownSpecialtyOption(configuredSpecialty)
                          ? configuredSpecialty
                          : 'Otro',
                      }
                    : {}),
                }));
              }}
            />

            <label className="block">
              <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                Diagnóstico
              </span>
              <textarea
                id={`clinical-block-pathology-${data.bedId}`}
                name={`clinical-block-pathology-${data.bedId}`}
                data-testid={`clinical-block-pathology-${data.bedId}`}
                rows={3}
                className="min-h-[4.5rem] w-full resize-y rounded border border-slate-200 px-2 py-1.5 text-[13px] leading-snug focus:border-medical-500 focus:outline-none focus:ring-2 focus:ring-medical-500/20"
                value={draft.pathology}
                onChange={event =>
                  setDraft(current => ({ ...current, pathology: event.target.value }))
                }
              />
            </label>

            {data.diagnosisManualOverride && (
              <div
                className="flex items-center justify-between gap-2 rounded border border-slate-200 bg-slate-50 px-2 py-1.5 text-[11px] text-slate-600"
                data-testid={`clinical-block-manual-diagnosis-notice-${data.bedId}`}
              >
                <span>
                  {data.diagnosisManualOverrideBase
                    ? 'Editado a mano · volverá a actualizarse si cambia en Eloísa.'
                    : 'Editado a mano · no se actualiza desde Eloísa.'}
                </span>
                <button
                  type="button"
                  data-testid={`clinical-block-restore-eloisa-diagnosis-${data.bedId}`}
                  className="inline-flex shrink-0 items-center gap-1 font-semibold text-teal-700 hover:text-teal-800 hover:underline disabled:opacity-50"
                  disabled={saveState.isSaving || dirty || cannotSave}
                  onClick={() => void saveDraft('restore')}
                >
                  <RotateCcw size={11} />
                  Sincronizar con Eloísa
                </button>
              </div>
            )}

            <label className="block">
              <span className="mb-1 block text-[11px] font-semibold text-slate-600">
                Especialidad
              </span>
              <select
                id={`clinical-block-specialty-${data.bedId}`}
                name={`clinical-block-specialty-${data.bedId}`}
                data-testid={`clinical-block-specialty-${data.bedId}`}
                className="h-8 w-full rounded border border-slate-200 px-2 text-[12px] focus:border-medical-500 focus:outline-none focus:ring-2 focus:ring-medical-500/20"
                value={draft.specialtySelection}
                onChange={event =>
                  setDraft(current => ({
                    ...current,
                    specialtySelection: event.target.value,
                  }))
                }
              >
                <option value="">-- Esp --</option>
                {SPECIALTY_OPTIONS.map(option => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>
          {specialtyOffline && (
            <p role="status" className="text-xs text-amber-800">
              {hasOfflineSaveableChanges
                ? 'Sin conexión: puedes guardar diagnóstico y médico; la especialidad requiere conexión.'
                : 'La especialidad requiere conexión. Vuelve a conectarte para guardar los cambios.'}
            </p>
          )}
          {saveState.isSaving && (
            <p role="status" className="text-[11px] text-slate-500">
              Guardando cambios…
            </p>
          )}
          {saveState.failed && (
            <p role="alert" className="text-[11px] text-red-700">
              No se pudo confirmar todo el cambio. Revisa los datos e inténtalo de nuevo.
            </p>
          )}
          {guard.review && (
            <p role="alert" className="text-xs font-medium text-amber-800">
              {data.bedId} · Hay cambios sin guardar{syncing ? ' antes de sincronizar.' : '.'}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            {guard.review && (
              <button
                type="button"
                className="px-1 text-xs text-slate-600 underline"
                data-resume
                onClick={returnToDraft}
              >
                Volver a editar
              </button>
            )}
            <button
              type="button"
              className="rounded border border-slate-200 px-2 py-1 text-[12px] font-semibold text-slate-600 hover:bg-slate-50"
              onClick={complete}
            >
              {syncing ? 'Descartar y sincronizar' : dirty ? 'Descartar' : 'Cancelar'}
            </button>
            <button
              type="button"
              data-testid={`clinical-block-save-${data.bedId}`}
              className="inline-flex items-center gap-1 rounded border border-teal-600 bg-teal-600 px-2 py-1 text-[12px] font-semibold text-white hover:bg-teal-700"
              disabled={saveState.isSaving || cannotSave}
              onClick={() => void saveDraft()}
            >
              <Check size={13} />
              {saveState.isSaving ? 'Guardando…' : syncing ? 'Guardar y sincronizar' : 'Guardar'}
            </button>
          </div>
        </fieldset>
      )}
    </div>,
    document.body
  );
};

export const ClinicalInitialBlockEditor: React.FC<ClinicalInitialBlockEditorProps> = ({
  data,
  currentDateString,
  readOnly = false,
  diagnosisPaddingClassName,
  onMultipleUpdate,
}) => {
  const triggerLabel = readOnly ? 'Ver diagnóstico' : 'Editar diagnóstico';
  const scopeKey = buildPatientRowSaveScopeKey(currentDateString, data);
  const [openScope, setOpenScope] = useState<string>();
  if (openScope !== undefined && openScope !== scopeKey) setOpenScope(undefined);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const handleClose = useCallback(() => setOpenScope(undefined), []);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={clinicalBlockButtonClassName}
        title={triggerLabel}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
          setOpenScope(scopeKey);
        }}
      >
        <span className="sr-only">{triggerLabel} </span>
        <span
          className={clsx(
            'break-words leading-snug line-clamp-2',
            data.pathology ? 'text-slate-800' : 'text-slate-400 italic',
            diagnosisPaddingClassName
          )}
        >
          {data.pathology || 'Diagnóstico'}
        </span>
      </button>

      {openScope === scopeKey && (
        <ClinicalInitialBlockPopover
          data={data}
          scopeKey={scopeKey}
          dated={!!currentDateString}
          readOnly={readOnly}
          triggerLabel={triggerLabel}
          triggerRef={triggerRef}
          onClose={handleClose}
          onMultipleUpdate={onMultipleUpdate}
        />
      )}
    </>
  );
};
