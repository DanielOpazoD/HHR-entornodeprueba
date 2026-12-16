import type { ShiftType } from '@/types/domain/dailyRecord';
import type { HandoffPdfStaffingRecord } from '@/services/pdf/contracts/handoffPdfContracts';
import { calculateHospitalizedDays } from '@/utils/clinicalDayUtils';
import { resolvePresentedNightHandoffReceives } from '@/services/staff/dailyRecordStaffingPresentation';
import { getShiftSchedule } from '@/utils/clinicalDayUtils';
import { resolveDetailedStaffingState } from '@/services/staff/dailyRecordDetailedStaffing';
import {
  VACANCY_LABEL,
  normalizeStaffSelectionValue,
  shouldOmitExtraStaffSelection,
} from '@/services/staff/staffSelectionPresentation';

export interface Schedule {
  dayStart?: string;
  dayEnd?: string;
  nightStart?: string;
  nightEnd?: string;
}

/**
 * Helper to convert image to DataURI for embedding in PDF.
 */
export const getBase64ImageFromURL = (url: string): Promise<string> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'Anonymous';
    img.src = url;
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(img, 0, 0);
      const dataURL = canvas.toDataURL('image/png');
      resolve(dataURL);
    };
    img.onerror = error => reject(error);
  });
};

/**
 * Re-export centralized utility
 */
export { calculateHospitalizedDays };

export const getHandoffStaffInfo = (record: HandoffPdfStaffingRecord, selectedShift: ShiftType) => {
  const nightReceives =
    selectedShift === 'night' ? resolvePresentedNightHandoffReceives(record) : [];
  if (!record.date) return { delivers: [], receives: nightReceives, tens: [] };
  const detail = resolveDetailedStaffingState(record);
  const schedule = getShiftSchedule(record.date);
  const format = (shift: ShiftType, role: 'nurses' | 'tens') => {
    const assignments = detail[shift][role];
    const start = shift === 'day' ? schedule.dayStart : schedule.nightStart;
    const end = shift === 'day' ? schedule.dayEnd : schedule.nightEnd;
    return assignments.flatMap(assignment => {
      if (assignment.slotType === 'extra' && shouldOmitExtraStaffSelection(assignment.name)) {
        return [];
      }

      const displayName = normalizeStaffSelectionValue(assignment.name);
      const showSchedule =
        displayName !== VACANCY_LABEL &&
        (assignment.slotType === 'extra' ||
          assignment.startTime !== start ||
          assignment.endTime !== end);

      return [
        showSchedule
          ? `${displayName} (${assignment.startTime}-${assignment.endTime})`
          : displayName,
      ];
    });
  };

  return {
    delivers: format(selectedShift, 'nurses'),
    receives: selectedShift === 'day' ? format('night', 'nurses') : nightReceives,
    tens: format(selectedShift, 'tens'),
  };
};
