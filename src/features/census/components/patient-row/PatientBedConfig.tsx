import React, { useState, type MouseEventHandler } from 'react';
import { AlertTriangle, Baby, BedDouble, Check, Clock, Plus, Trash2, X } from 'lucide-react';
import clsx from 'clsx';
import { usePatientBedConfigController } from '@/features/census/components/patient-row/usePatientBedConfigController';
import { PatientRowMenuPortal } from '@/features/census/components/patient-row/PatientRowMenuPortal';
import { buildPatientBedConfigSections } from '@/features/census/controllers/patientBedConfigCardController';
import type {
  PatientBedConfigProps,
  RowMenuAlign,
} from '@/features/census/components/patient-row/patientRowContracts';
import { IsolationBadge } from '@/features/census/components/patient-row/IsolationBadge';
import { RayenDischargeBadges } from '@/features/census/components/patient-row/RayenDischargeBadges';
import { isCmaConvertedBedReminderActive } from '@/shared/census/cmaBedReminderPolicy';
import {
  isMaternalAwaitingJointDischargeActive,
  isNeonatalHospitalizationReminderActive,
  resolveNeonatalHospitalizationAlert,
} from '@/shared/census/neonatalHospitalizationPolicy';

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
const MENU_ITEM_CLASS =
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
          className={`${MENU_ITEM_CLASS} text-teal-800 hover:bg-teal-50`}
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
          className={`${MENU_ITEM_CLASS} text-amber-800 hover:bg-amber-50`}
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
          className={`${MENU_ITEM_CLASS} text-slate-700 hover:bg-slate-50`}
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
          className={`${MENU_ITEM_CLASS} text-red-600 hover:bg-red-50`}
        >
          <Trash2 size={14} className="shrink-0 text-red-500" aria-hidden="true" />
          Eliminar cuna
        </button>
      )}
    </div>
  </PatientRowMenuPortal>
);

export const PatientBedConfig: React.FC<PatientBedConfigProps> = ({
  bed,
  data,
  currentDateString,
  isBlocked,
  hasCompanion,
  hasClinicalCrib,
  isCunaMode,
  onToggleCompanion,
  onToggleClinicalCrib,
  onUpdateClinicalCrib,
  onDismissCmaBedReminder,
  onDismissNeonatalBedReminder,
  onHospitalizeNewborn,
  readOnly = false,
  align = 'top',
}) => {
  const showCmaBedChangeAlarm = isCmaConvertedBedReminderActive(bed.id, data);
  const showNeonatalBedChangeAlarm = isNeonatalHospitalizationReminderActive(bed.id, data);
  const showAwaitingJointDischargeBadge = isMaternalAwaitingJointDischargeActive(data);
  const neonatalAlert =
    isCunaMode && !isBlocked
      ? resolveNeonatalHospitalizationAlert(data, new Date(), { censusDate: currentDateString })
      : null;
  const [confirmingCmaDismiss, setConfirmingCmaDismiss] = useState(false);
  const [confirmingRnDismiss, setConfirmingRnDismiss] = useState(false);
  const {
    isMenuOpen,
    menuRef,
    toggleMenu,
    closeMenu,
    viewState,
    handleToggleCompanion,
    handleToggleClinicalCrib,
    handleRemoveClinicalCrib,
  } = usePatientBedConfigController({
    admissionDate: data.admissionDate,
    currentDateString,
    patientName: data.patientName,
    isBlocked,
    hasCompanion,
    hasClinicalCrib,
    isCunaMode,
    readOnly,
    onToggleCompanion,
    onToggleClinicalCrib,
    onUpdateClinicalCrib,
  });
  const sections = buildPatientBedConfigSections({
    props: {
      bed,
      data,
      currentDateString,
      isBlocked,
      hasCompanion,
      hasClinicalCrib,
      isCunaMode,
      onToggleCompanion,
      onToggleClinicalCrib,
      onUpdateClinicalCrib,
      onHospitalizeNewborn,
      readOnly,
      align,
    },
    viewState,
    handlers: {
      handleToggleCompanion,
      handleToggleClinicalCrib,
      handleRemoveClinicalCrib,
    },
  });

  return (
    <td className="p-[2px] border-r border-slate-200 text-center w-24 relative">
      <div className={clsx('flex flex-col items-center gap-0.5', viewState.showMenu && 'pr-1.5')}>
        <div
          className={clsx(
            'font-display font-bold text-slate-800 flex items-center justify-center gap-1 leading-none tracking-tight whitespace-nowrap',
            sections.display.bedName.length > 4
              ? 'text-xs'
              : sections.display.bedName.length > 2
                ? 'text-[15px]'
                : 'text-lg'
          )}
        >
          <span>{sections.display.bedName}</span>
          {sections.display.showCunaIcon && <Baby size={14} className="shrink-0 text-pink-500" />}
        </div>

        {sections.display.showDaysCounter && (
          <span
            className="inline-flex items-center gap-0.5 text-[10px] font-medium tabular-nums text-slate-600"
            title={`${sections.display.daysHospitalized} días hospitalizado`}
          >
            <Clock size={10} aria-hidden="true" className="text-slate-500" />
            {sections.display.daysHospitalized}d
          </span>
        )}

        {data.isIsolated && (
          <IsolationBadge
            isolationType={data.isolationType}
            microorganism={data.isolationMicroorganism}
          />
        )}

        <RayenDischargeBadges
          verification={data.dischargeVerification}
          patientName={data.patientName}
          patientRun={data.rut}
          patientDocumentType={data.documentType}
          clinicalEpisodeId={data.clinicalEpisodeId || data.dischargeVerification?.encounterId}
          admissionDate={data.admissionDate}
          censusDate={currentDateString}
        />

        {showAwaitingJointDischargeBadge && (
          <span
            data-testid="maternal-awaiting-joint-discharge-badge"
            title="Alta administrativa materna registrada en Gestión de Camas · madre y RN esperan alta conjunta"
            className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-900"
          >
            <AlertTriangle size={10} aria-hidden="true" className="shrink-0" />
            <span>Alta conjunta</span>
          </span>
        )}

        {showCmaBedChangeAlarm &&
          (!readOnly && onDismissCmaBedReminder ? (
            confirmingCmaDismiss ? (
              <span
                data-testid="cma-bed-change-confirm"
                className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-medium leading-none text-amber-900"
              >
                <span>¿Avisado?</span>
                <button
                  type="button"
                  aria-label="Confirmar aviso de cambio CMA en Gestión de Camas"
                  onClick={() => {
                    setConfirmingCmaDismiss(false);
                    void onDismissCmaBedReminder();
                  }}
                  className="inline-flex size-4 items-center justify-center rounded bg-amber-600 text-white hover:bg-amber-700"
                >
                  <Check size={10} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Mantener recordatorio de cambio CMA"
                  onClick={() => setConfirmingCmaDismiss(false)}
                  className="inline-flex size-4 items-center justify-center rounded text-amber-800 hover:bg-amber-200/70"
                >
                  <X size={10} aria-hidden="true" />
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingCmaDismiss(true)}
                data-testid="cma-bed-change-alarm"
                title="Paciente CMA que pernocta: avisar cambio de tipo de cama en Gestión de Camas (clic para marcar como avisado)"
                aria-label="Avisar cambio de cama CMA en Gestión de Camas"
                className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-800 transition-colors hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
              >
                <AlertTriangle size={10} aria-hidden="true" className="shrink-0" />
                <span>Cambiar CMA</span>
              </button>
            )
          ) : (
            <span
              data-testid="cma-bed-change-alarm"
              title="Paciente CMA que pernocta: avisar cambio de tipo de cama en Gestión de Camas"
              className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-800"
            >
              <AlertTriangle size={10} aria-hidden="true" className="shrink-0" />
              <span>Cambiar CMA</span>
            </span>
          ))}

        {showNeonatalBedChangeAlarm &&
          (!readOnly && onDismissNeonatalBedReminder ? (
            confirmingRnDismiss ? (
              <span
                data-testid="rn-bed-change-confirm"
                className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-medium leading-none text-amber-900"
              >
                <span>¿Avisado?</span>
                <button
                  type="button"
                  aria-label="Confirmar aviso de cambio de cama RN en Gestión de Camas"
                  onClick={() => {
                    setConfirmingRnDismiss(false);
                    void onDismissNeonatalBedReminder();
                  }}
                  className="inline-flex size-4 items-center justify-center rounded bg-amber-600 text-white hover:bg-amber-700"
                >
                  <Check size={10} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  aria-label="Mantener recordatorio de cambio de cama RN"
                  onClick={() => setConfirmingRnDismiss(false)}
                  className="inline-flex size-4 items-center justify-center rounded text-amber-800 hover:bg-amber-200/70"
                >
                  <X size={10} aria-hidden="true" />
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmingRnDismiss(true)}
                data-testid="rn-bed-change-alarm"
                title="RN hospitalizado en cama médico-quirúrgica: avisar cambio de tipo de cama/servicio en Gestión de Camas (clic para marcar como avisado)"
                aria-label="Avisar cambio de cama RN en Gestión de Camas"
                className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-800 transition-colors hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
              >
                <AlertTriangle size={10} aria-hidden="true" className="shrink-0" />
                <span>Cambiar cama RN</span>
              </button>
            )
          ) : (
            <span
              data-testid="rn-bed-change-alarm"
              title="RN hospitalizado en cama médico-quirúrgica: avisar cambio de tipo de cama/servicio en Gestión de Camas"
              className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-800"
            >
              <AlertTriangle size={10} aria-hidden="true" className="shrink-0" />
              <span>Cambiar cama RN</span>
            </span>
          ))}

        {neonatalAlert && (
          <button
            type="button"
            disabled={readOnly || !onHospitalizeNewborn}
            onClick={() => !readOnly && onHospitalizeNewborn?.()}
            data-testid="rn-hospitalization-alert"
            title={
              !readOnly && onHospitalizeNewborn
                ? `${neonatalAlert.title} (clic para hospitalizar en cama MQ)`
                : neonatalAlert.title
            }
            className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-900 transition-colors enabled:hover:bg-amber-100 disabled:cursor-default focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
          >
            <AlertTriangle size={10} aria-hidden="true" className="shrink-0" />
            <span>{neonatalAlert.shortLabel}</span>
          </button>
        )}

        {/* Static Indicators (Persistent information) */}
        {sections.display.showIndicators && (
          <div className="flex gap-1 mt-1">
            {sections.display.indicators.map(indicator => (
              <span key={indicator.key} className={indicator.className} title={indicator.title}>
                {indicator.label}
              </span>
            ))}
          </div>
        )}
      </div>

      {viewState.showMenu && (
        <div className="absolute right-0 top-0" ref={menuRef}>
          <button
            type="button"
            onClick={toggleMenu}
            className={clsx(
              'flex min-h-6 min-w-6 items-start justify-end rounded-md pr-0.5 pt-0.5 hover:text-teal-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-teal-700',
              isMenuOpen ? 'text-teal-800' : 'text-slate-500'
            )}
            title="Configuración de cama"
            aria-label="Configuración de cama"
            aria-expanded={isMenuOpen}
            aria-haspopup="menu"
          >
            <Plus
              size={12}
              strokeWidth={2}
              aria-hidden="true"
              className="rounded-sm bg-white/80 ring-1 ring-slate-200 hover:ring-teal-300"
            />
          </button>
          {isMenuOpen && (
            <PatientBedConfigMenuPanel {...sections.menu} anchorRef={menuRef} onClose={closeMenu} />
          )}
        </div>
      )}
    </td>
  );
};
