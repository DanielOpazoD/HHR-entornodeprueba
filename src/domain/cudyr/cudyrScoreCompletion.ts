import type { CudyrScore } from '@/types/domain/cudyr';

export const CUDYR_SCORE_FIELDS = [
  'changeClothes',
  'mobilization',
  'feeding',
  'elimination',
  'psychosocial',
  'surveillance',
  'vitalSigns',
  'fluidBalance',
  'oxygenTherapy',
  'airway',
  'proInterventions',
  'skinCare',
  'pharmacology',
  'invasiveElements',
] as const satisfies readonly (keyof CudyrScore)[];

export const isCudyrScoreComplete = (score?: Partial<CudyrScore>): boolean =>
  Boolean(
    score &&
    CUDYR_SCORE_FIELDS.every(field => {
      const value = score[field];
      return Number.isInteger(value) && Number(value) >= 0 && Number(value) <= 3;
    })
  );
