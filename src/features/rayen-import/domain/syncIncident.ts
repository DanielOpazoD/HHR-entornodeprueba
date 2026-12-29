import { BEDS } from '@/constants/beds';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';
import type {
  SyncIncidentCode,
  SyncIncidentDraft,
  SyncIncidentOutcome,
  SyncIncidentPatient,
  SyncIncidentPatientRole,
} from '@/types/domain/syncIncident';
import type { CensusImportDiff, ConflictEntry } from '../contracts/censusImportDiff';
import type { RayenEncounter } from '../contracts/rayenSnapshot';
import type { SkippedOp } from './applyCensusImportDiff';

const BED_TYPE_BY_ID = new Map(BEDS.map(bed => [bed.id, String(bed.type)]));
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const truncateOrNull = (value: string | null | undefined, maxLen: number): string | null => {
  const trimmed = String(value ?? '').trim();
  return trimmed ? trimmed.slice(0, maxLen) : null;
};

const isoDateOrNull = (value: string | null | undefined): string | null => {
  const trimmed = String(value ?? '')
    .trim()
    .slice(0, 10);
  return ISO_DATE_RE.test(trimmed) ? trimmed : null;
};

/** Dual 32-bit FNV-1a digest -> 16 lowercase hex chars, synchronous, deterministic, PHI-free. */
const fnv1a32 = (input: string, seed: number): string => {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
};

export const buildOpaqueSyncIncidentId = (
  parts: readonly (string | number | null | undefined)[]
): string => {
  const payload = parts.map(part => String(part ?? '')).join('|');
  const high = fnv1a32(payload, 0x811c9dc5);
  const low = fnv1a32(`hhr2:${payload}`, 0x9e3779b9);
  return `si_${high}${low}`;
};

export const resolveSyncIncidentBedType = (bedId: string | null | undefined): string | null => {
  if (!bedId) return null;
  if (bedId.startsWith('CMA_')) return 'CMA';
  const normalized = bedId.replace(/^C-/, '');
  return BED_TYPE_BY_ID.get(normalized) ?? null;
};

const patientSnapshot = (
  role: SyncIncidentPatientRole,
  patient: Partial<PatientData> | undefined
): SyncIncidentPatient | null => {
  if (!patient) return null;
  const clinicalEpisodeId = truncateOrNull(patient.clinicalEpisodeId, 100);
  const patientName = truncateOrNull(patient.patientName, 200);
  const rut = truncateOrNull(patient.rut, 64);
  const diagnosis = truncateOrNull(patient.pathology, 300);
  const admissionDate = isoDateOrNull(patient.admissionDate);
  if (!clinicalEpisodeId && !patientName && !rut) return null;
  return { role, clinicalEpisodeId, patientName, rut, diagnosis, admissionDate };
};

const encounterSnapshot = (
  role: SyncIncidentPatientRole,
  encounter: RayenEncounter | undefined,
  fallback?: { clinicalEpisodeId?: string; patientName?: string; rut?: string }
): SyncIncidentPatient | null => {
  const fullName = encounter
    ? [encounter.firstGivenName, encounter.firstFamilyName, encounter.secondFamilyName]
        .filter(Boolean)
        .join(' ')
    : '';
  const clinicalEpisodeId = truncateOrNull(
    encounter?.encounterId ?? fallback?.clinicalEpisodeId,
    100
  );
  const patientName = truncateOrNull(fullName || fallback?.patientName, 200);
  const rut = truncateOrNull(encounter?.run ?? fallback?.rut, 64);
  const diagnosis = truncateOrNull(encounter?.diagnosis, 300);
  const admissionDate = isoDateOrNull(encounter?.admissionDatetime);
  if (!clinicalEpisodeId && !patientName && !rut) return null;
  return { role, clinicalEpisodeId, patientName, rut, diagnosis, admissionDate };
};

export const classifySyncConflictCode = (conflict: ConflictEntry): SyncIncidentCode => {
  if (conflict.neonatalAssociationReview) return 'neonatal-association-review';
  switch (conflict.code) {
    case 'principal-bed-collision':
    case 'cma-physical-bed-collision':
      return 'principal-bed-collision';
    case 'occupied-local-bed':
      return 'occupied-local-bed';
    case 'unconfirmed-principal-bed':
      return /identidad|documento|rut|pasaporte|nombre/i.test(conflict.reason)
        ? 'identity-mismatch'
        : 'unconfirmed-principal-bed';
    case 'crib-conflict-blocks-discharge':
      return 'crib-conflict-blocks-discharge';
    case 'historical-reconstruction':
      return 'historical-reconstruction';
    case 'previous-census-continuity':
      return 'previous-census-continuity';
    case 'unverified-report-row':
    case 'episode-less-report-row':
    case 'report-predates-admission':
      return 'report-row-unverified';
    case 'historical-admission-evidence':
      return 'historical-discharge-unconfirmed';
    default:
      if (/identidad|documento|episodio/i.test(conflict.reason)) return 'identity-mismatch';
      if (conflict.scope === 'clinical-crib') return 'neonatal-association-review';
      return 'occupied-local-bed';
  }
};

const dedupePatients = (items: Array<SyncIncidentPatient | null>): SyncIncidentPatient[] => {
  const seen = new Set<string>();
  const unique: SyncIncidentPatient[] = [];
  for (const item of items) {
    if (!item) continue;
    const key = `${item.role}|${item.clinicalEpisodeId ?? ''}|${item.rut ?? ''}|${item.patientName ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
};

const splitIntoIncidentDocs = (
  base: Omit<SyncIncidentDraft, 'incidentId' | 'patients'>,
  patients: SyncIncidentPatient[],
  extraKey = ''
): SyncIncidentDraft[] => {
  if (patients.length <= 2) {
    return [
      {
        ...base,
        patients,
        incidentId: buildOpaqueSyncIncidentId([
          base.runId,
          base.censusDate,
          base.code,
          base.outcome,
          base.bedId,
          base.resolvesId,
          extraKey,
          ...patients.map(p => `${p.role}:${p.clinicalEpisodeId ?? ''}`),
        ]),
      },
    ];
  }
  const chunks: SyncIncidentDraft[] = [];
  for (let idx = 0; idx < patients.length; idx += 2) {
    const slice = patients.slice(idx, idx + 2);
    chunks.push({
      ...base,
      patients: slice,
      incidentId: buildOpaqueSyncIncidentId([
        base.runId,
        base.censusDate,
        base.code,
        base.outcome,
        base.bedId,
        base.resolvesId,
        extraKey,
        `chunk:${idx}`,
        ...slice.map(p => `${p.role}:${p.clinicalEpisodeId ?? ''}`),
      ]),
    });
  }
  return chunks;
};

const patientsForConflict = (
  conflict: ConflictEntry,
  record: DailyRecord
): SyncIncidentPatient[] => {
  const bed = conflict.bedId ? record.beds?.[conflict.bedId] : undefined;
  const currentOccupant = patientSnapshot('current', bed?.patientName?.trim() ? bed : undefined);
  const currentCrib = patientSnapshot(
    'crib',
    bed?.clinicalCrib?.patientName?.trim() ? bed.clinicalCrib : undefined
  );
  const incomingRole: SyncIncidentPatientRole =
    conflict.scope === 'clinical-crib' ? 'crib' : 'incoming';
  const incomingFromBlocked = conflict.blockedAdmission?.patient
    ? patientSnapshot(incomingRole, conflict.blockedAdmission.patient)
    : null;
  const incoming =
    incomingFromBlocked ??
    encounterSnapshot(incomingRole, conflict.source, {
      clinicalEpisodeId: conflict.clinicalEpisodeId,
      patientName: conflict.patientName,
      rut: conflict.rut,
    });
  // Prioritize the two most clinically informative participants when a bed has current + incoming.
  const ordered =
    conflict.scope === 'clinical-crib'
      ? [currentCrib, incoming, currentOccupant]
      : [currentOccupant, incoming, currentCrib];
  return dedupePatients(ordered);
};

/**
 * Builds append-only documentary incident drafts from all structural conflicts in a diff,
 * capturing full patient context BEFORE rayenSyncHistory truncates at 8 runs / 12 issues.
 */
export const buildSyncIncidentsFromDiff = ({
  runId,
  record,
  diff,
  outcome = 'blocked',
}: {
  runId: string;
  record: DailyRecord | null | undefined;
  diff: CensusImportDiff | null | undefined;
  outcome?: SyncIncidentOutcome;
}): SyncIncidentDraft[] => {
  if (
    !runId?.trim() ||
    !record?.date ||
    !ISO_DATE_RE.test(record.date) ||
    !diff?.conflicts?.length
  ) {
    return [];
  }
  const drafts: SyncIncidentDraft[] = [];
  const seenIds = new Set<string>();
  const push = (docs: SyncIncidentDraft[]) => {
    for (const doc of docs) {
      if (seenIds.has(doc.incidentId)) continue;
      seenIds.add(doc.incidentId);
      drafts.push(doc);
    }
  };

  // Group multi-claimant principal-bed-collisions on the same bed so both competing patients
  // appear together in a single documentary incident (max 2 per doc, linked by runId if >2).
  const collisionsByBed = new Map<string, ConflictEntry[]>();
  const otherConflicts: ConflictEntry[] = [];
  for (const conflict of diff.conflicts) {
    if (
      (conflict.code === 'principal-bed-collision' ||
        conflict.code === 'cma-physical-bed-collision') &&
      conflict.bedId
    ) {
      const list = collisionsByBed.get(conflict.bedId) ?? [];
      list.push(conflict);
      collisionsByBed.set(conflict.bedId, list);
    } else {
      otherConflicts.push(conflict);
    }
  }

  for (const [bedId, group] of collisionsByBed) {
    const bed = record.beds?.[bedId];
    const currentOccupant = patientSnapshot('current', bed?.patientName?.trim() ? bed : undefined);
    const claimants = group.map(entry =>
      entry.blockedAdmission?.patient
        ? patientSnapshot('incoming', entry.blockedAdmission.patient)
        : encounterSnapshot('incoming', entry.source, {
            clinicalEpisodeId: entry.clinicalEpisodeId,
            patientName: entry.patientName,
            rut: entry.rut,
          })
    );
    const patients = dedupePatients([currentOccupant, ...claimants]);
    push(
      splitIntoIncidentDocs(
        {
          runId: runId.slice(0, 100),
          censusDate: record.date,
          code: 'principal-bed-collision',
          outcome,
          bedId: truncateOrNull(bedId, 40),
          bedType: resolveSyncIncidentBedType(bedId),
          resolvesId: null,
        },
        patients
      )
    );
  }

  otherConflicts.forEach((conflict, index) => {
    const code = classifySyncConflictCode(conflict);
    const bedId = truncateOrNull(conflict.bedId, 40);
    const patients = patientsForConflict(conflict, record);
    push(
      splitIntoIncidentDocs(
        {
          runId: runId.slice(0, 100),
          censusDate: record.date,
          code,
          outcome,
          bedId,
          bedType: resolveSyncIncidentBedType(bedId),
          resolvesId: null,
        },
        patients,
        `c:${index}`
      )
    );
  });

  return drafts;
};

const patientsForSkippedOp = (
  item: SkippedOp,
  record: DailyRecord,
  diff: CensusImportDiff | null | undefined
): SyncIncidentPatient[] => {
  const bed = item.bedId ? record.beds?.[item.bedId] : undefined;
  const currentOccupant = patientSnapshot('current', bed?.patientName?.trim() ? bed : undefined);
  const currentCrib = patientSnapshot(
    'crib',
    bed?.clinicalCrib?.patientName?.trim() ? bed.clinicalCrib : undefined
  );
  const affected: Array<SyncIncidentPatient | null> = [];

  if (item.kind === 'admission') {
    const match = (diff?.admissions ?? []).find(entry => entry.bedId === item.bedId);
    if (match) {
      affected.push(
        patientSnapshot('incoming', match.patient) ?? encounterSnapshot('incoming', match.source)
      );
    }
  } else if (item.kind === 'move') {
    const match = (diff?.moves ?? []).find(
      entry => entry.toBedId === item.bedId || entry.fromBedId === item.bedId
    );
    if (match) {
      const sourceBed = record.beds?.[match.fromBedId];
      affected.push(
        encounterSnapshot('incoming', match.source, {
          patientName: match.patientName,
          rut: match.rut,
        }) ?? patientSnapshot('incoming', sourceBed?.patientName?.trim() ? sourceBed : undefined)
      );
    }
  } else if (item.kind === 'update') {
    const match = (diff?.updates ?? []).find(entry => entry.bedId === item.bedId);
    if (match) {
      affected.push(
        patientSnapshot('incoming', match.patient) ??
          encounterSnapshot('incoming', match.source, {
            patientName: match.patientName,
            rut: match.rut,
          })
      );
    }
  } else if (item.kind === 'discharge') {
    const match = (diff?.discharges ?? []).find(entry => entry.bedId === item.bedId);
    if (match) {
      affected.push(
        encounterSnapshot('current', match.source, {
          clinicalEpisodeId: match.encounterId,
          patientName: match.patientName,
          rut: match.rut,
        })
      );
    }
  } else if (item.kind === 'bed-collision') {
    for (const conflict of (diff?.conflicts ?? []).filter(c => c.bedId === item.bedId)) {
      affected.push(
        conflict.blockedAdmission?.patient
          ? patientSnapshot('incoming', conflict.blockedAdmission.patient)
          : encounterSnapshot('incoming', conflict.source, {
              clinicalEpisodeId: conflict.clinicalEpisodeId,
              patientName: conflict.patientName,
              rut: conflict.rut,
            })
      );
    }
  }

  return dedupePatients([currentOccupant, ...affected, currentCrib]);
};

const normalizeDocKey = (value: string | null | undefined): string =>
  String(value ?? '')
    .replace(/[.\-\s]/g, '')
    .toUpperCase();

const matchesSubjectIdentity = (
  candidate: Partial<PatientData> | undefined,
  clinicalEpisodeId?: string | null,
  rut?: string | null
): boolean => {
  if (!candidate?.patientName?.trim()) return false;
  const targetEp = String(clinicalEpisodeId ?? '').trim();
  const candEp = String(candidate.clinicalEpisodeId ?? '').trim();
  if (targetEp && candEp) return targetEp === candEp;
  const targetRut = normalizeDocKey(rut);
  const candRut = normalizeDocKey(candidate.rut);
  if (targetRut && candRut) return targetRut === candRut;
  return false;
};

const findMatchingPatientInRecord = (
  record: DailyRecord,
  target: {
    bedId?: string | null;
    kind?: 'principal' | 'clinical-crib';
    clinicalEpisodeId?: string | null;
    rut?: string | null;
  }
): Partial<PatientData> | undefined => {
  if (!target.clinicalEpisodeId && !target.rut) return undefined;
  const preferredBed = target.bedId ? record.beds?.[target.bedId] : undefined;
  const preferred = target.kind === 'clinical-crib' ? preferredBed?.clinicalCrib : preferredBed;
  if (matchesSubjectIdentity(preferred, target.clinicalEpisodeId, target.rut)) {
    return preferred;
  }
  for (const bed of Object.values(record.beds ?? {})) {
    if (matchesSubjectIdentity(bed, target.clinicalEpisodeId, target.rut)) return bed;
    if (matchesSubjectIdentity(bed?.clinicalCrib, target.clinicalEpisodeId, target.rut)) {
      return bed.clinicalCrib;
    }
  }
  return undefined;
};

/** Builds documentary drafts for skipped operations or unconfirmed/omitted historical follow-ups. */
export const buildSyncIncidentsFromCommitOutcome = ({
  runId,
  record,
  diff,
  skipped,
  hasHistoricalFollowUp,
}: {
  runId: string;
  record: DailyRecord | null | undefined;
  diff: CensusImportDiff | null | undefined;
  skipped: readonly SkippedOp[] | null | undefined;
  hasHistoricalFollowUp: boolean;
}): SyncIncidentDraft[] => {
  if (!runId?.trim() || !record?.date || !ISO_DATE_RE.test(record.date)) return [];
  const drafts = buildSyncIncidentsFromDiff({ runId, record, diff, outcome: 'partial' });
  const seenIds = new Set(drafts.map(d => d.incidentId));
  const push = (docs: SyncIncidentDraft[]) => {
    for (const doc of docs) {
      if (seenIds.has(doc.incidentId)) continue;
      seenIds.add(doc.incidentId);
      drafts.push(doc);
    }
  };

  (skipped ?? []).forEach((item, index) => {
    const bedId = truncateOrNull(item.bedId, 40);
    const patients = patientsForSkippedOp(item, record, diff);
    push(
      splitIntoIncidentDocs(
        {
          runId: runId.slice(0, 100),
          censusDate: record.date,
          code: 'sync-skipped-operation',
          outcome: 'partial',
          bedId,
          bedType: resolveSyncIncidentBedType(bedId),
          resolvesId: null,
        },
        patients,
        `skip:${item.kind}:${index}`
      )
    );
  });

  if (hasHistoricalFollowUp) {
    const historicalDischarges = (diff?.discharges ?? []).filter(entry =>
      Boolean(entry.correctedDay && entry.correctedDay < record.date)
    );
    const previousDayEdits = (diff?.previousDayEdits ?? []).filter(
      edit => !edit.automaticNightAdmission
    );
    let recordedAnyHistorical = false;

    historicalDischarges.forEach((entry, index) => {
      recordedAnyHistorical = true;
      const matchedBedPatient = findMatchingPatientInRecord(record, {
        bedId: entry.bedId,
        kind: 'principal',
        clinicalEpisodeId: entry.encounterId ?? entry.expectedOccupant?.clinicalEpisodeId,
        rut: entry.rut || entry.expectedOccupant?.rut,
      });
      const associatedCrib = entry.associatedClinicalCrib
        ? ({
            role: 'crib',
            clinicalEpisodeId: truncateOrNull(entry.associatedClinicalCrib.clinicalEpisodeId, 100),
            patientName: truncateOrNull(entry.associatedClinicalCrib.patientName, 200),
            rut: truncateOrNull(entry.associatedClinicalCrib.rut, 64),
            diagnosis: null,
            admissionDate: null,
          } satisfies SyncIncidentPatient)
        : null;
      const patients = dedupePatients([
        patientSnapshot('current', matchedBedPatient) ?? {
          role: 'current',
          clinicalEpisodeId: truncateOrNull(
            entry.encounterId ?? entry.expectedOccupant?.clinicalEpisodeId,
            100
          ),
          patientName: truncateOrNull(entry.patientName, 200),
          rut: truncateOrNull(entry.rut || entry.expectedOccupant?.rut, 64),
          diagnosis: truncateOrNull(entry.source?.diagnosis, 300),
          admissionDate: isoDateOrNull(
            entry.expectedOccupant?.admissionDate ?? entry.source?.admissionDatetime
          ),
        },
        associatedCrib,
      ]);
      push(
        splitIntoIncidentDocs(
          {
            runId: runId.slice(0, 100),
            censusDate: record.date,
            code: 'historical-discharge-unconfirmed',
            outcome: 'partial',
            bedId: truncateOrNull(entry.bedId, 40),
            bedType: resolveSyncIncidentBedType(entry.bedId),
            resolvesId: null,
          },
          patients,
          `hist:${index}`
        )
      );
    });

    const editsToRecord = previousDayEdits.filter(
      edit =>
        edit.reason === 'admission-night-shift-correction' || historicalDischarges.length === 0
    );

    if (editsToRecord.length > 0) {
      editsToRecord.forEach((edit, editIndex) => {
        const subjects = edit.admissionSubjects ?? [];
        if (subjects.length > 0) {
          subjects.forEach((subject, subjectIndex) => {
            recordedAnyHistorical = true;
            const role: SyncIncidentPatientRole =
              subject.kind === 'clinical-crib' ? 'crib' : 'incoming';
            const matched = findMatchingPatientInRecord(record, {
              bedId: subject.bedId,
              kind: subject.kind,
              clinicalEpisodeId: subject.clinicalEpisodeId,
              rut: subject.rut,
            });
            const patient = patientSnapshot(role, matched) ?? {
              role,
              clinicalEpisodeId: truncateOrNull(subject.clinicalEpisodeId, 100),
              patientName: truncateOrNull(edit.patientNames[subjectIndex], 200),
              rut: truncateOrNull(subject.rut, 64),
              diagnosis: null,
              admissionDate: isoDateOrNull(edit.day),
            };
            push(
              splitIntoIncidentDocs(
                {
                  runId: runId.slice(0, 100),
                  censusDate: record.date,
                  code: 'historical-discharge-unconfirmed',
                  outcome: 'partial',
                  bedId: truncateOrNull(subject.bedId, 40),
                  bedType: resolveSyncIncidentBedType(subject.bedId),
                  resolvesId: null,
                },
                [patient],
                `hist-edit:${editIndex}:${subjectIndex}`
              )
            );
          });
        } else {
          recordedAnyHistorical = true;
          const patients: SyncIncidentPatient[] = edit.patientNames.filter(Boolean).map(name => ({
            role: 'current',
            clinicalEpisodeId: null,
            patientName: truncateOrNull(name, 200),
            rut: null,
            diagnosis: null,
            admissionDate: isoDateOrNull(edit.day),
          }));
          push(
            splitIntoIncidentDocs(
              {
                runId: runId.slice(0, 100),
                censusDate: record.date,
                code: 'historical-discharge-unconfirmed',
                outcome: 'partial',
                bedId: null,
                bedType: null,
                resolvesId: null,
              },
              patients,
              `hist-edit:${edit.day}:${editIndex}`
            )
          );
        }
      });
    }

    if (!recordedAnyHistorical) {
      push(
        splitIntoIncidentDocs(
          {
            runId: runId.slice(0, 100),
            censusDate: record.date,
            code: 'historical-discharge-unconfirmed',
            outcome: 'partial',
            bedId: null,
            bedType: null,
            resolvesId: null,
          },
          [],
          'hist:summary'
        )
      );
    }
  }

  return drafts;
};

/** Builds a documentary incident when structural persistence stops without committing. */
export const buildSyncApplyFailureIncident = ({
  runId,
  censusDate,
  bedId = null,
}: {
  runId: string;
  censusDate: string;
  bedId?: string | null;
}): SyncIncidentDraft | null => {
  if (!runId.trim() || !ISO_DATE_RE.test(censusDate)) return null;
  const safeBedId = truncateOrNull(bedId, 40);
  return {
    incidentId: buildOpaqueSyncIncidentId([
      runId,
      censusDate,
      'sync-apply-failed',
      'blocked',
      safeBedId,
    ]),
    runId: runId.slice(0, 100),
    censusDate,
    code: 'sync-apply-failed',
    outcome: 'blocked',
    bedId: safeBedId,
    bedType: resolveSyncIncidentBedType(safeBedId),
    patients: [],
    resolvesId: null,
  };
};

/** Builds an append-only resolution record linked to a previous incident without mutating it. */
export const buildSyncIncidentResolution = ({
  runId,
  priorIncident,
}: {
  runId: string;
  priorIncident: Pick<
    SyncIncidentDraft,
    'incidentId' | 'censusDate' | 'bedId' | 'bedType' | 'patients'
  >;
}): SyncIncidentDraft => ({
  incidentId: buildOpaqueSyncIncidentId([
    runId,
    priorIncident.censusDate,
    'sync-conflict-resolved',
    'resolved',
    priorIncident.bedId,
    priorIncident.incidentId,
  ]),
  runId: runId.slice(0, 100),
  censusDate: priorIncident.censusDate,
  code: 'sync-conflict-resolved',
  outcome: 'resolved',
  bedId: priorIncident.bedId,
  bedType: priorIncident.bedType,
  patients: priorIncident.patients.slice(0, 2),
  resolvesId: priorIncident.incidentId,
});

const MAX_REMEMBERED_DATES = 10;
const MAX_OPEN_INCIDENTS_PER_DATE = 64;
const openIncidentsByDate = new Map<string, Map<string, SyncIncidentDraft>>();

const openIncidentSlotKey = (draft: SyncIncidentDraft): string =>
  `${draft.bedId ?? ''}|${draft.code}`;

/**
 * Remembers unresolved incidents keyed by censusDate (not only runId) so a conflict that survives
 * one run and is resolved in a later run still emits a `'resolved'` entry linked to the original
 * incidentId.
 */
export const rememberPreviewSyncIncidents = (drafts: readonly SyncIncidentDraft[]): void => {
  for (const draft of drafts) {
    if (draft.outcome === 'resolved' || !ISO_DATE_RE.test(draft.censusDate)) continue;
    let bySlot = openIncidentsByDate.get(draft.censusDate);
    if (!bySlot) {
      bySlot = new Map<string, SyncIncidentDraft>();
      openIncidentsByDate.set(draft.censusDate, bySlot);
    } else {
      openIncidentsByDate.delete(draft.censusDate);
      openIncidentsByDate.set(draft.censusDate, bySlot);
    }
    const slot = openIncidentSlotKey(draft);
    if (!bySlot.has(slot) && bySlot.size < MAX_OPEN_INCIDENTS_PER_DATE) {
      bySlot.set(slot, draft);
    }
  }
  while (openIncidentsByDate.size > MAX_REMEMBERED_DATES) {
    const oldestDate = openIncidentsByDate.keys().next().value;
    if (oldestDate === undefined) break;
    openIncidentsByDate.delete(oldestDate);
  }
};

export const clearPreviewSyncIncidents = (censusDate?: string): void => {
  if (censusDate === undefined) {
    openIncidentsByDate.clear();
    return;
  }
  openIncidentsByDate.delete(censusDate);
};

const isPriorIncidentStillUnresolved = (
  prior: SyncIncidentDraft,
  remainingConflicts: readonly ConflictEntry[],
  skipped: readonly SkippedOp[],
  hasHistoricalFollowUp: boolean
): boolean => {
  if (prior.code === 'historical-discharge-unconfirmed' && hasHistoricalFollowUp) {
    return true;
  }
  if (prior.bedId) {
    if (skipped.some(item => item.bedId === prior.bedId)) return true;
    return remainingConflicts.some(conflict => conflict.bedId === prior.bedId);
  }
  return remainingConflicts.some(conflict => classifySyncConflictCode(conflict) === prior.code);
};

/**
 * Checks open incidents remembered for `censusDate`: removes only those no longer present in
 * `remainingConflicts`/`skipped`/historical follow-ups and emits append-only `'resolved'` drafts
 * linked to each original incidentId, while keeping still-unresolved incidents open for later runs.
 */
export const consumeResolvedSyncIncidents = ({
  runId,
  censusDate,
  remainingConflicts,
  skipped,
  hasHistoricalFollowUp,
}: {
  runId: string;
  censusDate: string;
  remainingConflicts: readonly ConflictEntry[];
  skipped: readonly SkippedOp[];
  hasHistoricalFollowUp: boolean;
}): SyncIncidentDraft[] => {
  const bySlot = openIncidentsByDate.get(censusDate);
  if (!bySlot || bySlot.size === 0) return [];
  const resolutions: SyncIncidentDraft[] = [];
  for (const [slot, prior] of [...bySlot.entries()]) {
    if (
      !isPriorIncidentStillUnresolved(prior, remainingConflicts, skipped, hasHistoricalFollowUp)
    ) {
      resolutions.push(buildSyncIncidentResolution({ runId, priorIncident: prior }));
      bySlot.delete(slot);
    }
  }
  if (bySlot.size === 0) {
    openIncidentsByDate.delete(censusDate);
  }
  return resolutions;
};
