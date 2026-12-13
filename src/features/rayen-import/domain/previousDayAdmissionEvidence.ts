import type { PatientData } from '@/types/domain/patient';

import type { PatientFlowReportResult } from '../bedTraceabilityResolver';
import type { AdmissionEntry, CensusImportDiff } from '../contracts/censusImportDiff';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { RayenCensusSnapshot, RayenEncounter } from '../contracts/rayenSnapshot';
import { assertPreviousCensusDate } from './rayenPlanningStop';
import { historicalEncounterFromLocal } from './historicalEncounterFromLocal';
import { isOccupied } from './applyCensusImportDiff';
import { clinicalAdmissionDay } from './censusDayPolicy';
import { isDischargedEncounter } from './censusReconciliationPredicates';
import {
  isPatientPreviousNightRollover,
  isPreviousNightRollover,
  patientAdmissionDay,
} from './previousDayAdmissionCorrections';
import { encounterWallClockInRapaNui } from '../mapping/encounterWallClock';
import {
  firstPatientFlowTimestamp,
  isPatientFlowTimelineEmpty,
  latestPatientFlowPlacement,
  patientRunFromFlowReport,
} from '../mapping/parsePatientFlow';
import { mapRayenBed } from '../mapping/bedMapping';
import { rayenToPatientData } from '../mapping/rayenToPatientData';
import { extractPdfTextFromBuffer } from '@/services/pdf/pdfTextExtractionRuntime';
import { resolveClinicalDayBounds } from '@/utils/clinicalDayScheduleUtils';
import { isSameDocumentBeforeLetterRule, normalizeRut } from '@/utils/rutUtils';

interface EvidenceDependencies {
  fetchReport: (encounterId: string) => Promise<PatientFlowReportResult>;
  extractText?: (buffer: ArrayBuffer) => Promise<string>;
  loadHistoricalRecord?: (day: string) => Promise<DailyRecord | null>;
  snapshot?: RayenCensusSnapshot;
  currentRecord?: DailyRecord;
  reference?: Date;
}

const decodePdfBase64 = (base64: string): ArrayBuffer => {
  const bytes = Uint8Array.from(atob(base64), character => character.charCodeAt(0));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
};

const secondsBefore = (localTimestamp: string, seconds: number): string => {
  const parsed = new Date(`${localTimestamp}Z`);
  if (Number.isNaN(parsed.getTime())) return localTimestamp;
  return new Date(parsed.getTime() - seconds * 1000).toISOString().slice(0, 19);
};

/** Eloísa stamps the admission and its first bed row separately, seconds apart in either order. */
const ADMISSION_FLOW_TOLERANCE_SECONDS = 60;

const candidateKey = (entry: AdmissionEntry): string =>
  entry.source?.encounterId?.trim() ||
  entry.patient.clinicalEpisodeId?.trim() ||
  `${normalizeRut(entry.patient.rut)}:${entry.bedId}`;

const principalSourceForUpdate = (
  source: RayenEncounter | undefined,
  parent: PatientData
): RayenEncounter | undefined => {
  const sameEpisode = Boolean(
    source?.encounterId &&
    parent.clinicalEpisodeId &&
    source.encounterId === parent.clinicalEpisodeId
  );
  const sameRun = Boolean(
    normalizeRut(source?.run) &&
    normalizeRut(parent.rut) &&
    normalizeRut(source?.run) === normalizeRut(parent.rut)
  );
  if (source && (sameEpisode || sameRun)) return source;
  if (
    parent.clinicalEpisodeId?.trim() &&
    parent.admissionDate?.trim() &&
    parent.admissionTime?.trim()
  ) {
    return historicalEncounterFromLocal(parent);
  }
  return undefined;
};

const candidatesFromCribUpdates = (diff: CensusImportDiff): AdmissionEntry[] =>
  diff.updates.flatMap(update => {
    const cribChange = update.changes.find(
      change =>
        change.field === 'clinicalCrib' &&
        !isOccupied(change.from as PatientData | undefined) &&
        isOccupied(change.to as PatientData | undefined)
    );
    const source = principalSourceForUpdate(update.source, update.patient);
    if (!cribChange || !source) return [];
    return [
      {
        bedId: update.bedId,
        isCma: false,
        patient: { ...update.patient, clinicalCrib: cribChange.to as PatientData },
        source,
      },
    ];
  });

const currentPrincipalFor = (
  record: DailyRecord | undefined,
  encounter: RayenEncounter
): PatientData | undefined =>
  Object.values(record?.beds ?? {}).find(patient => {
    if (!isOccupied(patient)) return false;
    if (encounter.encounterId && patient.clinicalEpisodeId) {
      return encounter.encounterId === patient.clinicalEpisodeId;
    }
    return (
      !!normalizeRut(encounter.run) && isSameDocumentBeforeLetterRule(encounter.run, patient.rut)
    );
  });

const historicalPrincipalFor = (
  record: DailyRecord | null | undefined,
  expected: PatientData,
  expectedEncounterId?: string
): { bedId: string; patient: PatientData } | undefined => {
  const exactEpisode = expectedEncounterId?.trim() || expected.clinicalEpisodeId?.trim();
  const match = Object.entries(record?.beds ?? {}).find(([, patient]) => {
    if (!isOccupied(patient)) return false;
    if (exactEpisode) return patient.clinicalEpisodeId?.trim() === exactEpisode;
    const expectedRut = normalizeRut(expected.rut);
    return Boolean(expectedRut) && normalizeRut(patient.rut) === expectedRut;
  });
  return match ? { bedId: match[0], patient: match[1] } : undefined;
};

const snapshotReference = (snapshot: RayenCensusSnapshot, reference?: Date): Date => {
  if (reference) return reference;
  const capturedAt = new Date(snapshot.capturedAt);
  return Number.isNaN(capturedAt.getTime()) ? new Date() : capturedAt;
};

const candidatesFromSnapshot = (
  diff: CensusImportDiff,
  censusDay: string,
  dependencies: EvidenceDependencies
): AdmissionEntry[] => {
  const snapshot = dependencies.snapshot;
  if (!snapshot) return [];
  const reference = snapshotReference(snapshot, dependencies.reference);
  return snapshot.encounters.flatMap(encounter => {
    if (isDischargedEncounter(encounter)) return [];
    const mapped = rayenToPatientData(encounter, reference);
    if (!mapped.bedId || mapped.isClinicalCrib) return [];
    const principalRut = normalizeRut(encounter.run);
    const activeCrib = (diff.activeClinicalCribs ?? []).find(
      crib =>
        crib.parentBedId === mapped.bedId &&
        (!normalizeRut(crib.principalRut) || normalizeRut(crib.principalRut) === principalRut)
    );
    const currentPrincipal = currentPrincipalFor(dependencies.currentRecord, encounter);
    const patient: PatientData = {
      ...(currentPrincipal ?? mapped.patient),
      bedId: mapped.bedId,
      clinicalCrib: activeCrib?.patient,
    };
    const candidate: AdmissionEntry = {
      bedId: mapped.bedId,
      patient,
      isCma: mapped.isCma,
      source: encounter,
    };
    const cribRollover = Boolean(
      patient.clinicalCrib && isPatientPreviousNightRollover(patient.clinicalCrib, censusDay)
    );
    return isPreviousNightRollover(candidate, censusDay) || cribRollover ? [candidate] : [];
  });
};

const supplementalCandidates = (
  diff: CensusImportDiff,
  censusDay: string,
  dependencies: EvidenceDependencies
): AdmissionEntry[] => {
  const seen = new Set(
    [...diff.admissions, ...(diff.previousDayAdmissionCandidates ?? [])].map(candidateKey)
  );
  return [
    ...candidatesFromCribUpdates(diff),
    ...candidatesFromSnapshot(diff, censusDay, dependencies),
  ].filter(candidate => {
    const key = candidateKey(candidate);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

interface VerificationResult {
  admission: AdmissionEntry;
  deferredHistoricalAdmissionBedId?: string;
}

const verifyCandidate = async (
  admission: AdmissionEntry,
  censusDay: string,
  dependencies: EvidenceDependencies,
  extractText: (buffer: ArrayBuffer) => Promise<string>
): Promise<VerificationResult> => {
  const source = admission.source;
  const cribRollover = Boolean(
    admission.patient.clinicalCrib &&
    isPatientPreviousNightRollover(admission.patient.clinicalCrib, censusDay)
  );
  const needsEvidence = isPreviousNightRollover(admission, censusDay) || cribRollover;
  if (!needsEvidence) return { admission };
  // Failure to prove the preceding-night placement must fail closed only for the optional
  // historical correction. The current-day encounter is still authoritative evidence for the
  // current census and keeps its original admission date/time. `verifiedBedPlacement` remaining
  // undefined is the gate that prevents `planPreviousDayAdmissionEdits` from writing D-1.
  const unverifiedAdmission: AdmissionEntry = source
    ? { ...admission, source: { ...source, verifiedBedPlacement: undefined } }
    : admission;
  const deferredResult: VerificationResult = {
    admission: unverifiedAdmission,
    deferredHistoricalAdmissionBedId: admission.bedId,
  };
  if (!source || !/^\d+$/.test(source.encounterId)) {
    return deferredResult;
  }
  const admissionStamp = encounterWallClockInRapaNui(source.admissionDatetime);
  const correctionDay = isPreviousNightRollover(admission, censusDay)
    ? clinicalAdmissionDay(source)
    : patientAdmissionDay(admission.patient.clinicalCrib as PatientData);
  if (!admissionStamp || !correctionDay) {
    return deferredResult;
  }
  const { nextDay, nightEnd } = resolveClinicalDayBounds(correctionDay);
  try {
    let historicalRecord: DailyRecord | null = null;
    try {
      historicalRecord = dependencies.loadHistoricalRecord
        ? await dependencies.loadHistoricalRecord(correctionDay)
        : null;
    } catch {
      // The official patient-flow report remains a valid fallback when local history is unavailable.
    }
    assertPreviousCensusDate(correctionDay, historicalRecord);
    const historicalPrincipal = historicalPrincipalFor(
      historicalRecord,
      admission.patient,
      source.encounterId
    );
    if (historicalPrincipal) {
      return {
        admission: {
          ...admission,
          source: {
            ...source,
            verifiedBedPlacement: {
              source: 'local-census-history',
              bedId: historicalPrincipal.bedId,
              changedAt: historicalRecord?.lastUpdated || `${correctionDay}T${nightEnd}:00`,
            },
          },
        },
      };
    }
    const report = await dependencies.fetchReport(source.encounterId);
    if (!report.base64 || report.error) {
      return deferredResult;
    }
    const text = await extractText(decodePdfBase64(report.base64));
    if (patientRunFromFlowReport(text) !== normalizeRut(source.run)) {
      return deferredResult;
    }
    const nightCutoff = secondsBefore(`${nextDay}T${nightEnd}:00`, 1);
    const placement = latestPatientFlowPlacement(text, {
      notBefore: secondsBefore(admissionStamp, ADMISSION_FLOW_TOLERANCE_SECONDS),
      notAfter: nightCutoff,
    });
    if (!placement) {
      const mappedAdmissionBed = mapRayenBed(source).bedId;
      if (isPatientFlowTimelineEmpty(text) && mappedAdmissionBed === admission.bedId) {
        return {
          admission: {
            ...admission,
            source: {
              ...source,
              verifiedBedPlacement: {
                source: 'ficha-admission-location',
                bedId: mappedAdmissionBed,
                changedAt: admissionStamp,
              },
            },
          },
        };
      }
      if ((firstPatientFlowTimestamp(text) ?? '') > nightCutoff) return deferredResult;
      return deferredResult;
    }
    if (!placement.bedId) return deferredResult;
    return {
      admission: {
        ...admission,
        source: {
          ...source,
          verifiedBedPlacement: {
            source: 'patient-flow-report',
            bedId: placement.bedId,
            changedAt: placement.changedAt,
          },
        },
      },
    };
  } catch {
    return deferredResult;
  }
};

export const verifyPreviousDayAdmissionPlacements = async (
  diff: CensusImportDiff,
  censusDay: string,
  dependencies: EvidenceDependencies
): Promise<CensusImportDiff> => {
  const extractText = dependencies.extractText ?? extractPdfTextFromBuffer;
  const historicalRecordCache = new Map<string, Promise<DailyRecord | null>>();
  const loadHistoricalRecord = dependencies.loadHistoricalRecord
    ? (day: string): Promise<DailyRecord | null> => {
        const cached = historicalRecordCache.get(day);
        if (cached) return cached;
        const pending = dependencies.loadHistoricalRecord?.(day) ?? Promise.resolve(null);
        historicalRecordCache.set(day, pending);
        return pending;
      }
    : undefined;
  const cachedDependencies = { ...dependencies, loadHistoricalRecord };
  const candidates = [
    ...diff.admissions,
    ...(diff.previousDayAdmissionCandidates ?? []),
    ...supplementalCandidates(diff, censusDay, dependencies),
  ];
  const results = await Promise.all(
    candidates.map(admission =>
      verifyCandidate(admission, censusDay, cachedDependencies, extractText)
    )
  );
  // Remove alerts generated by older planning passes. An unverified placement is represented by
  // the absence of `verifiedBedPlacement` plus non-blocking historical traceability, never as a
  // conflict in the current-day census.
  const conflicts = diff.conflicts.filter(
    conflict => conflict.code !== 'historical-admission-evidence'
  );
  const admissions = results.map(result => result.admission);
  const deferredHistoricalAdmissionBedIds = [
    ...new Set(
      results.flatMap(result =>
        result.deferredHistoricalAdmissionBedId ? [result.deferredHistoricalAdmissionBedId] : []
      )
    ),
  ];
  return {
    ...diff,
    admissions: admissions.slice(0, diff.admissions.length),
    previousDayAdmissionCandidates: admissions.slice(diff.admissions.length),
    deferredHistoricalAdmissionBedIds:
      deferredHistoricalAdmissionBedIds.length > 0 ? deferredHistoricalAdmissionBedIds : undefined,
    conflicts,
    summary: { ...diff.summary, conflicts: conflicts.length },
  };
};
