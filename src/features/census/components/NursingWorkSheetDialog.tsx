import { useState } from 'react';
import { ClipboardList } from 'lucide-react';
import { BaseModal } from '@/components/shared/BaseModal';
import { NursingSheetPreview } from '@/components/shared/NursingSheetPreview';
import { BEDS } from '@/constants/beds';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import type { DailyRecord, ShiftType } from '@/types/domain/dailyRecord';
import { getCurrentShift } from '@/utils/clinicalDayAdmissionUtils';
import {
  getDetailedShiftRoleAssignments,
  resolveDetailedStaffingState,
} from '@/services/staff/dailyRecordDetailedStaffing';
import {
  buildCensusBedRows,
  buildVisibleBedsFromSignature,
  resolveVisibleExtraBedsSignature,
} from '../controllers/censusTableViewController';
import { buildNursingWorkSheet } from '../controllers/nursingWorkSheetPrint';

const WorkSheet = ({ record }: { record: DailyRecord }) => {
  const [shift, setShift] = useState<ShiftType>(getCurrentShift);
  const [editedNames, setEditedNames] = useState<Partial<Record<ShiftType, string>>>({});
  const roster = getDetailedShiftRoleAssignments(
    resolveDetailedStaffingState(record),
    shift,
    'nurse'
  );
  const nurses =
    editedNames[shift] ??
    roster
      .map(({ name }) => name.trim())
      .filter(Boolean)
      .join(' · ');
  const extras = resolveVisibleExtraBedsSignature({
    allBeds: BEDS,
    activeExtraBeds: record.activeExtraBeds ?? [],
  });
  const rows = buildCensusBedRows({
    visibleBeds: buildVisibleBedsFromSignature(BEDS, extras),
    beds: record.beds,
  });

  return (
    <NursingSheetPreview
      title="Vista previa de la guía de trabajo diario"
      html={buildNursingWorkSheet({ rows, nurses, shift, date: record.date })}
    >
      <label className="text-xs font-semibold text-slate-600">
        Turno
        <select
          className="hhr-field mt-1 pr-8"
          value={shift}
          onChange={event => setShift(event.target.value === 'day' ? 'day' : 'night')}
        >
          <option value="day">Largo</option>
          <option value="night">Noche</option>
        </select>
      </label>
      <label className="min-w-48 flex-1 text-xs font-semibold text-slate-600">
        Enfermería del turno
        <input
          type="text"
          value={nurses}
          className="hhr-field mt-1 font-normal"
          autoComplete="off"
          placeholder="Nombres para imprimir"
          onChange={event => setEditedNames({ ...editedNames, [shift]: event.target.value })}
        />
      </label>
    </NursingSheetPreview>
  );
};

export const NursingWorkSheetDialog = ({ onClose }: { onClose: () => void }) => {
  const record = useDailyRecordRecord();
  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title="Guía de trabajo diario"
      icon={<ClipboardList size={17} aria-hidden="true" />}
      size="5xl"
      bodyClassName="max-h-[85dvh] px-4 py-3"
      dataTestId="nursing-work-sheet"
    >
      {record ? (
        <WorkSheet key={record.date} record={record} />
      ) : (
        <p role="status">Espera a que se cargue el censo del día.</p>
      )}
    </BaseModal>
  );
};
