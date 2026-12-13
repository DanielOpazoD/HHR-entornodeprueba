import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
interface UpcRoundSubject {
  patientName?: string;
  clinicalEpisodeId?: string;
  rut?: string;
  firstSeenDate?: string;
  admissionDate?: string;
  admissionTime?: string;
}

/** A draft belongs to the occupant and admission, including on older censuses without an episode ID. */
export const resolveUpcEpisodeIdentity = (subject?: UpcRoundSubject | null): string | null => {
  const name = subject?.patientName?.trim();
  if (!name) return null;
  const accredited = resolveAccreditedClinicalEpisodeId(subject ?? undefined);
  if (accredited) return accredited;
  return JSON.stringify([
    subject?.clinicalEpisodeId?.trim(),
    subject?.rut?.trim(),
    name,
    subject?.firstSeenDate || subject?.admissionDate,
    subject?.admissionTime,
  ]);
};
