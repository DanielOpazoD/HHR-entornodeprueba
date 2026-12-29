import type { CensusImportDiff } from '../contracts/censusImportDiff';
import { MovementRow, Section } from './RayenImportDiffReviewParts';
import { BEDS } from '@/constants/beds';

const bedName = (bedId: string): string => BEDS.find(bed => bed.id === bedId)?.name ?? bedId;

interface RayenAdmissionReviewProps {
  admissions: CensusImportDiff['admissions'];
}

const AdmissionPatient = ({ entry }: { entry: CensusImportDiff['admissions'][number] }) => (
  <>
    <div>
      {entry.patient.patientName}
      {entry.isCma && <span className="ml-1 text-teal-600">(procedencia CMA)</span>}
    </div>
    {entry.patient.clinicalCrib?.patientName && (
      <div className="text-xs text-slate-600">
        ↳ Cuna RN — {entry.patient.clinicalCrib.patientName}
      </div>
    )}
  </>
);

export const RayenAdmissionReview = ({ admissions }: RayenAdmissionReviewProps) => (
  <Section title="Ingresos" count={admissions.length}>
    {admissions.map(entry => (
      <MovementRow key={entry.bedId} bed={bedName(entry.bedId)}>
        <AdmissionPatient entry={entry} />
      </MovementRow>
    ))}
  </Section>
);
