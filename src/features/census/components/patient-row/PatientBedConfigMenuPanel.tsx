import React from 'react';
import { BedDouble, Plus, Trash2, X } from 'lucide-react';
import { PatientRowMenuPortal } from './PatientRowMenuPortal';
import type { RowMenuAlign } from './patientRowContracts';
import type { MouseEventHandler } from 'react';

interface PatientBedConfigMenuPanelProps {
  anchorRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  align: RowMenuAlign;
  showClinicalCribToggle: boolean;
  showClinicalCribActions: boolean;
  showLegacyCompanionCleanup: boolean;
  showHospitalizeNewborn?: boolean;
  onToggleClinicalCrib: () => void;
  onClearLegacyCompanion: () => void;
  onRemoveClinicalCrib: MouseEventHandler<HTMLButtonElement>;
  onHospitalizeNewborn?: () => void;
}

/** Same look as the row actions menu: one section label and full-width items with line icons. */
const ITEM_CLASS =
  'flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700';

export const PatientBedConfigMenuPanel: React.FC<PatientBedConfigMenuPanelProps> = ({
  anchorRef,
  onClose,
  align,
  showClinicalCribToggle,
  showClinicalCribActions,
  showLegacyCompanionCleanup,
  showHospitalizeNewborn = false,
  onToggleClinicalCrib,
  onClearLegacyCompanion,
  onRemoveClinicalCrib,
  onHospitalizeNewborn,
}) => (
  <PatientRowMenuPortal anchorRef={anchorRef} align={align} onClose={onClose}>
    <div className="w-56 max-w-[calc(100vw-16px)] overflow-hidden rounded-lg border border-slate-200 bg-white p-1 text-left shadow-md">
      <span className="block px-2 py-1 text-[11px] font-medium text-slate-400">Cama</span>

      {showHospitalizeNewborn && onHospitalizeNewborn && (
        <button
          role="menuitem"
          type="button"
          onClick={() => {
            onClose();
            onHospitalizeNewborn();
          }}
          className={`${ITEM_CLASS} text-teal-800 hover:bg-teal-50`}
        >
          <BedDouble size={14} className="shrink-0 text-teal-700" aria-hidden="true" />
          Hospitalizar RN (cama MQ)
        </button>
      )}

      {showLegacyCompanionCleanup && (
        <button
          role="menuitem"
          type="button"
          onClick={onClearLegacyCompanion}
          className={`${ITEM_CLASS} text-amber-800 hover:bg-amber-50`}
        >
          <X size={14} className="shrink-0" aria-hidden="true" />
          Quitar dato RN sano antiguo
        </button>
      )}

      {showClinicalCribToggle && (
        <button
          role="menuitem"
          type="button"
          onClick={onToggleClinicalCrib}
          className={`${ITEM_CLASS} text-slate-700 hover:bg-slate-50`}
        >
          <Plus size={14} className="shrink-0 text-teal-600" aria-hidden="true" />
          Agregar cuna
        </button>
      )}

      {showClinicalCribActions && (
        <button
          role="menuitem"
          type="button"
          onClick={onRemoveClinicalCrib}
          className={`${ITEM_CLASS} text-red-600 hover:bg-red-50`}
        >
          <Trash2 size={14} className="shrink-0 text-red-500" aria-hidden="true" />
          Eliminar cuna
        </button>
      )}
    </div>
  </PatientRowMenuPortal>
);
