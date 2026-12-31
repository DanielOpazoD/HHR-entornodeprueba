import {
  MOVEMENT_FIELDS,
  isMovementField,
} from '@/domain/movements/movementReclassificationConcurrencyPolicy';
import type { DailyRecordCudyrExportState } from '@/types/domain/dailyRecordSlices';
import type { PatientData } from '@/types/domain/patient';
import type { CudyrHistoryObservation } from '@/types/domain/cudyrHistory';
import type { CudyrCaptureReceipt } from '@/types/domain/cudyrCapture';
import type { CudyrReportMovement } from '@/types/domain/cudyrReport';
import type { CudyrExclusionTarget } from '@/types/domain/cudyrExclusion';
import { cudyrFullNameKey } from '@/domain/cudyr/cudyrSourceIdentity';
import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { documentIdentityKey } from '@/utils/rutUtils';
import { isCalendarDate } from '@/utils/clinicalDateUtils';
import {
  cudyrModality,
  cudyrStatisticalGroup,
  type CudyrPlacement,
} from '@/domain/cudyr/cudyrStatisticalContext';

type Context = CudyrHistoryObservation['captureContexts'][number];
type ReportPatient = Omit<Partial<PatientData>, 'documentType' | 'specialty' | 'bedMode'> & {
  documentType?: string;
  specialty?: string;
  bedMode?: string;
};
export interface CudyrReportFact {
  date: string;
  authorityDate: string;
  key: string;
  patient: ReportPatient;
  placement: CudyrPlacement;
  identitySource: string;
  identitySourceDate: string;
  contextIsDaily: boolean;
  movement?: CudyrReportMovement;
  archivedEpicrisis?: Pick<
    Context,
    'medicalEpicrisisStatus' | 'nursingEpicrisisStatus' | 'epicrisisRegisteredAt'
  >;
}
export const episodeKey = (date: string, episode: string | undefined, fallback: string) =>
  `${date}:${episode ? 'episode:' + episode : 'legacy:' + fallback}`;

export const cudyrTypedIdentity = (
  patient: Pick<ReportPatient, 'rut' | 'documentType' | 'patientName'>
) => {
  if (!/\d/.test(patient.rut || '')) return '';
  const document = documentIdentityKey(
    patient.rut,
    patient.documentType === 'Pasaporte' ? 'Pasaporte' : undefined
  );
  const name = cudyrFullNameKey(patient.patientName || '');
  return document && name ? JSON.stringify([document, name]) : '';
};

const censusSlot = ({ date, placement }: CudyrReportFact) =>
  (placement.section === 'census' || placement.section === 'crib') && placement.bedId
    ? JSON.stringify([date, placement.section, placement.bedId])
    : '';

/** ID-02: join a legacy bed to a same-day archive only with an exact person and admission.
 * The identifier is derived for the report; the saved census is not modified. */
export const reconcileCudyrLegacyCensusFacts = (
  facts: CudyrReportFact[],
  archived: CudyrReportFact[]
): CudyrReportFact[] => {
  if (!facts.some(fact => !resolveAccreditedClinicalEpisodeId(fact.patient) && censusSlot(fact)))
    return facts;
  const bySlot = new Map<string, CudyrReportFact[]>();
  for (const fact of archived) {
    const slot = censusSlot(fact);
    if (!slot || !fact.contextIsDaily || !resolveAccreditedClinicalEpisodeId(fact.patient))
      continue;
    const contexts = bySlot.get(slot) || [];
    contexts.push(fact);
    bySlot.set(slot, contexts);
  }
  return facts.map(fact => {
    const patient = fact.patient;
    if (resolveAccreditedClinicalEpisodeId(patient)) return fact;
    const contexts = bySlot.get(censusSlot(fact));
    const identity = cudyrTypedIdentity(patient);
    if (
      !contexts ||
      !identity ||
      !isCalendarDate(patient.admissionDate || '') ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(patient.admissionTime || '')
    )
      return fact;
    const episodes = new Set(
      contexts
        .filter(
          ({ patient: archivedPatient }) =>
            cudyrTypedIdentity(archivedPatient) === identity &&
            archivedPatient.admissionDate === patient.admissionDate &&
            archivedPatient.admissionTime === patient.admissionTime
        )
        .map(({ patient: archivedPatient }) => archivedPatient.clinicalEpisodeId)
    );
    const [episode] = episodes;
    if (!episode || episodes.size !== 1) return fact;
    return {
      ...fact,
      key: episodeKey(fact.date, episode, ''),
      patient: { ...patient, clinicalEpisodeId: episode },
    };
  });
};
/** The stored discharge id behind a row built from one discharge without episode, else ''.
 * Read from the row key itself: never inferred from name or document. */
export const cudyrEpisodelessDischargeId = (row: {
  date: string;
  key: string;
  clinicalEpisodeId: string;
}) => {
  const prefix = episodeKey(row.date, undefined, 'discharges:');
  return !row.clinicalEpisodeId && row.key.startsWith(prefix) ? row.key.slice(prefix.length) : '';
};

export const cudyrDailyExclusionTarget = (
  row: Parameters<typeof cudyrEpisodelessDischargeId>[0] & {
    episodeInDailyCensus?: boolean;
  }
): CudyrExclusionTarget | null => {
  if (row.clinicalEpisodeId && row.episodeInDailyCensus !== false)
    return { clinicalEpisodeId: row.clinicalEpisodeId };
  const dischargeId = cudyrEpisodelessDischargeId(row);
  return dischargeId ? { dischargeId } : null;
};

const isDocumentaryOnlyContext = (contextSource: string | undefined): boolean =>
  contextSource === 'eloisa_monthly_report' || contextSource === 'verified_documentary_context';

const isValidAuthorityAdmissionDate = (value: string | undefined): boolean =>
  Boolean(value && isCalendarDate(value) && value >= '1900-01-01');

/**
 * Indexes `(authorityDate, accreditedClinicalEpisodeId)` pairs backed by authoritative dailyRecords
 * with an unambiguous valid admission date (matching `saveDischargeCorrection` on the server).
 * Computed BEFORE range slicing so cross-day authority validity is preserved accurately and never
 * fails open when `authorityDate` lies outside a month-to-date slice.
 */
export const collectValidDischargeAuthorities = (
  dailyFacts: readonly CudyrReportFact[]
): Set<string> => {
  const byAuthority = new Map<string, Set<string>>();
  for (const fact of dailyFacts) {
    const accreditedId = resolveAccreditedClinicalEpisodeId(fact.patient);
    if (!accreditedId || !isCalendarDate(fact.date) || fact.date < '1900-01-01') continue;
    const key = `${fact.date}:${accreditedId}`;
    let dates = byAuthority.get(key);
    if (!dates) {
      dates = new Set<string>();
      byAuthority.set(key, dates);
    }
    if (fact.patient.admissionDate) dates.add(fact.patient.admissionDate);
  }
  const valid = new Set<string>();
  for (const [key, dates] of byAuthority) {
    if (dates.size === 1) {
      const [onlyDate] = dates;
      if (isValidAuthorityAdmissionDate(onlyDate)) valid.add(key);
    }
  }
  return valid;
};

/**
 * True when `row` carries an accredited clinical episode backed by an authoritative HHR daily
 * census on `row.authorityDate` with unambiguous admission chronology (matching
 * `saveDischargeCorrection` on the server). Rejects derived `legacy_ep_*` hashes, documentary-only
 * rows, missing/conflicting admission dates, and archived rows absent from authoritative census.
 * Fails closed when cross-day authority evidence was not proven.
 */
export const canCorrectCudyrRowDischarge = (
  row: {
    clinicalEpisodeId: string;
    date: string;
    authorityDate: string;
    admissionDate: string;
    admissionEvidenceConflict?: boolean;
    episodeInDailyCensus?: boolean;
    dischargeCorrectionEligible?: boolean;
    contextSource: string;
  },
  context?: {
    allRows?: ReadonlyArray<{
      clinicalEpisodeId: string;
      date: string;
      admissionDate?: string;
      admissionEvidenceConflict?: boolean;
      episodeInDailyCensus?: boolean;
      dischargeCorrectionEligible?: boolean;
      contextSource?: string;
    }>;
    coverage?: ReadonlyArray<{
      date: string;
      state: string;
    }>;
  }
): boolean => {
  const accreditedId = resolveAccreditedClinicalEpisodeId(row);
  if (!accreditedId || !isCalendarDate(row.authorityDate) || row.authorityDate < '1900-01-01') {
    return false;
  }
  if (isDocumentaryOnlyContext(row.contextSource)) return false;
  if (row.dischargeCorrectionEligible === false) return false;
  const authorityCoverage = context?.coverage?.find(day => day.date === row.authorityDate);
  if (authorityCoverage && authorityCoverage.state !== 'disponible') return false;

  if (row.authorityDate === row.date) {
    return (
      row.episodeInDailyCensus === true &&
      isValidAuthorityAdmissionDate(row.admissionDate) &&
      !row.admissionEvidenceConflict
    );
  }

  // Cross-day reference (`row.authorityDate !== row.date`): verify the authoritative day's row
  // when present in `allRows`.
  const authorityCandidates = context?.allRows?.filter(
    candidate =>
      candidate.date === row.authorityDate &&
      resolveAccreditedClinicalEpisodeId(candidate) === accreditedId
  );
  if (authorityCandidates?.length) {
    return authorityCandidates.some(
      candidate =>
        candidate.episodeInDailyCensus === true &&
        candidate.dischargeCorrectionEligible !== false &&
        !isDocumentaryOnlyContext(candidate.contextSource) &&
        isValidAuthorityAdmissionDate(candidate.admissionDate) &&
        !candidate.admissionEvidenceConflict
    );
  }

  // If authorityDate was loaded into this dataset and did not yield an authoritative census row,
  // the server will reject with failed-precondition.
  if (authorityCoverage?.state === 'disponible') return false;
  if (context?.allRows?.some(candidate => candidate.date === row.authorityDate)) return false;

  // authorityDate was sliced out (e.g. month-to-date prefix): allow ONLY when `buildCudyrReport`
  // already proved authority against `dailyRecords[authorityDate]` before slicing (fail closed).
  return row.dischargeCorrectionEligible === true;
};
const epicrisis = (patient: Pick<ReportPatient, 'dischargeVerification' | 'clinicalEpisodeId'>) => {
  const verification = patient.dischargeVerification;
  return verification?.encounterId === patient.clinicalEpisodeId ? verification : undefined;
};
/** A daily hospital bed is distinct from the episode's retained admission-location text.
 * This only normalizes HHR census contexts; authoritative Eloísa intervals are resolved separately.
 */
const dailyCensusPlacement = (placement: CudyrPlacement): CudyrPlacement => {
  const currentBed = { ...placement, location: undefined };
  if (
    placement.section === 'census' &&
    cudyrStatisticalGroup(placement.bedId) !== 'sin_grupo' &&
    cudyrModality(placement) === 'uea' &&
    cudyrModality(currentBed) === 'hospitalizacion'
  )
    return currentBed;
  return placement;
};

export const collectCudyrDailyFacts = (record: DailyRecordCudyrExportState): CudyrReportFact[] => {
  const facts: CudyrReportFact[] = [];
  const add = (
    patient: Partial<PatientData> | undefined,
    placement: CudyrPlacement,
    id: string,
    movement?: CudyrReportMovement
  ) => {
    if (!patient || (!patient.patientName?.trim() && !patient.clinicalEpisodeId)) return;
    facts.push({
      date: record.date,
      authorityDate: record.date,
      key: episodeKey(record.date, patient.clinicalEpisodeId, id),
      patient,
      placement: dailyCensusPlacement(placement),
      identitySource: 'Censo HHR del día',
      identitySourceDate: record.date,
      contextIsDaily: true,
      movement,
    });
  };
  for (const [bedId, patient] of Object.entries(record.beds)) {
    add(patient, { ...patient, bedId, section: 'census' }, bedId);
    add(patient.clinicalCrib, { ...patient.clinicalCrib, bedId, section: 'crib' }, bedId + ':crib');
  }
  for (const section of MOVEMENT_FIELDS) {
    for (const movement of record[section] ?? []) {
      if (movement.deletedAt) continue;
      const episode = movement.clinicalEpisodeId || movement.originalData?.clinicalEpisodeId;
      const original =
        movement.originalData?.clinicalEpisodeId &&
        movement.originalData.clinicalEpisodeId !== episode
          ? undefined
          : movement.originalData;
      const patient: Partial<PatientData> = {
        ...original,
        clinicalEpisodeId: episode,
        patientName: movement.patientName,
        rut: movement.rut,
        pathology: movement.diagnosis,
        bedName: movement.bedName,
        admissionDate:
          'admissionDate' in movement
            ? movement.admissionDate || original?.admissionDate
            : original?.admissionDate,
        specialty: movement.specialty || original?.specialty,
      };
      const bedId =
        ('bedId' in movement ? movement.bedId : movement.originalBedId) || original?.bedId || '';
      const placement: CudyrPlacement = {
        ...patient,
        bedId,
        section,
        isClinicalCrib: 'isNested' in movement && movement.isNested,
      };
      const verified = epicrisis(patient);
      add(patient, placement, section + ':' + movement.id, {
        clinicalEpisodeId: episode || '',
        censusDate: record.date,
        id: movement.id,
        section,
        bedId,
        bedName: movement.bedName,
        service: original?.location || '',
        modality: cudyrModality(placement),
        date: 'movementDate' in movement ? movement.movementDate || '' : '',
        time: 'time' in movement ? movement.time : movement.dischargeTime || '',
        recordedAt: movement.movementProvenance?.classifiedAt || '',
        source: movement.movementProvenance?.source || 'HHR · procedencia no documentada',
        lineageId: movement.movementProvenance?.lineageId || '',
        medicalEpicrisisStatus: verified?.medicalEpicrisis || '',
        nursingEpicrisisStatus: verified?.nursingEpicrisis || '',
        epicrisisRegisteredAt: verified?.registeredAt || '',
      });
    }
  }
  return facts;
};

/** Archived identity is labelled with its capture day; it is never presented as a past-day diagnosis. */
export const collectCudyrArchiveFacts = (
  observations: CudyrHistoryObservation[],
  captures: CudyrCaptureReceipt[]
): CudyrReportFact[] => {
  const facts: CudyrReportFact[] = [];
  const add = (
    date: string,
    authorityDate: string,
    id: string,
    episode: string,
    contexts: Context[]
  ) => {
    for (const context of contexts) {
      // An archived source event cannot establish a patient-day without its exact episode.
      // Raw versions/receipts remain in the dataset and workbook for review.
      if (!episode || context.clinicalEpisodeId !== episode) continue;
      const movement = isMovementField(context.section)
        ? {
            clinicalEpisodeId: context.clinicalEpisodeId,
            censusDate: authorityDate,
            id: context.movementId || id,
            section: context.section,
            bedId: context.bedId,
            bedName: context.bedName || '',
            service: context.location || '',
            modality: cudyrModality(context),
            date: context.movementDate || '',
            time: context.movementTime || '',
            recordedAt: context.movementRecordedAt || '',
            source: context.movementSource || '',
            lineageId: context.movementLineageId || '',
            medicalEpicrisisStatus: context.medicalEpicrisisStatus || '',
            nursingEpicrisisStatus: context.nursingEpicrisisStatus || '',
            epicrisisRegisteredAt: context.epicrisisRegisteredAt || '',
          }
        : undefined;
      facts.push({
        date,
        authorityDate,
        key: episodeKey(date, context.clinicalEpisodeId, id),
        patient: { ...context },
        archivedEpicrisis: context,
        placement: dailyCensusPlacement(context),
        identitySource: 'Archivo HHR de captura Eloísa',
        identitySourceDate: authorityDate,
        contextIsDaily: date === authorityDate,
        movement,
      });
    }
  };
  observations.forEach(item =>
    add(
      item.censusDate,
      item.captureCensusDate,
      item.id,
      item.evaluation.clinicalEpisodeId,
      item.captureContexts
    )
  );
  captures.forEach(item =>
    add(
      item.censusDate,
      item.censusDate,
      item.id,
      item.capture.clinicalEpisodeId,
      item.captureContexts
    )
  );
  return facts;
};

export const cudyrFactEpicrisis = epicrisis;

// Across days only an episode can link movements. Legacy rows stay on their original key.
export function indexCudyrMovements(
  facts: CudyrReportFact[],
  extraMovements: readonly CudyrReportMovement[] = []
) {
  const groups = new Map<string, Map<string, CudyrReportMovement>>();
  const group = (episode: string | undefined, key: string) =>
    episode ? 'episode:' + episode : key;
  for (const { patient, key, movement } of facts) {
    if (!movement) continue;
    const id = group(patient.clinicalEpisodeId, key);
    const own = groups.get(id) ?? new Map<string, CudyrReportMovement>();
    own.set(JSON.stringify(movement), movement);
    groups.set(id, own);
  }
  for (const movement of extraMovements) {
    if (!movement?.clinicalEpisodeId) continue;
    const id = 'episode:' + movement.clinicalEpisodeId;
    const own = groups.get(id) ?? new Map<string, CudyrReportMovement>();
    own.set(JSON.stringify(movement), movement);
    groups.set(id, own);
  }
  return (episode: string, key: string) =>
    Array.from(groups.get(group(episode, key))?.values() ?? []);
}
