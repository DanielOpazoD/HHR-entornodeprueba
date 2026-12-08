import type { BedDefinition } from '@/types/domain/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { formatCensusShortDayMonth } from '@/shared/census/censusPresentation';

export interface MoveCopyDateOption {
  label: 'Ayer' | 'Hoy' | 'Mañana';
  offset: -1 | 0 | 1;
}

export interface MoveCopyDateOptionModel extends MoveCopyDateOption {
  isoDate: string;
  displayDate: string;
}

export interface MoveCopyBedOptionModel {
  id: string;
  name: string;
  isOccupied: boolean;
  isBlocked: boolean;
  isUnverified: boolean;
  isDisabled: boolean;
  isSelected: boolean;
  statusLabel: 'Ocupada' | 'Bloqueada' | 'Libre' | 'Sin verificar';
}

const MOVE_COPY_DATE_OPTIONS: readonly MoveCopyDateOption[] = [
  { label: 'Ayer', offset: -1 },
  { label: 'Hoy', offset: 0 },
  { label: 'Mañana', offset: 1 },
] as const;

const parseIsoDate = (isoDate: string): Date | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return null;
  }

  const [year, month, day] = isoDate.split('-').map(Number);
  if (!year || !month || !day) {
    return null;
  }

  const parsed = new Date(year, month - 1, day, 12, 0, 0, 0);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }

  // Reject overflowed dates (e.g. 2026-02-31 => Mar 03).
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month - 1 ||
    parsed.getDate() !== day
  ) {
    return null;
  }

  return parsed;
};

const toIsoDate = (date: Date): string =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

export const addDaysToIsoDate = (baseDate: string, days: number): string => {
  const parsed = parseIsoDate(baseDate);
  if (!parsed) {
    return baseDate;
  }

  parsed.setDate(parsed.getDate() + days);
  return toIsoDate(parsed);
};

export const buildMoveCopyDateOptions = (
  baseDate: string,
  locale: string = 'es-CL'
): MoveCopyDateOptionModel[] =>
  MOVE_COPY_DATE_OPTIONS.map(option => {
    const isoDate = addDaysToIsoDate(baseDate, option.offset);
    const parsed = parseIsoDate(isoDate);

    return {
      ...option,
      isoDate,
      displayDate: parsed ? formatCensusShortDayMonth(isoDate, locale) : '--/--',
    };
  });

export const resolveMoveCopyBaseDate = (
  currentRecordDate: string | undefined,
  fallbackDate: string
): string => {
  const normalizedCurrentDate = currentRecordDate?.trim();
  if (!normalizedCurrentDate) {
    return fallbackDate;
  }

  return parseIsoDate(normalizedCurrentDate) ? normalizedCurrentDate : fallbackDate;
};

interface ResolveMoveCopyBedOptionsParams {
  allBeds: BedDefinition[];
  currentRecord: DailyRecord;
  targetRecord: DailyRecord | null;
  selectedDate?: string;
  sourceBedId: string | null;
  targetBedId: string | null;
  availabilityUnverified?: boolean;
}

export const resolveMoveCopySourceBedName = (
  allBeds: BedDefinition[],
  sourceBedId: string | null
): string => allBeds.find(bed => bed.id === sourceBedId)?.name || '';

export const resolveMoveCopyBedOptions = ({
  allBeds,
  currentRecord,
  targetRecord,
  selectedDate,
  sourceBedId,
  targetBedId,
  availabilityUnverified = false,
}: ResolveMoveCopyBedOptionsParams): MoveCopyBedOptionModel[] => {
  const activeExtraBeds = targetRecord?.activeExtraBeds || currentRecord.activeExtraBeds || [];
  const visibleBeds = allBeds.filter(
    bed => bed.activationMode !== 'historical' && (!bed.isExtra || activeExtraBeds.includes(bed.id))
  );

  const isCopyingToAnotherDate = Boolean(selectedDate && selectedDate !== currentRecord.date);

  return visibleBeds
    .filter(bed => (isCopyingToAnotherDate ? true : bed.id !== sourceBedId))
    .map(bed => {
      const isSameSourceBed = bed.id === sourceBedId;
      const targetBed = targetRecord?.beds?.[bed.id];
      const hasPatientName = Boolean(targetBed?.patientName);
      const isBlocked = Boolean(targetBed?.isBlocked);
      const isUnverified = availabilityUnverified && !targetRecord;
      const isSelected = targetBedId === bed.id;
      const isDisabled =
        hasPatientName || isBlocked || (isSameSourceBed && !isCopyingToAnotherDate);

      return {
        id: bed.id,
        name: bed.name,
        isOccupied: hasPatientName,
        isBlocked,
        isUnverified,
        isDisabled,
        isSelected,
        statusLabel: isBlocked
          ? 'Bloqueada'
          : hasPatientName
            ? 'Ocupada'
            : isUnverified
              ? 'Sin verificar'
              : 'Libre',
      };
    });
};
