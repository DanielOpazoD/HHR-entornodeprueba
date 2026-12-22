import React, { useState } from 'react';
import { LockOpen, Pencil } from 'lucide-react';
import type { PatientMainRowBlockedCellProps } from '@/features/census/components/patient-row/patientRowContracts';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import {
  BED_BLOCK_QUICK_REASONS,
  validateBedManagerReason,
} from '@/features/census/controllers/bedManagerModalController';

export const PatientMainRowBlockedCell: React.FC<PatientMainRowBlockedCellProps> = ({
  bedName,
  blockedReason,
  accessProfile = 'default',
  canEdit = false,
  onUpdateBlockedReason,
  onUnblockBed,
}) => {
  const [isEditing, setIsEditing] = useState(false);
  const [reason, setReason] = useState(blockedReason ?? '');
  const [error, setError] = useState<string | null>(null);

  const specialist = isSpecialistCensusAccessProfile(accessProfile);
  const allowInlineControls =
    canEdit && !specialist && Boolean(onUpdateBlockedReason || onUnblockBed);

  const openEditor = () => {
    setReason(blockedReason ?? '');
    setError(null);
    setIsEditing(true);
  };

  const cancelEditor = () => {
    setIsEditing(false);
    setError(null);
  };

  const saveReason = () => {
    if (!onUpdateBlockedReason) return;
    const validation = validateBedManagerReason(reason);
    if (!validation.ok) {
      setError(validation.error.message);
      return;
    }
    onUpdateBlockedReason(validation.value);
    cancelEditor();
  };

  return (
    <td
      // Debe coincidir con los <td> que renderiza PatientInputCells tras las celdas fijas
      // (acciones/cama; "tipo" oculto): estado (1) + identidad (1) + accesos (1) + diagnóstico (1)
      // + flujo (3|1) + flags (1|0) = 8 en perfil default, 4 en specialist (sin estado).
      colSpan={specialist ? 4 : 8}
      className="p-1 bg-slate-50/50 text-center"
    >
      {isEditing && allowInlineControls && onUpdateBlockedReason ? (
        <div
          className="flex flex-wrap items-center justify-center gap-1.5 py-0.5"
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              cancelEditor();
            }
          }}
        >
          {BED_BLOCK_QUICK_REASONS.map(preset => (
            <button
              key={preset}
              type="button"
              onClick={() => {
                setReason(preset);
                setError(null);
              }}
              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors ${
                reason.trim() === preset
                  ? 'border-amber-500 bg-amber-100 text-amber-900'
                  : 'border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:bg-slate-50'
              }`}
            >
              {preset}
            </button>
          ))}
          <input
            type="text"
            autoFocus
            maxLength={100}
            value={reason}
            aria-label={`Editar motivo de bloqueo${bedName ? ` de cama ${bedName}` : ''}`}
            placeholder="Motivo de bloqueo…"
            onChange={event => {
              setReason(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault();
                saveReason();
              }
            }}
            className="h-6 w-44 rounded-md border border-slate-300 bg-white px-2 text-[11px] text-slate-700 focus:border-teal-600 focus:outline-none focus:ring-1 focus:ring-teal-600"
          />
          <button
            type="button"
            onClick={saveReason}
            className="h-6 rounded-md bg-amber-600 px-2 text-[11px] font-semibold text-white transition-colors hover:bg-amber-700"
          >
            Guardar
          </button>
          <button
            type="button"
            onClick={cancelEditor}
            className="h-6 rounded-md border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition-colors hover:bg-slate-100"
          >
            Cancelar
          </button>
          {error ? <span className="text-[11px] font-medium text-red-600">{error}</span> : null}
        </div>
      ) : (
        <div className="text-slate-400 text-sm flex items-center justify-center gap-2 italic">
          <span>Cama Bloqueada</span>
          {blockedReason && <span className="text-xs opacity-70">({blockedReason})</span>}
          {allowInlineControls ? (
            <span className="not-italic inline-flex items-center gap-1 opacity-0 transition-opacity duration-150 group-hover/patient-row:opacity-100 group-focus-within/patient-row:opacity-100 focus-within:opacity-100">
              {onUpdateBlockedReason ? (
                <button
                  type="button"
                  aria-label={`Editar motivo de bloqueo${bedName ? ` de cama ${bedName}` : ''}`}
                  onClick={openEditor}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
                >
                  <Pencil size={11} aria-hidden="true" />
                  <span>Editar</span>
                </button>
              ) : null}
              {onUnblockBed ? (
                <button
                  type="button"
                  aria-label={`Desbloquear cama${bedName ? ` ${bedName}` : ''}`}
                  onClick={onUnblockBed}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-100 hover:text-amber-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-amber-700"
                >
                  <LockOpen size={11} aria-hidden="true" />
                  <span>Desbloquear</span>
                </button>
              ) : null}
            </span>
          ) : null}
        </div>
      )}
    </td>
  );
};
