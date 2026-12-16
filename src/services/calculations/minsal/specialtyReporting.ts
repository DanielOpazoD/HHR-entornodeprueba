import { Specialty } from '@/types/domain/patientClassification';
import type {
  MinsalCalculationOptions,
  MinsalMovementKind,
  SpecialtyReclassification,
} from '@/types/domain/minsal';
import { normalizeSpecialty } from './normalization';

const known = new Set<string>(Object.values(Specialty).filter(Boolean));

export function createReportingSpecialtyResolver(options: MinsalCalculationOptions) {
  // Keep the input order for historical overrides without a date.
  const byMovement = new Map<string, SpecialtyReclassification[]>();
  for (const item of options.specialtyReclassifications ?? []) {
    const key = item.movementKind + ':' + item.movementId;
    const existing = byMovement.get(key);
    if (existing) existing.push(item);
    else byMovement.set(key, [item]);
  }
  return ({
    specialty,
    movementKind,
    movementId,
    date,
  }: {
    specialty?: string;
    movementKind?: MinsalMovementKind;
    movementId?: string;
    date?: string;
  }) => {
    const originalSpecialty = normalizeSpecialty(specialty);
    const manual =
      movementKind && movementId && byMovement.size
        ? byMovement
            .get(movementKind + ':' + movementId)
            ?.find(item => !item.date || !date || item.date === date)
        : undefined;
    if (manual)
      return {
        originalSpecialty,
        reportingSpecialty: normalizeSpecialty(String(manual.specialty)),
        reportingSpecialtySource: 'manual' as const,
      };
    const grouped =
      options.specialtyGroupingMode === 'group-other' &&
      originalSpecialty !== 'Sin Especialidad' &&
      !known.has(originalSpecialty);
    return {
      originalSpecialty,
      reportingSpecialty: grouped ? Specialty.OTRO : originalSpecialty,
      reportingSpecialtySource: grouped ? ('grouped' as const) : ('original' as const),
    };
  };
}
