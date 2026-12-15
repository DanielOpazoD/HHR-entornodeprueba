import type { PatientData } from '@/types/domain/patient';
import type { RayenManualReview, RayenReviewAnswer } from '@/types/domain/rayenSync';
import { fingerprint } from './clinicalIncrementalSync';

export const ownerKey = (patient: PatientData) =>
  fingerprint([
    patient.clinicalEpisodeId,
    patient.documentType || 'RUT',
    (patient.rut ?? '').replace(/[.\s-]/g, '').toUpperCase(),
    patient.admissionDate,
    patient.admissionTime || '',
    patient.bedMode,
    patient.clinicalCrib?.clinicalEpisodeId,
  ]);

export function reviewApplies(patient: PatientData, review: RayenManualReview, day: string) {
  return (
    !!review.episode &&
    review.episode === patient.clinicalEpisodeId &&
    (review.ownerKey
      ? review.ownerKey === ownerKey(patient) &&
        (review.validThrough ?? review.day) === day &&
        review.day <= day
      : review.day === day)
  );
}

export const snapshotAnswer = (
  { day, at, by, actorId, summary, runId }: RayenManualReview,
  fallback: string
): RayenReviewAnswer => ({
  day,
  at,
  by,
  actorId,
  ...(runId && { runId }),
  summary: summary || fallback,
});

export function signReview(
  patient: PatientData,
  receipt: RayenManualReview,
  prior: RayenManualReview | undefined,
  summary: string,
  fallback: string
) {
  const previous =
    prior && prior.episode === receipt.episode
      ? [...(prior.previous ?? []), snapshotAnswer(prior, fallback)]
      : [];
  return { ...receipt, previous, summary, validThrough: receipt.day, ownerKey: ownerKey(patient) };
}

export function deviceSummary(review: PatientData['deviceReview']) {
  return review?.active
    ? 'Vigentes · ' +
        (review.active
          .map(row =>
            [row.type, row.installationDate, row.installationTime].filter(Boolean).join(' ')
          )
          .join(', ') || 'Ninguno')
    : 'Dispositivos revisados';
}
