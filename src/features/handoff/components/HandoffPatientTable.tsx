import type { PatientData } from '@/types/domain/patient';

import React, { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { BedDefinition } from '@/types/domain/beds';
import type { HandoffDailyRecordContract } from '@/domain/handoff/recordContracts';

import type { ClinicalEvent } from '@/types/domain/patient';
import { buildClinicalEpisodeKey } from '@/domain/clinical-episode/clinicalEpisode';
import { buildLegacyClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { useActiveFeature } from '@/hooks/useActiveFeature';
import { WoundCarePhotoCountProvider } from '@/features/wound-care/public';
import { HandoffRow } from './HandoffRow';
import { Maximize2, Minimize2 } from 'lucide-react';
import type { HandoffClinicalEventActions } from './handoffRowContracts';

/** Rows remount when the patient or episode changes, never only by bed. */
const handoffPatientKey = (patient: PatientData): string =>
  JSON.stringify([
    patient.documentType ?? 'RUT',
    patient.rut?.trim() ?? '',
    patient.patientName?.trim() ?? '',
    patient.clinicalEpisodeId?.trim() || buildLegacyClinicalEpisodeId(patient) || '',
  ]);

const EMPTY_HANDOFF_PATIENT: PatientData = Object.freeze(createEmptyPatient(''));
const EMPTY_EPISODE_KEYS: readonly string[] = Object.freeze([]);

interface HandoffPatientTableProps {
  visibleBeds: BedDefinition[];
  record: HandoffDailyRecordContract;
  noteField: 'handoffNoteDayShift' | 'handoffNoteNightShift';
  onNoteChange: (bedId: string, value: string, isNested: boolean) => void;
  tableHeaderClass: string;
  readOnly: boolean;
  shouldShowPatient: (bedId: string) => boolean;
  clinicalEventActions?: HandoffClinicalEventActions;
}

type HandoffNoteField = 'handoffNoteDayShift' | 'handoffNoteNightShift';

interface HandoffTableBedRowProps {
  bedId: string;
  bedName: string;
  bedType: string;
  patient: PatientData;
  reportDate: string;
  isNested: boolean;
  noteField: HandoffNoteField;
  readOnly: boolean;
  forcedExpand?: boolean;
  hasEventAdd: boolean;
  hasEventUpdate: boolean;
  hasEventDelete: boolean;
  onBedNoteChange: (
    bedId: string,
    isNested: boolean,
    patient: PatientData,
    capturedScopeKey: string,
    value: string
  ) => void;
  onEventAdd: (bedId: string, event: Omit<ClinicalEvent, 'id' | 'createdAt'>) => void;
  onEventUpdate: (bedId: string, eventId: string, data: Partial<ClinicalEvent>) => void;
  onEventDelete: (bedId: string, eventId: string) => void;
}

const HandoffTableBedRow = React.memo(function HandoffTableBedRow({
  bedId,
  bedName,
  bedType,
  patient,
  reportDate,
  isNested,
  noteField,
  readOnly,
  forcedExpand,
  hasEventAdd,
  hasEventUpdate,
  hasEventDelete,
  onBedNoteChange,
  onEventAdd,
  onEventUpdate,
  onEventDelete,
}: HandoffTableBedRowProps) {
  const handleNoteChange = useCallback(
    (value: string) =>
      onBedNoteChange(bedId, isNested, patient, `${reportDate}::${noteField}`, value),
    [bedId, isNested, noteField, onBedNoteChange, patient, reportDate]
  );

  const rowClinicalEventActions = useMemo(
    () => ({
      onAdd: hasEventAdd
        ? (event: Omit<ClinicalEvent, 'id' | 'createdAt'>) => onEventAdd(bedId, event)
        : undefined,
      onUpdate: hasEventUpdate
        ? (eventId: string, data: Partial<ClinicalEvent>) => onEventUpdate(bedId, eventId, data)
        : undefined,
      onDelete: hasEventDelete ? (eventId: string) => onEventDelete(bedId, eventId) : undefined,
    }),
    [bedId, hasEventAdd, hasEventDelete, hasEventUpdate, onEventAdd, onEventDelete, onEventUpdate]
  );

  return (
    <HandoffRow
      bedName={bedName}
      bedType={bedType}
      patient={patient}
      reportDate={reportDate}
      isSubRow={isNested}
      noteField={noteField}
      onNoteChange={handleNoteChange}
      readOnly={readOnly}
      forcedExpand={forcedExpand}
      clinicalEventActions={rowClinicalEventActions}
    />
  );
});

export const HandoffPatientTable: React.FC<HandoffPatientTableProps> = ({
  visibleBeds,
  record,
  noteField,
  onNoteChange,
  tableHeaderClass,
  readOnly,
  shouldShowPatient,
  clinicalEventActions,
}) => {
  const [allEventsExpanded, setAllEventsExpanded] = useState(false);

  const currentRecord = useRef(record);
  // Keep one note-change handler per date+shift scope so a pending debounced edit started
  // before a shift or date switch (e.g. set-shift without blur) still saves to its original scope.
  const onNoteChangeByScopeRef = useRef<Record<string, HandoffPatientTableProps['onNoteChange']>>(
    {}
  );
  const clinicalEventActionsRef = useRef(clinicalEventActions);
  useLayoutEffect(() => {
    currentRecord.current = record;
    onNoteChangeByScopeRef.current[`${record.date}::${noteField}`] = onNoteChange;
    clinicalEventActionsRef.current = clinicalEventActions;
  }, [record, noteField, onNoteChange, clinicalEventActions]);

  const handleBedNoteChange = useCallback(
    (
      bedId: string,
      isNested: boolean,
      patient: PatientData,
      capturedScopeKey: string,
      value: string
    ) => {
      const [capturedDate] = capturedScopeKey.split('::');
      if (capturedDate && currentRecord.current.date !== capturedDate) {
        return;
      }
      const bed = currentRecord.current.beds[bedId];
      const current = isNested ? bed?.clinicalCrib : bed;
      if (current && handoffPatientKey(current) === handoffPatientKey(patient)) {
        onNoteChangeByScopeRef.current[capturedScopeKey]?.(bedId, value, isNested);
      }
    },
    []
  );

  const handleEventAdd = useCallback(
    (bedId: string, event: Omit<ClinicalEvent, 'id' | 'createdAt'>) => {
      clinicalEventActionsRef.current?.onAdd?.(bedId, event);
    },
    []
  );

  const handleEventUpdate = useCallback(
    (bedId: string, eventId: string, data: Partial<ClinicalEvent>) => {
      clinicalEventActionsRef.current?.onUpdate?.(bedId, eventId, data);
    },
    []
  );

  const handleEventDelete = useCallback((bedId: string, eventId: string) => {
    clinicalEventActionsRef.current?.onDelete?.(bedId, eventId);
  }, []);

  const hasEventAdd = Boolean(clinicalEventActions?.onAdd);
  const hasEventUpdate = Boolean(clinicalEventActions?.onUpdate);
  const hasEventDelete = Boolean(clinicalEventActions?.onDelete);

  const { rowPlans, visibleEpisodeKeys, hasAnyPatients } = useMemo(() => {
    const visibleEpisodeKeys: string[] = [];
    const rowPlans = visibleBeds.map(bed => {
      const patient = record.beds[bed.id];
      const basePatient =
        patient && (patient.isBlocked || !patient.patientName || shouldShowPatient(bed.id))
          ? patient
          : EMPTY_HANDOFF_PATIENT;
      const { rut, admissionDate, admissionTime } = basePatient;
      if (rut?.trim() && admissionDate?.trim())
        visibleEpisodeKeys.push(buildClinicalEpisodeKey(rut, admissionDate, admissionTime));
      return { bed, basePatient };
    });
    const hasAnyPatients = rowPlans.some(
      ({ basePatient }) => basePatient.isBlocked || basePatient.patientName
    );
    return { rowPlans, visibleEpisodeKeys, hasAnyPatients };
  }, [visibleBeds, record.beds, shouldShowPatient]);

  const renderRow = (
    bed: BedDefinition,
    patient: PatientData,
    options: { isNested: boolean; forcedExpand?: boolean }
  ) => (
    <HandoffTableBedRow
      key={`${record.date}:${noteField}:${bed.id}-${options.isNested ? 'crib' : 'main'}:${handoffPatientKey(patient)}`}
      bedId={bed.id}
      bedName={bed.name}
      bedType={options.isNested ? 'Cuna' : bed.type}
      patient={patient}
      reportDate={record.date}
      isNested={options.isNested}
      noteField={noteField}
      readOnly={readOnly}
      forcedExpand={options.forcedExpand}
      hasEventAdd={hasEventAdd}
      hasEventUpdate={hasEventUpdate}
      hasEventDelete={hasEventDelete}
      onBedNoteChange={handleBedNoteChange}
      onEventAdd={handleEventAdd}
      onEventUpdate={handleEventUpdate}
      onEventDelete={handleEventDelete}
    />
  );

  const woundCareEnabled = useActiveFeature('woundCare');

  return (
    <WoundCarePhotoCountProvider
      episodeKeys={woundCareEnabled ? visibleEpisodeKeys : EMPTY_EPISODE_KEYS}
    >
      <div className="handoff-patient-table bg-white rounded-lg border border-slate-200 shadow-[var(--hhr-surface-shadow)] overflow-hidden print:shadow-none print:border-none print:rounded-none print:overflow-visible">
        <p id="nursing-handoff-scroll-hint" className="handoff-scroll-hint">
          Desliza para ver diagnóstico, dispositivos y observaciones →
        </p>
        <div
          className="handoff-patients overflow-x-auto"
          role="region"
          aria-label="Pacientes de entrega de enfermería"
          aria-describedby="nursing-handoff-scroll-hint"
          tabIndex={0}
        >
          <table className="w-full table-fixed text-left border-collapse print:[&_th]:p-1 print:[&_td]:p-1 print:[&_th]:text-[10px] print:[&_td]:text-[10px]">
            <thead>
              <tr className={tableHeaderClass}>
                <th
                  scope="col"
                  className="w-[68px] text-center print:w-[35px] print:text-[10px] print:p-1"
                >
                  Cama
                </th>
                <th
                  scope="col"
                  className="w-[max(212px,21cqi)] print:w-[20%] print:text-[10px] print:p-1"
                  title="Nombre, edad y RUT"
                >
                  Paciente
                </th>
                <th
                  scope="col"
                  className="w-[max(221px,22cqi)] print:w-[26%] print:text-[10px] print:p-1"
                >
                  <div className="relative flex items-center justify-center">
                    <span>Diagnóstico</span>
                    {clinicalEventActions && (
                      <button
                        type="button"
                        aria-expanded={allEventsExpanded}
                        onClick={() => setAllEventsExpanded(!allEventsExpanded)}
                        className="absolute right-0 p-1 hover:bg-black/5 rounded transition-colors print:hidden flex items-center justify-center"
                        title={
                          allEventsExpanded
                            ? 'Colapsar todos los eventos'
                            : 'Expandir todos los eventos'
                        }
                      >
                        {allEventsExpanded ? (
                          <Minimize2 size={12} className="opacity-70" />
                        ) : (
                          <Maximize2 size={12} className="opacity-70" />
                        )}
                      </button>
                    )}
                  </div>
                </th>
                <th
                  scope="col"
                  className="w-[max(92px,9cqi)] text-center print:w-[50px] print:text-[10px] print:p-1"
                  title="Dispositivos médicos invasivos"
                >
                  DMI
                </th>
                <th scope="col" className="print:w-[35%] print:min-w-0 print:text-[10px] print:p-1">
                  Observaciones
                </th>
              </tr>
            </thead>
            <tbody>
              {rowPlans.map(({ bed, basePatient }) => (
                <React.Fragment key={bed.id}>
                  {renderRow(bed, basePatient, {
                    isNested: false,
                    forcedExpand: allEventsExpanded,
                  })}
                  {basePatient.clinicalCrib?.patientName
                    ? renderRow(bed, basePatient.clinicalCrib, {
                        isNested: true,
                        forcedExpand: allEventsExpanded,
                      })
                    : null}
                </React.Fragment>
              ))}

              {!hasAnyPatients && (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-slate-400 italic text-sm">
                    No hay pacientes registrados en este turno.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </WoundCarePhotoCountProvider>
  );
};
