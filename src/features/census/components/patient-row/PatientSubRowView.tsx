import React, { useState } from 'react';
import { AlertTriangle, BedDouble, Clock, LoaderCircle } from 'lucide-react';
import { PatientInputCells } from './PatientInputCells';
import { HospitalizeNewbornModal } from './HospitalizeNewbornModal';
import type { PatientSubRowViewProps } from '@/features/census/components/patient-row/patientRowContracts';
import { isSpecialistCensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { PatientActionMenu } from '@/features/census/components/patient-row/PatientActionMenu';
import { calculateBedOperationalDays } from '@/features/census/controllers/patientBedConfigCardController';
import { resolveNeonatalHospitalizationAlert } from '@/shared/census/neonatalHospitalizationPolicy';

export const PatientSubRowView: React.FC<PatientSubRowViewProps> = ({
  data,
  parentBedId,
  currentDateString,
  readOnly,
  clinicalEditingDisabled,
  accessProfile = 'default',
  style,
  onOpenDemographics,
  onOpenHistory,
  onRemoveClinicalCrib,
  onChange,
  isPendingClear = false,
}) => {
  const [showHospitalizeModal, setShowHospitalizeModal] = useState(false);
  const showDemographicsButton = !readOnly && !isSpecialistCensusAccessProfile(accessProfile);
  const canHospitalize =
    !readOnly &&
    !clinicalEditingDisabled &&
    !isPendingClear &&
    Boolean(parentBedId) &&
    Boolean(data.patientName?.trim());
  const neonatalAlert = resolveNeonatalHospitalizationAlert(data, new Date(), { isSubRow: true });
  const daysHospitalized = data.patientName?.trim()
    ? calculateBedOperationalDays({
        admissionDate: data.admissionDate,
        currentDate: currentDateString,
      })
    : null;
  const clinicalStatusTone =
    data.status === 'Grave' ? 'grave' : data.status === 'De cuidado' ? 'cuidado' : undefined;

  return (
    <>
      <tr
        className={`${isPendingClear ? 'bg-amber-50/70 opacity-75' : 'bg-white hover:bg-white'} group/crib-row transition-colors border-b border-slate-200 text-[13px] leading-tight`}
        style={style}
        data-testid="patient-row"
        data-crib-bed={parentBedId}
        data-clinical-status={clinicalStatusTone}
        data-clear-pending={isPendingClear || undefined}
        aria-busy={isPendingClear}
      >
        <td className="p-0 text-right border-r border-slate-200 align-middle group/crib-config">
          <div className="flex justify-center items-center h-full gap-1" data-patient-actions>
            {isPendingClear ? (
              <span
                className="inline-flex items-center justify-center text-amber-700"
                role="status"
                title="Confirmando limpieza…"
                aria-label="Confirmando limpieza de la cuna"
              >
                <LoaderCircle size={15} className="animate-spin" aria-hidden="true" />
              </span>
            ) : showDemographicsButton ? (
              <PatientActionMenu
                isBlocked={false}
                readOnly={readOnly}
                clinicalEditingDisabled={clinicalEditingDisabled}
                accessProfile={accessProfile}
                hasPatientIdentity={true}
                showCmaAction={false}
                allowedActions={['clear']}
                onAction={action => {
                  if (action === 'clear') void onRemoveClinicalCrib();
                }}
                onViewDemographics={onOpenDemographics}
                onViewHistory={onOpenHistory}
              />
            ) : null}
          </div>
        </td>
        <td className="p-[2px] border-r border-slate-200 text-center w-16">
          <div className="flex flex-col items-center gap-0.5">
            <span
              className="inline-flex whitespace-nowrap rounded border border-slate-200 bg-slate-50 px-1 py-0.5 text-[10px] font-medium tabular-nums text-slate-600"
              title="Cuna vinculada a la cama"
            >
              {parentBedId ? `C-${parentBedId}` : 'Cuna'}
            </span>
            {daysHospitalized !== null && (
              <span
                className="inline-flex items-center gap-0.5 text-[10px] font-medium tabular-nums text-slate-600"
                title={`${daysHospitalized} días hospitalizado`}
              >
                <Clock size={10} aria-hidden="true" className="text-slate-500" />
                {daysHospitalized}d
              </span>
            )}
            {neonatalAlert ? (
              canHospitalize ? (
                <button
                  type="button"
                  onClick={() => setShowHospitalizeModal(true)}
                  data-testid="rn-hospitalization-alert"
                  title={`${neonatalAlert.title} (clic para hospitalizar en cama MQ)`}
                  className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-900 transition-colors hover:bg-amber-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
                >
                  <AlertTriangle size={10} aria-hidden="true" className="shrink-0" />
                  <span>{neonatalAlert.shortLabel}</span>
                </button>
              ) : (
                <span
                  data-testid="rn-hospitalization-alert"
                  title={neonatalAlert.title}
                  className="mt-0.5 inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1 py-0.5 text-[10px] font-semibold leading-none text-amber-900"
                >
                  <AlertTriangle size={10} aria-hidden="true" className="shrink-0" />
                  <span>{neonatalAlert.shortLabel}</span>
                </span>
              )
            ) : canHospitalize ? (
              <button
                type="button"
                onClick={() => setShowHospitalizeModal(true)}
                data-testid="rn-hospitalize-trigger"
                title="Hospitalizar RN en cama médico-quirúrgica"
                className="mt-0.5 inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[9.5px] font-medium leading-none text-slate-500 opacity-0 transition-opacity hover:bg-teal-50 hover:text-teal-800 focus:opacity-100 group-hover/crib-row:opacity-100 focus-visible:opacity-100"
              >
                <BedDouble size={9} aria-hidden="true" className="shrink-0" />
                <span>Cama MQ</span>
              </button>
            ) : null}
          </div>
        </td>
        <PatientInputCells
          data={data}
          parentBedId={parentBedId}
          currentDateString={currentDateString}
          isSubRow={true}
          onChange={onChange}
          onDemo={onOpenDemographics}
          readOnly={readOnly}
          clinicalEditingDisabled={clinicalEditingDisabled}
          accessProfile={accessProfile}
          clinicalAccess={
            isPendingClear
              ? undefined
              : { patient: data, censusDate: currentDateString, isSubRow: true }
          }
        />
      </tr>
      {showHospitalizeModal && parentBedId && (
        <HospitalizeNewbornModal
          isOpen={showHospitalizeModal}
          onClose={() => setShowHospitalizeModal(false)}
          patient={data}
          sourceBedId={parentBedId}
          isNestedCrib={true}
          censusDate={currentDateString}
        />
      )}
    </>
  );
};
