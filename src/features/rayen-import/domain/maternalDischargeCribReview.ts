import { REGULAR_BEDS } from '@/constants/beds';
import { ensurePatientClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import {
  buildNeonatalHospitalizedPatient,
  MATERNAL_AWAITING_JOINT_DISCHARGE_EVIDENCE,
  resolveClinicalWallClockInstants,
} from '@/shared/census/neonatalHospitalizationPolicy';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type {
  MaternalDischargeWithActiveCribResolution,
  MaternalDischargeWithActiveCribReview,
} from '../contracts/maternalDischargeCribReview';
import { isUnavailableForAdmission } from './censusReconciliationPredicates';
import { withCensusSummary } from './censusImportDiffFactory';
import { ownerKey } from './reviewReceipt';

const REGULAR_BED_IDS = new Set(REGULAR_BEDS.map(bed => bed.id));

const validateHospitalizationInstant = (
  review: MaternalDischargeWithActiveCribReview,
  effectiveAt: string | undefined,
  reviewedAt: string
): string => {
  const iso = effectiveAt?.trim();
  if (!iso) {
    throw new Error(
      `Indica la hora efectiva de hospitalización para ${review.newbornName || 'el RN'}.`
    );
  }
  const effectiveMs = Date.parse(iso);
  const reviewedMs = Date.parse(reviewedAt);
  if (!Number.isFinite(effectiveMs) || !Number.isFinite(reviewedMs)) {
    throw new Error(
      `La hora efectiva de hospitalización para ${review.newbornName || 'el RN'} no es válida.`
    );
  }
  if (effectiveMs > reviewedMs) {
    throw new Error(
      `La hora efectiva de hospitalización para ${review.newbornName || 'el RN'} no puede ser futura.`
    );
  }
  if (review.newborn.admissionDate) {
    const admissionTime = /^\d{2}:\d{2}$/.test(review.newborn.admissionTime || '')
      ? review.newborn.admissionTime
      : '00:00';
    const admissionInstants = resolveClinicalWallClockInstants(
      `${review.newborn.admissionDate}T${admissionTime}`
    );
    const admissionMs = admissionInstants[0] ? Date.parse(admissionInstants[0]) : NaN;
    if (Number.isFinite(admissionMs) && effectiveMs < admissionMs) {
      throw new Error(
        `La hospitalización de ${review.newbornName || 'el RN'} no puede ser anterior a su ingreso.`
      );
    }
  }
  return iso;
};

/**
 * Resolves clinician decisions for mothers with a confirmed administrative discharge whose nested
 * newborn crib is still active in HHR. Pure and deterministic; validates every review before apply.
 */
export const resolveMaternalDischargeCribReviews = (
  current: DailyRecord,
  diff: CensusImportDiff,
  resolutions: readonly MaternalDischargeWithActiveCribResolution[],
  reviewedAt: string,
  reviewedBy: string,
  actorId: string = reviewedBy
): CensusImportDiff => {
  const reviews = diff.maternalDischargeReviews ?? [];
  if (reviews.length === 0) return diff;

  const byId = new Map<string, MaternalDischargeWithActiveCribResolution>();
  for (const resolution of resolutions) {
    if (byId.has(resolution.reviewId)) {
      throw new Error('Cada alta materna con cuna RN activa debe tener una sola decisión.');
    }
    byId.set(resolution.reviewId, resolution);
  }

  const nextDischarges = [...diff.discharges];
  const nextUpdates = [...diff.updates];
  const droppedPreviousDayDischarges: Array<{ day: string; patientName: string }> = [];
  const claimedTargetBeds = new Set<string>([
    ...diff.admissions.map(entry => entry.bedId),
    ...diff.moves.map(entry => entry.toBedId),
  ]);
  let resolvedDepartures = 0;

  for (const review of reviews) {
    const choice = byId.get(review.reviewId);
    if (!choice) {
      throw new Error(
        `Confirma qué hacer con la cuna RN de ${review.motherName} (${review.motherBedId}) antes de importar.`
      );
    }

    if (choice.action === 'defer') {
      if (
        review.maternalDischarge.correctedDay &&
        review.maternalDischarge.correctedDay < current.date
      ) {
        droppedPreviousDayDischarges.push({
          day: review.maternalDischarge.correctedDay,
          patientName: review.maternalDischarge.patientName,
        });
      }
      continue;
    }

    if (choice.action === 'await-joint-discharge') {
      if (
        review.maternalDischarge.correctedDay &&
        review.maternalDischarge.correctedDay < current.date
      ) {
        droppedPreviousDayDischarges.push({
          day: review.maternalDischarge.correctedDay,
          patientName: review.maternalDischarge.patientName,
        });
      }
      const mother = current.beds[review.motherBedId];
      if (!mother?.patientName?.trim()) continue;
      const dischargeReview: RayenManualReview = {
        day: current.date,
        validThrough: current.date,
        at: reviewedAt,
        by: reviewedBy || 'Equipo clínico',
        actorId: actorId || reviewedBy || 'session',
        episode:
          review.motherEpisodeId || mother.clinicalEpisodeId || `mother:${review.motherBedId}`,
        ownerKey: ownerKey(mother),
        evidence: MATERNAL_AWAITING_JOINT_DISCHARGE_EVIDENCE,
        runId: current.rayenSync?.runId || 'maternal-discharge-review',
        summary: `Alta administrativa materna en Gestión de Camas · ${review.motherName} y ${review.newbornName} esperan alta conjunta`,
      };
      nextUpdates.push({
        bedId: review.motherBedId,
        rut: mother.rut,
        patientName: mother.patientName,
        patient: { ...mother, dischargeReview },
        changes: [
          {
            field: 'dischargeReview',
            from: mother.dischargeReview,
            to: dischargeReview,
          },
        ],
      });
      continue;
    }

    if (choice.action === 'both-discharged') {
      const ensuredNewborn = ensurePatientClinicalEpisodeId(review.newborn);
      const newbornEpisodeId =
        ensuredNewborn.clinicalEpisodeId || review.newbornEpisodeId || `rn_${review.motherBedId}`;
      nextDischarges.push({
        ...review.maternalDischarge,
        associatedClinicalCrib: {
          clinicalEpisodeId: newbornEpisodeId,
          patientName: ensuredNewborn.patientName,
          rut: ensuredNewborn.rut,
        },
      });
      resolvedDepartures += review.unchangedCountDelta ?? 1;
      continue;
    }

    // choice.action === 'hospitalize-rn'
    const targetBedId = (
      choice.targetBedId ||
      review.suggestedTargetBedId ||
      review.motherBedId
    ).trim();
    if (!REGULAR_BED_IDS.has(targetBedId)) {
      throw new Error(
        `La cama destino (${targetBedId || 'vacía'}) no corresponde a una cama médico-quirúrgica.`
      );
    }
    const targetVacatesAtomically = targetBedId === review.motherBedId;
    if (
      claimedTargetBeds.has(targetBedId) ||
      (!targetVacatesAtomically && isUnavailableForAdmission(current.beds[targetBedId]))
    ) {
      throw new Error(
        `La cama ${targetBedId} dejó de estar disponible para hospitalizar a ${review.newbornName}.`
      );
    }
    const effectiveAt = validateHospitalizationInstant(review, choice.effectiveAt, reviewedAt);
    claimedTargetBeds.add(targetBedId);

    const ensuredNewborn = ensurePatientClinicalEpisodeId(review.newborn);
    const newbornForKey: PatientData = {
      ...ensuredNewborn,
      bedId: targetBedId,
      bedMode: 'Cama',
      clinicalCrib: undefined,
    };
    const hospitalizedNewborn = buildNeonatalHospitalizedPatient({
      patient: ensuredNewborn,
      targetBedId,
      sourceBedId: review.motherBedId,
      censusDate: current.date,
      effectiveAt,
      reviewedAt,
      reviewedBy: reviewedBy || 'Equipo clínico',
      actorId: actorId || reviewedBy || 'session',
      ownerKey: ownerKey(newbornForKey),
      runId: current.rayenSync?.runId || 'maternal-discharge-review',
      sourceService: review.newbornSource?.service,
      maternalName: review.motherName,
      parentEpisodeId: review.motherEpisodeId,
      needsBedChangeReminder: true,
    });

    nextDischarges.push({
      ...review.maternalDischarge,
      associatedClinicalCrib: undefined,
      promotedClinicalCrib: {
        targetBedId,
        patient: hospitalizedNewborn,
      },
    });
    resolvedDepartures += review.unchangedCountDelta ?? 1;
  }

  const nextPreviousDayEdits =
    droppedPreviousDayDischarges.length > 0 && diff.previousDayEdits
      ? diff.previousDayEdits.flatMap(edit => {
          if (edit.reason !== 'discharge-day-correction') return [edit];
          const names = [...edit.patientNames];
          for (const dropped of droppedPreviousDayDischarges) {
            if (dropped.day !== edit.day) continue;
            const idx = names.indexOf(dropped.patientName);
            if (idx >= 0) names.splice(idx, 1);
          }
          return names.length > 0 ? [{ ...edit, patientNames: names }] : [];
        })
      : diff.previousDayEdits;

  return withCensusSummary(
    {
      ...diff,
      discharges: nextDischarges,
      updates: nextUpdates,
      ...(nextPreviousDayEdits !== undefined ? { previousDayEdits: nextPreviousDayEdits } : {}),
      maternalDischargeReviews: [],
      unchangedCount: Math.max(0, diff.unchangedCount - resolvedDepartures),
    },
    Math.max(0, diff.summary.unchanged - resolvedDepartures)
  );
};
