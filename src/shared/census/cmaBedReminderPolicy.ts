export interface CmaBedReminderSubject {
  patientName?: string;
  isBlocked?: boolean;
  bedReview?: {
    fromBedId?: string;
  };
}

/** Active reminder on a regular bed that converted from a CMA bed after staying overnight. */
export const isCmaConvertedBedReminderActive = (
  bedId: string,
  patient?: CmaBedReminderSubject
): boolean =>
  Boolean(
    patient &&
    !patient.isBlocked &&
    patient.patientName?.trim() &&
    !bedId.startsWith('CMA_') &&
    patient.bedReview?.fromBedId?.startsWith('CMA_')
  );
