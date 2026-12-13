import type { UpcChecklistRecord, UpcEvaluationSnapshot } from '@/domain/upc/upcContracts';
import { isUpcEligibleBedId } from '@/shared/census/upcBedPolicy';

export const hasSignedUpcEvaluation = (entry?: UpcEvaluationSnapshot): boolean =>
  Boolean(
    entry?.evaluatedBy?.uid &&
    entry.evaluatedBedId &&
    entry.evaluatedForDate &&
    (entry.signatureSource === 'session'
      ? entry.evaluatedBy.displayName?.trim()
      : entry.responsibleNurse?.name?.trim())
  );

type UpcReviewSubject = {
  patientName?: string;
  upcChecklist?: UpcChecklistRecord;
  clinicalCrib?: UpcReviewSubject;
};

export const resolveUpcReviewReason = (
  checklist: UpcChecklistRecord | undefined,
  bedId: string,
  date: string
): string | null => {
  if (!isUpcEligibleBedId(bedId)) return null;
  if (
    checklist?.reviewRequired ||
    (checklist?.evaluatedBedId && checklist.evaluatedBedId !== bedId)
  ) {
    return 'Reevaluar UPC por cambio de cama';
  }
  if (
    !checklist ||
    !hasSignedUpcEvaluation(checklist) ||
    !Number.isFinite(Date.parse(checklist.evaluatedAt))
  ) {
    return 'Evaluación UPC pendiente';
  }
  return checklist.evaluatedForDate === date ? null : 'Evaluación UPC diaria pendiente';
};

/** Gate only the census day being sent, not previous sheets in the monthly workbook. */
export const resolveUpcEmailBlockReason = (
  record: { date: string; beds: Record<string, UpcReviewSubject> } | null,
  date: string
): string | null => {
  if (!record) return null;
  if (record.date !== date) return 'El censo cambió de fecha. Revisa el día antes de enviar.';
  const pending: string[] = [];
  for (const [bedId, patient] of Object.entries(record.beds)) {
    if (!isUpcEligibleBedId(bedId)) continue;
    if (patient.patientName?.trim() && resolveUpcReviewReason(patient.upcChecklist, bedId, date)) {
      pending.push(bedId);
    }
    if (
      patient.clinicalCrib?.patientName?.trim() &&
      resolveUpcReviewReason(patient.clinicalCrib.upcChecklist, bedId, date)
    ) {
      pending.push(`${bedId} (cuna clínica)`);
    }
  }
  return pending.length
    ? `Envío bloqueado: completa la evaluación UPC del día en ${pending.join(', ')}.`
    : null;
};
