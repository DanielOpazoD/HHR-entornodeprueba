import React, { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PatientRowSaveResult } from './inputCellTypes';
import { usePatientRowSaveState } from './usePatientRowSaveState';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { useAuth } from '@/context/AuthContext';
import { useFeatureFlag } from '@/features/census/hooks/useFeatureFlag';
import { usePortalPopoverRuntime } from '@/hooks/usePortalPopoverRuntime';
import { canPublishSpecialtyDecision } from '@/shared/access/operationalAccessPolicy';
import type { SpecialtyDecisionMeta } from '@/types/domain/specialtyDecision';
import type { SpecialtyTarget } from '@/features/census/services/specialtyJevClient';
import {
  SPECIALTY_OPTIONS,
  SPECIALTY_CHIP_STYLES,
  SPECIALTY_CHIP_FALLBACK,
} from '@/constants/clinicalSpecialtyConstants';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

export const SpecialtyBadge = ({
  specialty,
  decision,
  readOnly = false,
}: {
  specialty: string;
  decision?: SpecialtyDecisionMeta;
  readOnly?: boolean;
}) => {
  const assigned = specialty.length > 0;
  const badge = assigned ? (
    <span
      className={clsx(
        'truncate rounded px-1 py-px text-[10px] font-medium ring-1',
        SPECIALTY_CHIP_STYLES[specialty] ?? SPECIALTY_CHIP_FALLBACK,
        !readOnly && 'cursor-pointer'
      )}
    >
      {specialty}
    </span>
  ) : (
    <span
      className={clsx(
        'inline-flex items-center gap-0.5 rounded border border-dashed border-slate-300 bg-slate-50 px-1 py-px text-[9px] font-medium text-slate-500',
        !readOnly && 'cursor-pointer hover:bg-slate-100'
      )}
    >
      {decision?.source === 'manual' ? 'Sin asignar · manual' : 'Pendiente asignar'}
    </span>
  );
  return readOnly ? (
    <span
      className="inline-flex min-w-6 min-h-6 -my-1 items-center"
      title={assigned ? `Especialidad: ${specialty}` : 'Sin especialidad'}
    >
      {badge}
    </span>
  ) : (
    badge
  );
};

interface MemoryControlsProps {
  busy: boolean;
  confirmMemory: boolean;
  onConfirmChange: (confirmed: boolean) => void;
  onRemember: () => void;
}

export const SpecialtyMemoryControls = ({
  busy,
  confirmMemory,
  onConfirmChange,
  onRemember,
}: MemoryControlsProps) => {
  const { role } = useAuth();
  const enabled = useFeatureFlag('SPECIALTY_RULES_MEMORY');
  if (!enabled || !canPublishSpecialtyDecision(role)) return null;
  return (
    <div className="mt-1 border-t border-slate-200 px-1.5 py-1 text-[11px]">
      {confirmMemory ? (
        <>
          <p>¿Publicar una regla futura para el CIE-10 de este episodio?</p>
          <button
            type="button"
            onClick={onRemember}
            disabled={busy}
            className="mr-2 font-semibold text-teal-700 disabled:opacity-50"
          >
            Confirmar publicación
          </button>
          <button type="button" onClick={() => onConfirmChange(false)} disabled={busy}>
            Cancelar
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={() => onConfirmChange(true)}
          className="text-slate-600 hover:text-teal-700"
        >
          Recordar CIE-10 para futuras asignaciones
        </button>
      )}
    </div>
  );
};

const SpecialtyRoundEntry = lazyWithRetry(() =>
  import('../specialty-round/SpecialtyRoundEntry').then(module => ({
    default: module.SpecialtyRoundEntry,
  }))
);

const SpecialtyTools = (props: React.ComponentProps<typeof SpecialtyRoundEntry>) =>
  useFeatureFlag('SPECIALTY_JEV_CONSULTATION') ? (
    <Suspense fallback={null}>
      <SpecialtyRoundEntry {...props} />
    </Suspense>
  ) : null;

interface SpecialtyChipProps {
  censusDate?: string;
  saveScopeKey?: string;
  specialty: string;
  decision?: SpecialtyDecisionMeta;
  readOnly?: boolean;
  onAssign: (value: string) => PatientRowSaveResult;
  scope?: SpecialtyTarget;
  cie10Code?: string;
}

const styleFor = (specialty: string): string =>
  SPECIALTY_CHIP_STYLES[specialty] ?? SPECIALTY_CHIP_FALLBACK;

export const SpecialtyChip: React.FC<SpecialtyChipProps> = ({
  specialty,
  censusDate,
  saveScopeKey,
  decision,
  readOnly = false,
  onAssign,
  scope,
  cie10Code,
}) => {
  const [open, setOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [confirmMemory, setConfirmMemory] = useState(false);
  const [memory, setMemory] = useState<'saving' | 'success' | 'error'>();
  const busy = memory === 'saving';
  const anchorRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const operationGenerationRef = useRef(0);
  const restoreFocusRef = useRef(false);

  const manualSave = usePatientRowSaveState(
    saveScopeKey ||
      JSON.stringify([censusDate, scope?.date, scope?.bedId, scope?.target, scope?.episodeId])
  );
  const scopeKey = scope
    ? `${scope.date}|${scope.bedId}|${scope.target}|${scope.episodeId}|${decision?.decisionId ?? ''}|${cie10Code?.trim().toUpperCase() ?? ''}`
    : '';
  useLayoutEffect(() => {
    operationGenerationRef.current += 1;
    if (popoverRef.current?.contains(document.activeElement)) anchorRef.current?.focus();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- focus must leave the popover before it closes
    setOpen(false);
    setToolsOpen(false);
    setMemory(undefined);
    setConfirmMemory(false);
  }, [scopeKey]);

  const closePopover = useCallback(() => {
    restoreFocusRef.current = Boolean(popoverRef.current?.contains(document.activeElement));
    if (restoreFocusRef.current && !anchorRef.current?.disabled) anchorRef.current?.focus();
    setOpen(false);
  }, []);
  useLayoutEffect(() => {
    if (open || manualSave.isSaving || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    if (document.activeElement === document.body) anchorRef.current?.focus();
  }, [open, manualSave.isSaving]);
  useEffect(() => {
    if (open) popoverRef.current?.focus();
  }, [open]);
  const resolvePosition = useCallback(() => {
    const anchor = anchorRef.current?.getBoundingClientRect();
    if (!anchor) return null;
    const width = popoverRef.current?.offsetWidth ?? 288;
    const height = popoverRef.current?.offsetHeight ?? 0;
    const below = anchor.bottom + 4;
    const top =
      below + height <= window.innerHeight - 8
        ? below
        : Math.max(8, Math.min(anchor.top - height - 4, window.innerHeight - height - 8));
    return { top, left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)) };
  }, []);
  const { position, updatePosition } = usePortalPopoverRuntime({
    isOpen: open,
    anchorRef,
    popoverRef,
    initialPosition: { top: 8, left: 8 },
    resolvePosition,
    onClose: closePopover,
    closeOnScroll: 'anchor-move',
  });
  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open, updatePosition]);

  const toolsDate = scope?.date || censusDate;
  const trimmed = specialty.trim();
  const assigned = trimmed.length > 0;
  const canChoose = Boolean(scope?.episodeId);
  const choiceDisabled = readOnly || busy || manualSave.isSaving || !canChoose;

  const select = async (value: string): Promise<void> => {
    if (choiceDisabled) return;
    if (await manualSave.save(() => onAssign(value))) closePopover();
  };

  const remember = async (): Promise<void> => {
    if (choiceDisabled || !scope || !assigned || !cie10Code || !decision?.decisionId) return;
    const generation = operationGenerationRef.current;
    setMemory('saving');
    try {
      const { publishSpecialtyMemory } =
        await import('@/features/census/services/specialtyJevClient');
      await publishSpecialtyMemory(
        scope,
        trimmed,
        cie10Code.toUpperCase().replace(/\s+/g, ''),
        decision.decisionId
      );
      if (operationGenerationRef.current !== generation) return;
      setConfirmMemory(false);
      setMemory('success');
    } catch {
      if (operationGenerationRef.current === generation) setMemory('error');
    }
  };

  // A brief census commit can make the row read-only while a round or rules draft is open.
  // Keep that window's owner mounted; its disabled prop pauses actions without erasing the draft.
  if (readOnly && !toolsOpen) {
    return <SpecialtyBadge specialty={trimmed} decision={decision} readOnly />;
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        onClick={event => {
          event.stopPropagation();
          setOpen(current => !current);
        }}
        className="inline-flex min-w-6 min-h-6 -my-1 items-center rounded"
        title={assigned ? `Especialidad: ${trimmed}` : 'Asignar especialidad'}
        disabled={readOnly || manualSave.isSaving}
        aria-busy={manualSave.isSaving}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <SpecialtyBadge specialty={trimmed} decision={decision} />
      </button>
      {manualSave.isSaving && (
        <span role="status" className="order-last basis-full text-[10px] text-slate-500">
          Guardando especialidad…
        </span>
      )}
      {/* Keep the retry target still when the selector takes over the error message. */}
      {manualSave.failed && (
        <span
          role="alert"
          aria-hidden={open}
          className={clsx('order-last basis-full text-[10px] text-red-700', open && 'invisible')}
        >
          No se pudo confirmar el cambio. Revisa el dato e inténtalo de nuevo.
        </span>
      )}
      {(open || toolsOpen) &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Asignar especialidad"
            tabIndex={-1}
            className="fixed max-h-[calc(100vh-16px)] w-72 max-w-[calc(100vw-16px)] overflow-y-auto rounded-lg border border-slate-200 bg-white p-2 text-left shadow-md print:hidden"
            style={{
              ...position,
              zIndex: LAYER_Z_INDEX.pagePopover,
              display: open ? undefined : 'none',
            }}
            onClick={event => event.stopPropagation()}
            onMouseDown={event => event.stopPropagation()}
          >
            <div className="mb-2 border-b border-slate-100 px-1 pb-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-800">Especialidad del episodio</p>
                <div className="flex items-center gap-1">
                  {toolsDate && (
                    <SpecialtyTools
                      date={toolsDate}
                      disabled={readOnly}
                      onWindowChange={active => {
                        setToolsOpen(active);
                        if (active) closePopover();
                        else setOpen(!readOnly);
                      }}
                    />
                  )}
                  <button
                    type="button"
                    onClick={closePopover}
                    className="rounded px-1 text-xs text-slate-500 hover:bg-slate-100"
                    aria-label="Cerrar selector de especialidad"
                  >
                    Cerrar
                  </button>
                </div>
              </div>
              <p className="mt-0.5 text-[11px] text-slate-500">
                {decision?.source === 'rule'
                  ? 'Asignada por regla del catálogo'
                  : decision?.source === 'manual_ai'
                    ? 'Sugerencia Jev confirmada por un profesional'
                    : decision?.source === 'manual'
                      ? 'Decisión manual confirmada'
                      : 'Selecciona una especialidad para este paciente.'}
              </p>
              {!canChoose && (
                <p role="status" className="mt-1 text-[11px] text-amber-700">
                  Espera a que se confirme el episodio clínico para asignar una especialidad.
                </p>
              )}
            </div>
            <div className="flex flex-col gap-0.5">
              {SPECIALTY_OPTIONS.map(option => (
                <button
                  key={option}
                  type="button"
                  onClick={() => select(option)}
                  disabled={choiceDisabled}
                  aria-pressed={option === trimmed}
                  className={clsx(
                    'flex min-h-8 items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50',
                    option === trimmed && 'bg-teal-50 font-semibold text-teal-900'
                  )}
                >
                  <span
                    className={clsx('h-2 w-2 shrink-0 rounded-full ring-1', styleFor(option))}
                  />
                  {option}
                </button>
              ))}
              <button
                type="button"
                onClick={() => select('')}
                disabled={choiceDisabled}
                className="min-h-8 rounded-md px-2 py-1 text-left text-xs text-slate-600 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Dejar sin asignar
              </button>
              {open &&
                assigned &&
                trimmed !== 'Otro' &&
                decision?.decisionId &&
                ['manual', 'manual_ai'].includes(decision?.source ?? '') &&
                scope &&
                cie10Code && (
                  <SpecialtyMemoryControls
                    busy={choiceDisabled}
                    confirmMemory={confirmMemory}
                    onConfirmChange={setConfirmMemory}
                    onRemember={() => void remember()}
                  />
                )}
              {manualSave.failed && (
                <p role="alert" className="px-1.5 py-1 text-[11px] text-red-700">
                  No se pudo confirmar el cambio. Revisa el dato e inténtalo de nuevo.
                </p>
              )}
              {memory && !busy && (
                <p
                  role={memory === 'error' ? 'alert' : 'status'}
                  className={clsx(
                    'px-1.5 py-1 text-[11px]',
                    memory === 'success' ? 'text-emerald-700' : 'text-red-700'
                  )}
                >
                  {memory === 'success'
                    ? 'Memoria publicada. Se aplicará sólo si está habilitada y no hay reglas en conflicto.'
                    : 'No se publicó la regla. Revisa el código CIE-10, permisos y versión del catálogo.'}
                </p>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
