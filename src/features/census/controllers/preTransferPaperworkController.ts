import type { DailyRecordReadPort } from '@/application/ports/dailyRecordPort';
import type { ApplyDailyRecordPatch } from '@/application/shared/dailyRecordCoreContracts';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import type { PatientData } from '@/types/domain/patient';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { fieldValueDigest } from '@/services/storage/sync/fieldWriteAttribution';
import { isE2ELocalOnlySyncForced } from '@/shared/runtime/e2eRuntime';
import { dailyRecordWrite } from '@/application/shared/dailyRecordCoreContracts';
import { getTransferPaperworkSubject } from './transferPaperworkSubject';

export const getPreparedPaperworkForHospital = (
  patient: PatientData | undefined,
  hospitalId: string
): TransferPaperworkDraft | undefined => {
  const entry = patient?.transferPaperwork?.[hospitalId];
  return patient && entry?.subject === getTransferPaperworkSubject(patient)
    ? entry.draft
    : undefined;
};

export const findPreviousTransferPaperwork = (
  record: DailyRecord | null,
  patient: PatientData,
  hospitalId: string
): TransferPaperworkDraft | undefined => {
  // Across days there is no safe fallback from a person to a particular hospitalization.
  const episodeId = resolveAccreditedClinicalEpisodeId(patient);
  if (!record || !episodeId) return undefined;
  const subject = getTransferPaperworkSubject(patient);
  const matches = Object.values(record.beds)
    .flatMap(bed => [bed, bed.clinicalCrib])
    .filter(
      item =>
        item?.patientName?.trim() &&
        !item.isBlocked &&
        getTransferPaperworkSubject(item) === subject
    );
  return matches.length === 1 ? getPreparedPaperworkForHospital(matches[0], hospitalId) : undefined;
};

export const readPreviousTransferPaperwork = async (
  dailyRecord:
    Pick<DailyRecordReadPort, 'getPreviousDayWithMeta' | 'getAuthoritativeForDate'> | undefined,
  recordDate: string,
  patient: PatientData,
  hospitalId: string,
  isCurrent: () => boolean
): Promise<TransferPaperworkDraft | undefined> => {
  if (!dailyRecord || !resolveAccreditedClinicalEpisodeId(patient) || !isCurrent())
    return undefined;
  try {
    const prior = await dailyRecord.getPreviousDayWithMeta(recordDate);
    if (!isCurrent() || !prior.record) return undefined;
    const previousRecord =
      prior.sourceOfTruth === 'local' && !isE2ELocalOnlySyncForced()
        ? await dailyRecord.getAuthoritativeForDate(prior.record.date)
        : prior.record;
    return isCurrent()
      ? findPreviousTransferPaperwork(previousRecord, patient, hospitalId)
      : undefined;
  } catch {
    // A failed historical read leaves the known current draft and the prior census untouched.
    return undefined;
  }
};

export const preferRecentTransferPaperwork = (
  current: TransferPaperworkDraft | undefined,
  previous: TransferPaperworkDraft | undefined
): TransferPaperworkDraft | undefined =>
  !current || (previous && previous.updatedAt > current.updatedAt) ? previous : current;

interface SavePreTransferPaperworkParams {
  record: DailyRecord;
  bedId: string;
  hospitalId: string;
  subject: string;
  expectedCurrent: TransferPaperworkDraft | undefined;
  draft: TransferPaperworkDraft;
  patchRecord: ApplyDailyRecordPatch;
}

export const savePreTransferPaperwork = async ({
  record,
  bedId,
  hospitalId,
  subject,
  expectedCurrent,
  draft,
  patchRecord,
}: SavePreTransferPaperworkParams): Promise<boolean> => {
  const patient = record.beds[bedId];
  if (
    !patient?.patientName?.trim() ||
    patient.isBlocked ||
    getTransferPaperworkSubject(patient) !== subject
  ) {
    return false;
  }
  const current = getPreparedPaperworkForHospital(patient, hospitalId);
  if (fieldValueDigest(current) !== fieldValueDigest(expectedCurrent)) return false;

  const field = `beds.${bedId}.transferPaperwork` as const;
  const patch: DailyRecordPatch = {};
  patch[field] = {
    ...patient.transferPaperwork,
    [hospitalId]: { subject, draft },
  };
  if (isE2ELocalOnlySyncForced()) {
    await patchRecord(patch);
  } else {
    await patchRecord(patch, dailyRecordWrite.signedRevision(record));
  }
  return true;
};
