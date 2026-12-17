import React from 'react';
import type {
  BedOccupancyCollisionResolution,
  CmaAdmissionResolution,
  CensusImportDiff,
} from '../contracts/censusImportDiff';
import type {
  NeonatalPlacementReview,
  NeonatalPlacementResolution,
} from '../contracts/neonatalPlacementReview';

export const RayenImportConfirmButton: React.FC<{
  onConfirm: (
    previous: boolean,
    collisions?: BedOccupancyCollisionResolution[],
    cma?: CmaAdmissionResolution[],
    neonatal?: NeonatalPlacementResolution[],
    neonatalSourceAcknowledgements?: string[]
  ) => void;
  previousDays: boolean;
  collisions: BedOccupancyCollisionResolution[];
  hasCollisions: boolean;
  cma: CmaAdmissionResolution[];
  needsCma: boolean;
  neonatal: NeonatalPlacementResolution[];
  neonatalReviews: NeonatalPlacementReview[];
  neonatalSourceChanges: NonNullable<CensusImportDiff['neonatalSourceChanges']>;
  neonatalSourceAcknowledgements: string[];
  disabled: boolean;
  label: string;
}> = ({
  onConfirm,
  previousDays,
  collisions,
  hasCollisions,
  cma,
  needsCma,
  neonatal,
  neonatalReviews,
  neonatalSourceChanges,
  neonatalSourceAcknowledgements,
  disabled,
  label,
}) => (
  <button
    type="button"
    disabled={
      disabled ||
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
      const beds = hasCollisions ? collisions : undefined;
      const admissions = needsCma ? cma : undefined;
      if (neonatalSourceChanges.length)
        onConfirm(previousDays, beds, admissions, neonatal, neonatalSourceAcknowledgements);
      else if (neonatal.length) onConfirm(previousDays, beds, admissions, neonatal);
      else if (admissions) onConfirm(previousDays, beds, admissions);
      else if (beds) onConfirm(previousDays, beds);
      else onConfirm(previousDays);
    }}
  >
    {label}
  </button>
);
