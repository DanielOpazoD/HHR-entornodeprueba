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

/** Builds documentary drafts for skipped operations or unconfirmed historical discharges. */
export const buildSyncIncidentsFromCommitOutcome = ({
  runId,
  record,
  diff,
  skipped,
  historicalRequiresFreshCapture,
}: {
  runId: string;
  record: DailyRecord | null | undefined;
  diff: CensusImportDiff | null | undefined;
  skipped: readonly SkippedOp[] | null | undefined;
  historicalRequiresFreshCapture: boolean;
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
    const bed = bedId ? record.beds?.[bedId] : undefined;
    const patients = dedupePatients([
      patientSnapshot('current', bed?.patientName?.trim() ? bed : undefined),
      patientSnapshot(
        'crib',
        bed?.clinicalCrib?.patientName?.trim() ? bed.clinicalCrib : undefined
      ),
    ]);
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

  if (historicalRequiresFreshCapture) {
    const historicalEntries = (diff?.discharges ?? []).filter(entry =>
      Boolean(entry.correctedDay && entry.correctedDay < record.date)
    );
    if (historicalEntries.length > 0) {
      historicalEntries.forEach((entry, index) => {
        const bed = record.beds?.[entry.bedId];
        const patients = dedupePatients([
          patientSnapshot('current', bed?.patientName?.trim() ? bed : undefined) ?? {
            role: 'current',
            clinicalEpisodeId: truncateOrNull(entry.encounterId, 100),
            patientName: truncateOrNull(entry.patientName, 200),
            rut: truncateOrNull(entry.rut, 64),
            diagnosis: null,
            admissionDate: isoDateOrNull(entry.expectedOccupant?.admissionDate),
          },
          patientSnapshot(
            'crib',
            bed?.clinicalCrib?.patientName?.trim() ? bed.clinicalCrib : undefined
          ),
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
    } else {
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

const MAX_REMEMBERED_PREVIEW_RUNS = 10;
const previewIncidentsByRun = new Map<string, SyncIncidentDraft[]>();

/** Remembers preview-stage incidents for one run so resolved items can append linked resolution docs. */
export const rememberPreviewSyncIncidents = (
  runId: string,
  drafts: readonly SyncIncidentDraft[]
): void => {
  if (!runId.trim() || drafts.length === 0) return;
  const existing = previewIncidentsByRun.get(runId) ?? [];
  const byId = new Map(existing.map(item => [item.incidentId, item]));
  for (const draft of drafts) {
    byId.set(draft.incidentId, draft);
  }
  previewIncidentsByRun.delete(runId);
  previewIncidentsByRun.set(runId, [...byId.values()]);
  while (previewIncidentsByRun.size > MAX_REMEMBERED_PREVIEW_RUNS) {
    const oldestKey = previewIncidentsByRun.keys().next().value;
    if (oldestKey === undefined) break;
    previewIncidentsByRun.delete(oldestKey);
  }
};

export const clearPreviewSyncIncidents = (runId?: string): void => {
  if (runId === undefined) {
    previewIncidentsByRun.clear();
    return;
  }
  previewIncidentsByRun.delete(runId);
};

const isPriorIncidentStillUnresolved = (
  prior: SyncIncidentDraft,
  remainingConflicts: readonly ConflictEntry[],
  skipped: readonly SkippedOp[],
  historicalRequiresFreshCapture: boolean
): boolean => {
  if (prior.code === 'historical-discharge-unconfirmed' && historicalRequiresFreshCapture) {
    return true;
  }
  if (prior.bedId) {
    if (skipped.some(item => item.bedId === prior.bedId)) return true;
    return remainingConflicts.some(conflict => conflict.bedId === prior.bedId);
  }
  return remainingConflicts.some(conflict => classifySyncConflictCode(conflict) === prior.code);
};

/**
 * Consumes remembered preview incidents for `runId` and returns append-only `'resolved'` drafts
 * for every prior incident whose conflict/skip no longer persists after structural commit.
 */
export const consumeResolvedSyncIncidents = ({
  runId,
  remainingConflicts,
  skipped,
  historicalRequiresFreshCapture,
}: {
  runId: string;
  remainingConflicts: readonly ConflictEntry[];
  skipped: readonly SkippedOp[];
  historicalRequiresFreshCapture: boolean;
}): SyncIncidentDraft[] => {
  const remembered = previewIncidentsByRun.get(runId);
  previewIncidentsByRun.delete(runId);
  if (!remembered || remembered.length === 0) return [];
  return remembered
    .filter(
      prior =>
        !isPriorIncidentStillUnresolved(
          prior,
          remainingConflicts,
          skipped,
          historicalRequiresFreshCapture
        )
    )
    .map(priorIncident => buildSyncIncidentResolution({ runId, priorIncident }));
};
