import React from 'react';
import { Baby, Clock, Plus } from 'lucide-react';
import clsx from 'clsx';
import { usePatientBedConfigController } from '@/features/census/components/patient-row/usePatientBedConfigController';
import { PatientBedConfigMenuPanel } from '@/features/census/components/patient-row/PatientBedConfigMenuPanel';
import { buildPatientBedConfigSections } from '@/features/census/controllers/patientBedConfigSectionsController';
import type { PatientBedConfigProps } from '@/features/census/components/patient-row/patientRowContracts';
import { IsolationBadge } from '@/features/census/components/patient-row/IsolationBadge';
import { RayenDischargeBadges } from '@/features/census/components/patient-row/RayenDischargeBadges';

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
  onTextChange,
  onUpdateClinicalCrib,
  readOnly = false,
  align = 'top',
}) => {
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
      onTextChange,
      onUpdateClinicalCrib,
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

      {/* Extra beds allow editing location */}
      {sections.extraLocation.shouldRender && (
        <input
          id={`extra-bed-location-${bed.id}`}
          name={`extra-bed-location-${bed.id}`}
          type="text"
          aria-label={`Ubicación de cama ${bed.name}`}
          placeholder="Ubicación"
          className="w-full text-[10px] p-1 mt-1.5 border border-amber-200 rounded text-center bg-amber-50/50 text-amber-900 placeholder:text-amber-400 focus:ring-2 focus:ring-amber-400/20 focus:border-amber-400 focus:outline-none transition-all duration-200"
          value={sections.extraLocation.value}
          onChange={sections.extraLocation.onChange}
          disabled={sections.extraLocation.readOnly}
        />
      )}
    </td>
  );
};
