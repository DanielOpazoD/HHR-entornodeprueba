import React from 'react';
import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type {
  NeonatalPlacementReview,
  NeonatalPlacementResolution,
} from '../contracts/neonatalPlacementReview';
import type {
  MaternalDischargeWithActiveCribResolution,
  MaternalDischargeWithActiveCribReview,
} from '../contracts/maternalDischargeCribReview';

export const RayenImportConfirmButton: React.FC<{
  onConfirm: (
    previous: boolean,
    neonatal?: NeonatalPlacementResolution[],
    neonatalSourceAcknowledgements?: string[],
    maternalDischargeResolutions?: MaternalDischargeWithActiveCribResolution[]
  ) => void;
  previousDays: boolean;
  neonatal: NeonatalPlacementResolution[];
  neonatalReviews: NeonatalPlacementReview[];
  neonatalSourceChanges: NonNullable<CensusImportDiff['neonatalSourceChanges']>;
  neonatalSourceAcknowledgements: string[];
  maternalDischargeReviews?: MaternalDischargeWithActiveCribReview[];
  maternalDischargeResolutions?: MaternalDischargeWithActiveCribResolution[];
  disabled?: boolean;
  label: string;
}> = ({
  onConfirm,
  previousDays,
  neonatal,
  neonatalReviews,
  neonatalSourceChanges,
  neonatalSourceAcknowledgements,
  maternalDischargeReviews = [],
  maternalDischargeResolutions = [],
  disabled = false,
  label,
}) => {
  const missingMaternalDecision = maternalDischargeReviews.some(review => {
    const choice = maternalDischargeResolutions.find(item => item.reviewId === review.reviewId);
    if (!choice) return true;
    if (choice.action === 'hospitalize-rn') {
      return !choice.effectiveAt || !(choice.targetBedId || review.suggestedTargetBedId);
    }
    return false;
  });

  return (
    <button
      type="button"
      disabled={
        disabled ||
        missingMaternalDecision ||
        neonatalSourceChanges.some(c => !neonatalSourceAcknowledgements.includes(c.episodeId)) ||
        neonatalReviews.some(
          r => !r.automaticMother && neonatal.filter(c => c.episodeId === r.episodeId).length !== 1
        ) ||
        neonatal.some(
          c =>
            c.kind === 'independent' &&
            !c.effectiveAt &&
            !neonatalReviews.some(r => r.episodeId === c.episodeId && r.automaticMother)
        )
      }
      className="rounded-md bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
      onClick={() => {
        if (maternalDischargeResolutions.length > 0) {
          onConfirm(
            previousDays,
            neonatal,
            neonatalSourceAcknowledgements,
            maternalDischargeResolutions
          );
        } else if (neonatalSourceChanges.length) {
          onConfirm(previousDays, neonatal, neonatalSourceAcknowledgements);
        } else if (neonatal.length) {
          onConfirm(previousDays, neonatal);
        } else {
          onConfirm(previousDays);
        }
      }}
    >
      {label}
    </button>
  );
};
