/**
 * Everything the nursing handoff screen reads and does, in one hook.
 *
 * The staff lists (`deliversList`, `receivesList`, `tensList`) come straight from the census
 * staffing of the day, so a staff change in the census shows here at once. Do not add
 * handoff-only staff lists.
 */
import { useCallback, useEffect, useMemo } from 'react';

import { useLatestRef } from '@/hooks/useLatestRef';
import { BEDS } from '@/constants/beds';
import { useAuditContext } from '@/context/AuditContext';
import { useDailyRecordRecord } from '@/context/DailyRecordContext';
import {
  useDailyRecordRecordReader,
  useDailyRecordBedActions,
  useDailyRecordPersistenceActions,
} from '@/context/useDailyRecordScopedActions';
import type { ApplyDailyRecordPatch } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { isValidSharedChecklistValue } from '@/domain/handoff/sharedChecklist';
import {
  buildChecklistPatch,
  buildHandoffReceivesPatch,
  buildNovedadesPatch,
} from '@/features/handoff/domain/management';
import { useStaffContext } from '@/context/StaffContext';
import { useNotification } from '@/context/UIContext';
import type { UseUIStateReturn } from '@/hooks/useAppState';
import { getAttributedAuthors } from '@/features/handoff/services/attributionService';
import { resolveHandoffShiftStaff } from '@/services/staff/dailyRecordStaffing';
import { resolveHandoffDocumentTitleLabel } from '@/shared/handoff/handoffPresentation';
import type { BedDefinition } from '@/types/domain/beds';
import { DEFAULT_SHIFT_SCHEDULE, getShiftSchedule } from '@/utils/clinicalDayUtils';
import {
  buildNursingNoteChange,
  resolveHandoffAuditDescriptor,
  resolveHandoffTableHeaderClass,
  resolveHandoffTitle,
  resolveNursingNoteField,
} from '@/features/handoff/controllers/handoffViewController';
import { getVisibleHandoffBeds, shouldShowHandoffPatient } from '@/domain/handoff/handoffReport';
import type { HandoffClinicalEventActions } from '../components/handoffRowContracts';

/**
 * A handoff field has nobody to answer to. patchRecord already told the user and kept the edit
 * in its queue, so a refusal ends here, as it does for the shift staff selects.
 */
const settleHandoffWrite = (write: Promise<void>): Promise<boolean> =>
  Promise.resolve(write).then(
    () => true,
    () => false
  );

export const useHandoffManagement = (
  readHandoffDay: () => DailyRecord | null,
  patchRecord: ApplyDailyRecordPatch
) => {
  const { error: notifyError } = useNotification();
  const { logHandoffNovedadesModified, userId } = useAuditContext();

  const updateHandoffChecklist = useCallback(
    (shift: 'day' | 'night' | 'shared', field: string, value: boolean | string) => {
      if (!readHandoffDay()) return;
      if (shift === 'shared' && !isValidSharedChecklistValue(field, value)) {
        notifyError(
          'Error al guardar',
          'Revise la fecha del carro de paro y use un código de 8 dígitos.'
        );
        return;
      }
      void settleHandoffWrite(patchRecord(buildChecklistPatch(shift, field, value)));
    },
    [notifyError, patchRecord, readHandoffDay]
  );

  const updateHandoffNovedades = useCallback(
    (shift: 'day' | 'night', value: string) => {
      const currentRecord = readHandoffDay();
      if (!currentRecord) return;
      void settleHandoffWrite(patchRecord(buildNovedadesPatch(shift, value))).then(saved => {
        if (!saved) return;
        const previous =
          shift === 'day'
            ? currentRecord.handoffNovedadesDayShift
            : currentRecord.handoffNovedadesNightShift;
        logHandoffNovedadesModified(
          shift,
          value,
          previous || '',
          currentRecord.date,
          getAttributedAuthors(userId, currentRecord, shift) ?? ''
        );
      });
    },
    [logHandoffNovedadesModified, patchRecord, readHandoffDay, userId]
  );

  const updateHandoffReceives = useCallback(
    (shift: 'day' | 'night', staffList: string[]) => {
      if (!readHandoffDay()) return;
      void settleHandoffWrite(patchRecord(buildHandoffReceivesPatch(shift, staffList)));
    },
    [patchRecord, readHandoffDay]
  );

  return useMemo(
    () => ({ updateHandoffChecklist, updateHandoffNovedades, updateHandoffReceives }),
    [updateHandoffChecklist, updateHandoffNovedades, updateHandoffReceives]
  );
};

const EMPTY_BEDS: BedDefinition[] = [];
const EMPTY_STRING_ARRAY: string[] = [];

interface UseHandoffViewScreenModelParams {
  readOnly?: boolean;
  ui: UseUIStateReturn;
}

export const useHandoffViewScreenModel = ({
  readOnly = false,
  ui,
}: UseHandoffViewScreenModelParams) => {
  const { selectedShift, setSelectedShift } = ui;
  const record = useDailyRecordRecord();
  const recordDate = record?.date;
  const readRecord = useDailyRecordRecordReader();
  const readHandoffDay = useCallback(() => {
    const current = readRecord?.();
    return current && current.date === recordDate ? current : null;
  }, [readRecord, recordDate]);
  const { updatePatientMultiple, updateClinicalCribMultiple } = useDailyRecordBedActions();
  const { patchRecord } = useDailyRecordPersistenceActions();
  const { updateHandoffChecklist, updateHandoffNovedades, updateHandoffReceives } =
    useHandoffManagement(readHandoffDay, patchRecord);
  const { nursesList } = useStaffContext();
  const { success } = useNotification();
  const { logViewEvent, logDebouncedEvent, userId } = useAuditContext();
  const logViewEventRef = useLatestRef(logViewEvent);

  const hasRecord = Boolean(record);
  const recordBeds = record?.beds;
  const activeExtraBeds = record?.activeExtraBeds;
  const rawTensList = selectedShift === 'day' ? record?.tensDayShift : record?.tensNightShift;

  // ========== READ ==========
  const schedule = useMemo(
    () => (recordDate ? getShiftSchedule(recordDate) : DEFAULT_SHIFT_SCHEDULE),
    [recordDate]
  );
  const visibleBeds = useMemo(
    () =>
      hasRecord
        ? getVisibleHandoffBeds({ activeExtraBeds: activeExtraBeds ?? EMPTY_STRING_ARRAY }, BEDS)
        : EMPTY_BEDS,
    [hasRecord, activeExtraBeds]
  );
  const shouldShowPatient = useCallback(
    (bedId: string): boolean =>
      recordDate && recordBeds
        ? shouldShowHandoffPatient({ date: recordDate, beds: recordBeds }, bedId, selectedShift)
        : false,
    [recordDate, recordBeds, selectedShift]
  );
  const { nurses, nurseName, nursesDayShift, nursesNightShift, handoffNightReceives } =
    record ?? {};
  const { delivers: deliversList, receives: receivesList } = useMemo(
    () =>
      resolveHandoffShiftStaff(
        hasRecord
          ? {
              nurses: nurses ?? EMPTY_STRING_ARRAY,
              nurseName,
              nursesDayShift,
              nursesNightShift,
              handoffNightReceives,
            }
          : null,
        selectedShift
      ),
    [
      hasRecord,
      nurses,
      nurseName,
      nursesDayShift,
      nursesNightShift,
      handoffNightReceives,
      selectedShift,
    ]
  );
  const tensList = rawTensList || EMPTY_STRING_ARRAY;
  const auditDescriptor = useMemo(
    () => resolveHandoffAuditDescriptor(selectedShift),
    [selectedShift]
  );
  const documentTitle = resolveHandoffDocumentTitleLabel({ selectedShift, recordDate });

  // ========== EFFECTS ==========
  useEffect(() => {
    if (!recordDate) {
      return;
    }

    const currentRecord = readHandoffDay();
    if (!currentRecord) {
      return;
    }

    const authors = getAttributedAuthors(userId, currentRecord, selectedShift);

    logViewEventRef.current(
      auditDescriptor.action,
      'dailyRecord',
      recordDate,
      auditDescriptor.details,
      undefined,
      recordDate,
      authors
    );
  }, [auditDescriptor, logViewEventRef, readHandoffDay, recordDate, selectedShift, userId]);

  useEffect(() => {
    if (!documentTitle) {
      return;
    }

    document.title = documentTitle;
    return () => void (document.title = 'Hospital Hanga Roa');
  }, [documentTitle]);

  // ========== NURSING NOTE ==========
  const handleNursingNoteChange = useCallback(
    (bedId: string, value: string, isNested: boolean = false) => {
      const currentRecord = readHandoffDay();
      if (!currentRecord) return;

      const bed = currentRecord.beds[bedId];
      const patient = isNested ? bed?.clinicalCrib : bed;
      const { noteKey, fields, oldNote } = buildNursingNoteChange({
        selectedShift,
        patient,
        value,
      });

      void (isNested ? updateClinicalCribMultiple : updatePatientMultiple)(bedId, fields);

      if (!patient) return;

      logDebouncedEvent(
        'NURSE_HANDOFF_MODIFIED',
        'patient',
        bedId,
        {
          patientName: patient.patientName || (isNested ? 'Cuna' : 'ANONYMOUS'),
          shift: selectedShift,
          note: value,
          changes: { [noteKey]: { old: oldNote, new: value } },
        },
        patient.rut,
        currentRecord.date,
        undefined,
        30000
      );
    },
    [
      logDebouncedEvent,
      readHandoffDay,
      selectedShift,
      updateClinicalCribMultiple,
      updatePatientMultiple,
    ]
  );

  const clinicalEventActions = useMemo<HandoffClinicalEventActions>(() => {
    if (readOnly) return {};
    const audit = (
      action: 'CLINICAL_EVENT_ADDED' | 'CLINICAL_EVENT_DELETED',
      bedId: string,
      name: string,
      date: string
    ) =>
      logDebouncedEvent(action, 'patient', bedId, { event: name }, bedId, date, undefined, 10000);
    return {
      async onAdd(bedId, event) {
        const day = readHandoffDay();
        if (!day) return;
        const patient = day.beds[bedId];
        if (!patient) return;
        const added = { ...event, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
        const saved = await updatePatientMultiple(bedId, {
          clinicalEvents: [...(patient.clinicalEvents ?? []), added],
        });
        if (!saved) return;
        audit('CLINICAL_EVENT_ADDED', bedId, added.name, day.date);
        success('Evento agregado', `Se ha registrado el evento: ${added.name}`);
      },
      onUpdate(bedId, eventId, data) {
        const events = readHandoffDay()?.beds[bedId]?.clinicalEvents;
        if (!events) return;
        const index = events.findIndex(event => event.id === eventId);
        const original = events[index];
        if (!original) return;
        const clinicalEvents = [...events];
        clinicalEvents[index] = { ...original, ...data };
        void updatePatientMultiple(bedId, { clinicalEvents });
      },
      async onDelete(bedId, eventId) {
        const day = readHandoffDay();
        if (!day) return;
        const events = day.beds[bedId]?.clinicalEvents;
        if (!events) return;
        const deleted = events.find(event => event.id === eventId);
        if (!deleted) return;
        const saved = await updatePatientMultiple(bedId, {
          clinicalEvents: events.filter(event => event.id !== eventId),
        });
        if (saved) audit('CLINICAL_EVENT_DELETED', bedId, deleted.name, day.date);
      },
    };
  }, [readOnly, readHandoffDay, updatePatientMultiple, logDebouncedEvent, success]);

  return {
    record,
    title: resolveHandoffTitle(selectedShift),
    readOnly,
    nursesList,
    schedule,
    noteField: resolveNursingNoteField(selectedShift),
    deliversList,
    receivesList,
    tensList,
    visibleBeds,
    selectedShift,
    setSelectedShift,
    clinicalEventActions,
    shouldShowPatient,
    handleNursingNoteChange,
    updateHandoffChecklist,
    updateHandoffNovedades,
    updateHandoffReceives,
    tableHeaderClass: resolveHandoffTableHeaderClass(selectedShift),
  };
};
