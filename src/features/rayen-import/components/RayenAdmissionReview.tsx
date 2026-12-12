import type {
  CensusImportDiff,
  CmaAdmissionDisposition,
  CmaAdmissionResolution,
} from '../contracts/censusImportDiff';
import { cmaAdmissionReviewKey } from '../domain/cmaAdmissionReview';
import { MovementRow, Section } from './RayenImportDiffReviewParts';
import { BEDS } from '@/constants/beds';
import { SYNC_TONE, SYNC_TONE_ICON } from './syncTone';

const DecisionIcon = SYNC_TONE_ICON.action;

const bedName = (bedId: string): string => BEDS.find(bed => bed.id === bedId)?.name ?? bedId;

interface RayenAdmissionReviewProps {
  admissions: CensusImportDiff['admissions'];
  cmaAdmissionResolutions: CmaAdmissionResolution[];
  onCmaAdmissionResolutionsChange: (resolutions: CmaAdmissionResolution[]) => void;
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

export const RayenAdmissionReview = ({
  admissions,
  cmaAdmissionResolutions,
  onCmaAdmissionResolutionsChange,
}: RayenAdmissionReviewProps) => {
  const regularAdmissions = admissions.filter(entry => !entry.isCma);
  const cmaAdmissions = admissions.filter(entry => entry.isCma);
  const selectedDisposition = (admissionKey: string): CmaAdmissionDisposition | undefined =>
    cmaAdmissionResolutions.find(resolution => resolution.admissionKey === admissionKey)
      ?.disposition;
  const selectDisposition = (admissionKey: string, disposition: CmaAdmissionDisposition): void => {
    onCmaAdmissionResolutionsChange([
      ...cmaAdmissionResolutions.filter(resolution => resolution.admissionKey !== admissionKey),
      { admissionKey, disposition },
    ]);
  };

  return (
    <>
      <Section title="Ingresos" count={regularAdmissions.length}>
        {regularAdmissions.map(entry => (
          <MovementRow key={entry.bedId} bed={bedName(entry.bedId)}>
            <AdmissionPatient entry={entry} />
          </MovementRow>
        ))}
      </Section>

      {cmaAdmissions.length > 0 && (
        <div className={`mt-3 first:mt-0 rounded-lg p-3 ${SYNC_TONE.action.surface}`}>
          <h4 className="mb-1 flex items-center gap-1.5 text-[13px] font-semibold">
            <DecisionIcon size={16} className={SYNC_TONE.action.icon} aria-hidden="true" />
            Revisar ingresos provenientes de CMA ({cmaAdmissions.length})
          </h4>
          <ul className="divide-y divide-slate-200 text-[13px] font-normal leading-5 text-slate-700">
            {cmaAdmissions.map(entry => {
              const admissionKey = cmaAdmissionReviewKey(entry);
              const radioName = `cma-admission-${admissionKey}`;
              return (
                <MovementRow key={admissionKey} bed={bedName(entry.bedId)}>
                  <AdmissionPatient entry={entry} />
                  <label className="my-1 flex cursor-pointer items-start gap-2 text-xs leading-5">
                    <input
                      type="radio"
                      name={radioName}
                      checked={selectedDisposition(admissionKey) === 'admit'}
                      onChange={() => selectDisposition(admissionKey, 'admit')}
                      className="mt-0.5 size-4 shrink-0 accent-teal-700"
                    />
                    Incorporar al censo en la cama {bedName(entry.bedId)}
                  </label>
                  <label className="flex cursor-pointer items-start gap-2 text-xs leading-5">
                    <input
                      type="radio"
                      name={radioName}
                      checked={selectedDisposition(admissionKey) === 'defer'}
                      onChange={() => selectDisposition(admissionKey, 'defer')}
                      className="mt-0.5 size-4 shrink-0 accent-teal-700"
                    />
                    <span>
                      No incorporar por ahora
                      <span className={`block text-xs font-normal ${SYNC_TONE.review.text}`}>
                        Se volverá a proponer mientras continúe presente en Eloísa.
                      </span>
                    </span>
                  </label>
                </MovementRow>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
};
