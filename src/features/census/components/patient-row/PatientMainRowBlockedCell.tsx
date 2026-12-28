import React, { useState } from 'react';
import { Lock, LockOpen, Pencil } from 'lucide-react';
import type { PatientMainRowBlockedCellProps } from '@/features/census/components/patient-row/patientRowContracts';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { BedBlockReasonEditor } from '@/features/census/components/BedBlockReasonEditor';

export const PatientMainRowBlockedCell: React.FC<PatientMainRowBlockedCellProps> = ({
  bedName,
  blockedReason,
  accessProfile = 'default',
  canEdit = false,
  onUpdateBlockedReason,
  onUnblockBed,
}) => {
  const [isEditing, setIsEditing] = useState(false);

  const specialist = isSpecialistCensusAccessProfile(accessProfile);
  const allowInlineControls =
    canEdit && !specialist && Boolean(onUpdateBlockedReason || onUnblockBed);
  const reasonLabel = `Editar motivo de bloqueo${bedName ? ` de cama ${bedName}` : ''}`;
  const reason = blockedReason?.trim();

  return (
    <td
      // Debe coincidir con los <td> que renderiza PatientInputCells tras las celdas fijas
      // (acciones/cama; "tipo" oculto): estado (1) + identidad (1) + accesos (1) + diagnóstico (1)
      // + flujo (3|1) + flags (1|0) = 8 en perfil default, 4 en specialist (sin estado).
      colSpan={specialist ? 4 : 8}
      className="census-blocked-cell group p-1 text-center"
    >
      {isEditing && allowInlineControls && onUpdateBlockedReason ? (
        <BedBlockReasonEditor
          initialReason={blockedReason ?? ''}
          inputLabel={reasonLabel}
          submitLabel="Guardar"
          onSubmit={value => {
            onUpdateBlockedReason(value);
            setIsEditing(false);
          }}
          onCancel={() => setIsEditing(false)}
          className="justify-center py-0.5"
        />
      ) : (
        <div className="flex items-center justify-center gap-1.5 text-xs font-medium text-slate-500">
          <Lock size={11} className="shrink-0 text-slate-400" aria-hidden="true" />
          <span>{reason ? `Bloqueada · ${reason}` : 'Bloqueada'}</span>
          {allowInlineControls ? (
            <span className="hhr-reveal inline-flex items-center gap-1">
              {onUpdateBlockedReason ? (
                <button
                  type="button"
                  aria-label={reasonLabel}
                  onClick={() => setIsEditing(true)}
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
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-100 hover:text-amber-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700"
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
