import {
  extractMaternalNameFromRnLabel,
  isMaternalCandidatePatient,
  isNeonatalPatient,
  isNeonatalPlaceholderName,
  isUnusableNewbornRun,
  linkedMaternalRut,
  normalizeNeonatalLabel,
} from '@/domain/patient/neonatalIdentityPrimitives';
import { cudyrDocumentKey, cudyrNameKey } from '@/domain/cudyr/cudyrSourceIdentity';
import { composeRayenGivenNames, normalizeOptionalPersonName } from '@/utils/eloisaPersonName';
import { isValidRut } from '@/utils/rutUtils';
import type { DailyRecordCudyrExportState } from '@/types/domain/dailyRecordSlices';
import type { CudyrHistoryObservation } from '@/types/domain/cudyrHistory';
import type { CudyrCaptureReceipt } from '@/types/domain/cudyrCapture';
import type { CudyrReportRow } from '@/types/domain/cudyrReport';
import type { CudyrSupplementPatient } from '@/types/domain/cudyrSupplement';
import type { PatientData } from '@/types/domain/patient';
import {
  collectCudyrArchiveFacts,
  collectCudyrDailyFacts,
  reconcileCudyrLegacyCensusFacts,
} from './cudyrReportFacts';

export interface CudyrMaternalStructuredName {
  fullName: string;
  firstName: string;
  lastName: string;
  secondLastName: string;
}

/** Transient per-read neonatal metadata; never serialized onto CudyrReportRow or v2 fingerprints. */
export interface CudyrNeonatalContext {
  isNewborn: boolean;
  maternalRut?: string;
  maternalName?: string;
  maternalStructuredNames: CudyrMaternalStructuredName[];
  archivedDocuments: ReadonlySet<string>;
}

export type CudyrNeonatalContextMap = ReadonlyMap<string, CudyrNeonatalContext>;

const cleanNameWords = (value: string): string[] =>
  cudyrNameKey(composeRayenGivenNames(value))
    .replace(/\b(?:NO\s*REFIERE|NO\s*INFORMAD[OA]?|SIN\s+INFORMACION)\b/g, ' ')
    .split(/[^A-Z0-9Ñ]+/)
    .filter(Boolean);

const isCudyrNeonatalPlaceholder = (name: string | null | undefined): boolean => {
  if (isNeonatalPlaceholderName(name)) return true;
  return normalizeNeonatalLabel(name) === 'PACIENTE NN RECIEN NACIDO';
};

/** CUDYR-local extractor supporting numbered twin labels ("RN 1 de <Mother>") alongside standard RN labels. */
const extractCudyrMaternalNameFromRnLabel = (
  name: string | null | undefined
): string | undefined => {
  const direct = extractMaternalNameFromRnLabel(name);
  if (direct) return direct;
  const match = /^\s*R\.?\s*N\.?\s+(?:[1-9]|I{1,3})\s+de\s+(.+)$/i.exec((name ?? '').trim());
  const extracted = match?.[1]?.trim();
  return extracted && !isCudyrNeonatalPlaceholder(extracted) ? extracted : undefined;
};

/** Explicit newborn labels (never treats bare "PACIENTE NN" alone as neonatal proof). */
export const isExplicitNewbornName = (name: string | null | undefined): boolean => {
  const raw = (name ?? '').trim();
  if (!raw) return false;
  if (extractCudyrMaternalNameFromRnLabel(raw)) return true;
  const normalized = normalizeNeonatalLabel(raw);
  return (
    /^(?:R\s*N|RECIEN\s+NACID[OA])\b/.test(normalized) || /\bRECIEN\s+NACID[OA]\b/.test(normalized)
  );
};

export const isNewbornReportRow = (
  row: Pick<CudyrReportRow, 'key' | 'modality' | 'patientName'>,
  contexts?: CudyrNeonatalContextMap
): boolean =>
  contexts?.get(row.key)?.isNewborn === true ||
  row.modality === 'cuna' ||
  isExplicitNewbornName(row.patientName);

export const isNewbornSupplementPatient = (
  patient: Pick<CudyrSupplementPatient, 'patientName'>
): boolean => isExplicitNewbornName(patient.patientName);

const extractTwinOrdinal = (name: string | null | undefined): string => {
  const normalized = normalizeNeonatalLabel(name);
  const rnMatch = /^R\s*N\s+([1-9]|I{1,3})\b/.exec(normalized);
  if (rnMatch?.[1]) {
    const token = rnMatch[1];
    if (token === 'I') return '1';
    if (token === 'II') return '2';
    if (token === 'III') return '3';
    return token;
  }
  const twinMatch = /\bGEMEL[OA]\s+([1-9]|I{1,3})\b/.exec(normalized);
  if (twinMatch?.[1]) {
    const token = twinMatch[1];
    if (token === 'I') return '1';
    if (token === 'II') return '2';
    if (token === 'III') return '3';
    return token;
  }
  return '';
};

const structuredNameFromPatient = (
  patient: Partial<PatientData> | undefined
): CudyrMaternalStructuredName | undefined => {
  if (!patient?.patientName?.trim()) return undefined;
  return {
    fullName: patient.patientName.trim(),
    firstName: patient.firstName || '',
    lastName: patient.lastName || '',
    secondLastName: normalizeOptionalPersonName(patient.secondLastName) || '',
  };
};

const validNonPassportRutKey = (
  rut: string | undefined,
  documentType?: string
): string | undefined => {
  const trimmed = (rut ?? '').trim();
  if (!trimmed || documentType === 'Pasaporte' || !isValidRut(trimmed)) return undefined;
  return cudyrDocumentKey(trimmed);
};

interface MutableNeonatalContext {
  isNewborn: boolean;
  maternalRuts: Set<string>;
  maternalNames: Set<string>;
  maternalStructuredNames: Map<string, CudyrMaternalStructuredName>;
  archivedDocuments: Set<string>;
}

const getOrCreate = (
  map: Map<string, MutableNeonatalContext>,
  key: string
): MutableNeonatalContext => {
  let entry = map.get(key);
  if (!entry) {
    entry = {
      isNewborn: false,
      maternalRuts: new Set(),
      maternalNames: new Set(),
      maternalStructuredNames: new Map(),
      archivedDocuments: new Set(),
    };
    map.set(key, entry);
  }
  return entry;
};

const addStructuredMother = (
  entry: MutableNeonatalContext,
  mother: CudyrMaternalStructuredName | undefined
) => {
  if (!mother) return;
  entry.maternalNames.add(mother.fullName);
  entry.maternalStructuredNames.set(
    JSON.stringify([mother.fullName, mother.firstName, mother.lastName, mother.secondLastName]),
    mother
  );
};

/**
 * Propagates transient neonatal contexts from known neonatal episodes onto synthetic
 * continuity-bridged rows (`hhr_census_continuity`) that share the exact same `clinicalEpisodeId`.
 */
export const extendCudyrNeonatalContextsForContinuity = (
  rows: readonly CudyrReportRow[],
  contexts: CudyrNeonatalContextMap
): CudyrNeonatalContextMap => {
  if (!contexts.size) return contexts;
  const byEpisode = new Map<string, CudyrNeonatalContext>();
  for (const row of rows) {
    if (!row.clinicalEpisodeId || row.contextSource === 'hhr_census_continuity') continue;
    const ctx = contexts.get(row.key);
    if (ctx && !byEpisode.has(row.clinicalEpisodeId)) {
      byEpisode.set(row.clinicalEpisodeId, ctx);
    }
  }
  if (!byEpisode.size) return contexts;
  let extended: Map<string, CudyrNeonatalContext> | null = null;
  for (const row of rows) {
    if (
      row.contextSource !== 'hhr_census_continuity' ||
      !row.clinicalEpisodeId ||
      contexts.has(row.key)
    )
      continue;
    const inherited = byEpisode.get(row.clinicalEpisodeId);
    if (!inherited) continue;
    if (!extended) extended = new Map(contexts);
    extended.set(row.key, inherited);
  }
  return extended ?? contexts;
};
/**
 * Builds transient neonatal metadata using the same legacy-fact reconciliation keys as
 * `buildCudyrReport`, without ever mutating `CudyrReportRow` or v2 approval fingerprints.
 */
export const buildCudyrNeonatalContexts = (input: {
  from: string;
  to: string;
  records: DailyRecordCudyrExportState[];
  observations: CudyrHistoryObservation[];
  captures: CudyrCaptureReceipt[];
}): CudyrNeonatalContextMap => {
  const archivedDocsByEpisode = new Map<string, Set<string>>();
  const recordArchivedDoc = (episode: string | undefined, rut: string | undefined) => {
    if (!episode) return;
    const key = cudyrDocumentKey(rut || '');
    if (!key) return;
    let docs = archivedDocsByEpisode.get(episode);
    if (!docs) {
      docs = new Set();
      archivedDocsByEpisode.set(episode, docs);
    }
    docs.add(key);
  };
  for (const item of input.observations) {
    const episode = item.evaluation.clinicalEpisodeId;
    if (!episode) continue;
    for (const ctx of item.captureContexts) {
      if (ctx.clinicalEpisodeId === episode) recordArchivedDoc(episode, ctx.rut);
    }
  }
  for (const item of input.captures) {
    const episode = item.capture.clinicalEpisodeId;
    if (!episode) continue;
    for (const ctx of item.captureContexts) {
      if (ctx.clinicalEpisodeId === episode) recordArchivedDoc(episode, ctx.rut);
    }
  }

  // Index parent beds and maternal candidates per day before walking reconciled facts.
  const parentBedsByDateBed = new Map<string, Partial<PatientData>>();
  const mothersByDateAndRut = new Map<string, Map<string, Partial<PatientData>[]>>();
  for (const record of input.records) {
    const mothersByRut = new Map<string, Partial<PatientData>[]>();
    for (const [bedId, patient] of Object.entries(record.beds)) {
      if (!patient) continue;
      parentBedsByDateBed.set(`${record.date}:${bedId}`, patient);
      if (!isMaternalCandidatePatient(patient)) continue;
      const rutKey = validNonPassportRutKey(patient.rut, patient.documentType);
      if (!rutKey) continue;
      const existing = mothersByRut.get(rutKey) || [];
      existing.push(patient);
      mothersByRut.set(rutKey, existing);
    }
    mothersByDateAndRut.set(record.date, mothersByRut);
  }

  const dailyFacts = input.records.flatMap(collectCudyrDailyFacts);
  const archivedFacts = collectCudyrArchiveFacts(input.observations, input.captures);
  const reconciledFacts = reconcileCudyrLegacyCensusFacts(dailyFacts, archivedFacts);

  const mutable = new Map<string, MutableNeonatalContext>();
  for (const fact of reconciledFacts) {
    if (fact.date < input.from || fact.date > input.to) continue;
    const patient = fact.patient;
    const episode = patient.clinicalEpisodeId || '';
    const isCribSection =
      fact.placement.section === 'crib' || Boolean(fact.placement.isClinicalCrib);
    const isNewborn =
      isCribSection || isNeonatalPatient(patient) || isExplicitNewbornName(patient.patientName);
    if (!isNewborn) continue;

    const entry = getOrCreate(mutable, fact.key);
    entry.isNewborn = true;

    const archivedDocs = episode ? archivedDocsByEpisode.get(episode) : undefined;
    if (archivedDocs) {
      for (const doc of archivedDocs) entry.archivedDocuments.add(doc);
    }

    const parent =
      fact.placement.section === 'crib' && fact.placement.bedId
        ? parentBedsByDateBed.get(`${fact.date}:${fact.placement.bedId}`)
        : undefined;
    const decision = patient.neonatalPlacementDecision;
    const contradictoryEpisode = Boolean(
      decision?.clinicalEpisodeId && episode && decision.clinicalEpisodeId !== episode
    );
    const contradictoryMotherDecision =
      decision?.kind === 'mother' &&
      (contradictoryEpisode ||
        Boolean(
          parent?.clinicalEpisodeId && decision.parentEpisodeId !== parent.clinicalEpisodeId
        ));
    const decisionValid =
      Boolean(decision) && !contradictoryEpisode && !contradictoryMotherDecision;
    const isIndependentDecision = decisionValid && decision?.kind === 'independent';

    // Only accept decision.sourceRun after full episode & parent-episode validation.
    if (decisionValid && decision?.sourceRun?.trim()) {
      const sourceRunKey = cudyrDocumentKey(decision.sourceRun);
      if (sourceRunKey) entry.archivedDocuments.add(sourceRunKey);
    }

    const canInheritParent =
      Boolean(parent) &&
      !isIndependentDecision &&
      !contradictoryMotherDecision &&
      !contradictoryEpisode &&
      isMaternalCandidatePatient(parent!) &&
      (!episode || !parent!.clinicalEpisodeId || parent!.clinicalEpisodeId !== episode);

    let resolvedMaternalRut: string | undefined;
    if (canInheritParent && parent) {
      resolvedMaternalRut =
        validNonPassportRutKey(linkedMaternalRut(parent, episode), parent.documentType) ??
        validNonPassportRutKey(parent.rut, parent.documentType);
      addStructuredMother(entry, structuredNameFromPatient(parent));
    }
    if (
      !resolvedMaternalRut &&
      !isIndependentDecision &&
      !contradictoryMotherDecision &&
      !contradictoryEpisode
    ) {
      resolvedMaternalRut = validNonPassportRutKey(patient.neonatalMaternalRut);
    }
    if (resolvedMaternalRut) {
      entry.maternalRuts.add(resolvedMaternalRut);
      const mothers = mothersByDateAndRut.get(fact.date)?.get(resolvedMaternalRut);
      if (mothers?.length === 1) addStructuredMother(entry, structuredNameFromPatient(mothers[0]));
    }

    const labelMother = extractCudyrMaternalNameFromRnLabel(patient.patientName);
    if (labelMother) entry.maternalNames.add(labelMother);
  }

  const result = new Map<string, CudyrNeonatalContext>();
  for (const [key, entry] of mutable) {
    result.set(key, {
      isNewborn: entry.isNewborn,
      maternalRut: entry.maternalRuts.size === 1 ? [...entry.maternalRuts][0] : undefined,
      maternalName: entry.maternalNames.size === 1 ? [...entry.maternalNames][0] : undefined,
      maternalStructuredNames: [...entry.maternalStructuredNames.values()],
      archivedDocuments: entry.archivedDocuments,
    });
  }
  return result;
};

const matchesStructuredMother = (
  candidateName: string,
  mother: CudyrMaternalStructuredName
): boolean => {
  const candidateWords = cleanNameWords(candidateName);
  if (candidateWords.length < 2) return false;
  const fullMotherWords = cleanNameWords(mother.fullName);
  if (fullMotherWords.length && candidateWords.join(' ') === fullMotherWords.join(' ')) return true;

  const motherWords = new Set(
    cleanNameWords(
      [mother.firstName, mother.lastName, mother.secondLastName].filter(Boolean).join(' ')
    )
  );
  const [firstGiven] = cleanNameWords(mother.firstName);
  const firstSurname = cleanNameWords(mother.lastName);
  if (!firstGiven || !firstSurname.length) return false;
  const candidateWordSet = new Set(candidateWords);
  return (
    candidateWordSet.has(firstGiven) &&
    firstSurname.every(word => candidateWordSet.has(word)) &&
    candidateWords.every(word => motherWords.has(word))
  );
};

const maternalNamesCompatible = (
  excelMother: string,
  rowMothers: string[],
  structuredMothers: CudyrMaternalStructuredName[]
): boolean => {
  const excelWords = cleanNameWords(excelMother);
  if (excelWords.length === 0) return false;
  const excelJoined = excelWords.join(' ');
  for (const rowMother of rowMothers) {
    const rowWords = cleanNameWords(rowMother);
    if (rowWords.length > 0 && rowWords.join(' ') === excelJoined) return true;
  }
  for (const structured of structuredMothers) {
    if (matchesStructuredMother(excelMother, structured)) return true;
  }
  return false;
};

const newbornDocumentsCompatible = (
  row: CudyrReportRow,
  patient: CudyrSupplementPatient,
  allRows: readonly CudyrReportRow[],
  contexts?: CudyrNeonatalContextMap
): { compatible: boolean; episodeDocLinked: boolean; maternalDocLinked: boolean } => {
  const excelDoc = cudyrDocumentKey(patient.document);
  const rowDoc = cudyrDocumentKey(row.rut);
  const ctx = contexts?.get(row.key);
  const maternalDoc = ctx?.maternalRut || '';
  const archivedDocs = ctx?.archivedDocuments;

  if (row.documentType === 'Pasaporte' && rowDoc) {
    const matched = Boolean(excelDoc && excelDoc === rowDoc);
    return { compatible: matched, episodeDocLinked: matched, maternalDocLinked: false };
  }

  const episodeDocLinked = Boolean(
    excelDoc && (excelDoc === rowDoc || Boolean(archivedDocs?.has(excelDoc)))
  );
  const maternalDocLinked = Boolean(excelDoc && excelDoc === maternalDoc);
  if (episodeDocLinked || maternalDocLinked) {
    return { compatible: true, episodeDocLinked, maternalDocLinked };
  }

  const rowHasOwnValidDocument = Boolean(rowDoc) && !isUnusableNewbornRun(row.rut);
  const excelIsProvisional = !excelDoc || isUnusableNewbornRun(patient.document);
  const excelIsValidRut = Boolean(excelDoc) && isValidRut(patient.document);

  if (rowHasOwnValidDocument) {
    if (excelIsProvisional)
      return { compatible: true, episodeDocLinked: false, maternalDocLinked: false };
    if (excelIsValidRut) {
      if (maternalDoc && excelDoc !== maternalDoc)
        return { compatible: false, episodeDocLinked: false, maternalDocLinked: false };
      if (!maternalDoc) {
        const adults = allRows.filter(
          other =>
            other.contextSource !== 'eloisa_monthly_report' &&
            !isNewbornReportRow(other, contexts) &&
            cudyrDocumentKey(other.rut) === excelDoc
        );
        const excelMother = extractCudyrMaternalNameFromRnLabel(patient.patientName);
        if (
          adults.length > 0 &&
          excelMother &&
          adults.every(adult =>
            matchesStructuredMother(excelMother, {
              fullName: adult.patientName,
              firstName: adult.firstName,
              lastName: adult.lastName,
              secondLastName: normalizeOptionalPersonName(adult.secondLastName) || '',
            })
          )
        ) {
          return { compatible: true, episodeDocLinked: false, maternalDocLinked: false };
        }
      }
    }
    return { compatible: false, episodeDocLinked: false, maternalDocLinked: false };
  }

  if (excelIsProvisional)
    return { compatible: true, episodeDocLinked: false, maternalDocLinked: false };

  if (excelIsValidRut) {
    if (maternalDoc && excelDoc !== maternalDoc)
      return { compatible: false, episodeDocLinked: false, maternalDocLinked: false };
    const adults = allRows.filter(
      other =>
        other.contextSource !== 'eloisa_monthly_report' &&
        !isNewbornReportRow(other, contexts) &&
        cudyrDocumentKey(other.rut) === excelDoc
    );
    if (adults.length > 0) {
      const excelMother = extractCudyrMaternalNameFromRnLabel(patient.patientName);
      const allAdultsMatch =
        Boolean(excelMother) &&
        adults.every(adult =>
          matchesStructuredMother(excelMother!, {
            fullName: adult.patientName,
            firstName: adult.firstName,
            lastName: adult.lastName,
            secondLastName: normalizeOptionalPersonName(adult.secondLastName) || '',
          })
        );
      return { compatible: allAdultsMatch, episodeDocLinked: false, maternalDocLinked: false };
    }
    return {
      compatible: Boolean(extractCudyrMaternalNameFromRnLabel(patient.patientName)),
      episodeDocLinked: false,
      maternalDocLinked: false,
    };
  }

  return { compatible: false, episodeDocLinked: false, maternalDocLinked: false };
};

export const newbornRowMatchesSupplementPatient = (
  row: CudyrReportRow,
  patient: CudyrSupplementPatient,
  allRows: readonly CudyrReportRow[],
  contexts?: CudyrNeonatalContextMap,
  options: { allowLegacyWithoutEpisode?: boolean } = {}
): boolean => {
  if (
    row.contextSource === 'eloisa_monthly_report' ||
    (!options.allowLegacyWithoutEpisode && !row.clinicalEpisodeId)
  )
    return false;
  if (!isNewbornReportRow(row, contexts)) return false;

  // Bare "PACIENTE NN" without explicit newborn text in Excel never enters neonatal matching.
  if (!isNewbornSupplementPatient(patient)) return false;

  if (extractTwinOrdinal(row.patientName) !== extractTwinOrdinal(patient.patientName)) {
    return false;
  }

  const doc = newbornDocumentsCompatible(row, patient, allRows, contexts);
  if (!doc.compatible) return false;

  const ctx = contexts?.get(row.key);
  const rowIsPlaceholder = isCudyrNeonatalPlaceholder(row.patientName);
  const excelIsPlaceholder = isCudyrNeonatalPlaceholder(patient.patientName);
  const excelMother = extractCudyrMaternalNameFromRnLabel(patient.patientName);
  const rowLabelMother = extractCudyrMaternalNameFromRnLabel(row.patientName);
  const rowMothers = [rowLabelMother, ctx?.maternalName].filter((v): v is string => Boolean(v));
  const structuredMothers = ctx?.maternalStructuredNames ?? [];

  if (excelMother && (rowMothers.length > 0 || structuredMothers.length > 0)) {
    return maternalNamesCompatible(excelMother, rowMothers, structuredMothers);
  }

  // Generic neonatal placeholder requires direct episode-specific document proof (never maternal RUN alone for named rows, never blank == blank).
  if (rowIsPlaceholder || excelIsPlaceholder) {
    if (rowIsPlaceholder && excelIsPlaceholder) {
      return doc.episodeDocLinked || doc.maternalDocLinked;
    }
    return Boolean(excelIsPlaceholder && !rowIsPlaceholder && doc.episodeDocLinked);
  }

  // Non-placeholder explicit newborn name without "RN de <Mother>" (e.g. "RN SINTETICO").
  const excelLabel = cleanNameWords(patient.patientName).join(' ');
  const rowLabel = cleanNameWords(row.patientName).join(' ');
  return Boolean(excelLabel && rowLabel && excelLabel === rowLabel);
};

/**
 * Positive-only newborn matcher with strict bidirectional uniqueness across BOTH exact and
 * provisional matches:
 * - Exactly 1 compatible census newborn row on `date` (never `eloisa_monthly_report` rows)
 * - Exactly 1 compatible Excel newborn row in `archivePatients`
 * Twins or competing rows in either direction stay ambiguous even if one row carries a maternal RUN.
 */
export const locateProvisionalNewbornMatch = ({
  dailyRows,
  archivePatients,
  patient,
  allRows,
  contexts,
  exactMatchesRow,
}: {
  dailyRows: readonly CudyrReportRow[];
  archivePatients: readonly CudyrSupplementPatient[];
  patient: CudyrSupplementPatient;
  allRows: readonly CudyrReportRow[];
  contexts?: CudyrNeonatalContextMap;
  exactMatchesRow?: (row: CudyrReportRow, sourcePatient: CudyrSupplementPatient) => boolean;
}): {
  status: 'none' | 'ambiguous' | 'matched';
  row?: CudyrReportRow;
  candidates: CudyrReportRow[];
} => {
  // Include legacy census newborns without clinicalEpisodeId in ambiguity detection so an
  // untimed legacy twin still blocks attributing a shared Excel result to the other twin.
  const censusNewborns = dailyRows.filter(
    row => row.contextSource !== 'eloisa_monthly_report' && isNewbornReportRow(row, contexts)
  );
  if (!censusNewborns.length) return { status: 'none', candidates: [] };

  const matchesPair = (
    row: CudyrReportRow,
    sourcePatient: CudyrSupplementPatient,
    allowLegacyWithoutEpisode = false
  ) => {
    const hasExactNonEmptyDocs =
      Boolean(cudyrDocumentKey(sourcePatient.document)) && Boolean(cudyrDocumentKey(row.rut));
    return (
      (hasExactNonEmptyDocs && Boolean(exactMatchesRow?.(row, sourcePatient))) ||
      newbornRowMatchesSupplementPatient(row, sourcePatient, allRows, contexts, {
        allowLegacyWithoutEpisode,
      })
    );
  };

  const matchingCensus = censusNewborns.filter(row => matchesPair(row, patient, true));
  if (matchingCensus.length === 0) return { status: 'none', candidates: [] };
  if (matchingCensus.length > 1) return { status: 'ambiguous', candidates: matchingCensus };

  const target = matchingCensus[0]!;
  if (!target.clinicalEpisodeId) return { status: 'none', candidates: [] };
  const matchingExcel = archivePatients.filter(other => matchesPair(target, other, false));
  if (matchingExcel.length !== 1) return { status: 'ambiguous', candidates: matchingCensus };

  return { status: 'matched', row: target, candidates: matchingCensus };
};

/**
 * Verifies whether a later monthly archive patient uniquely and compatibly corresponds to a row
 * previously matched via `neonatal_provisional_match`, enforcing document compatibility and
 * two-way uniqueness against the full census day and archive.
 */
export const matchesConfirmedProvisionalNewborn = (
  row: CudyrReportRow,
  patient: CudyrSupplementPatient,
  archivePatients: readonly CudyrSupplementPatient[],
  allRows: readonly CudyrReportRow[]
): boolean => {
  if (
    row.contextSource === 'eloisa_monthly_report' ||
    !row.clinicalEpisodeId ||
    row.monthlyEvidence?.identityMatch !== 'neonatal_provisional_match'
  ) {
    return false;
  }
  if (!isNewbornSupplementPatient(patient)) return false;

  const pairMatches = (
    candidateRow: CudyrReportRow,
    sourcePatient: CudyrSupplementPatient,
    allowLegacyWithoutEpisode = false
  ): boolean => {
    if (
      newbornRowMatchesSupplementPatient(candidateRow, sourcePatient, allRows, undefined, {
        allowLegacyWithoutEpisode,
      })
    ) {
      return true;
    }
    if (
      candidateRow.contextSource === 'eloisa_monthly_report' ||
      (!allowLegacyWithoutEpisode && !candidateRow.clinicalEpisodeId)
    ) {
      return false;
    }
    if (candidateRow.monthlyEvidence?.identityMatch !== 'neonatal_provisional_match') return false;
    if (!isNewbornSupplementPatient(sourcePatient)) return false;
    if (
      extractTwinOrdinal(candidateRow.patientName) !== extractTwinOrdinal(sourcePatient.patientName)
    ) {
      return false;
    }
    const doc = newbornDocumentsCompatible(candidateRow, sourcePatient, allRows);
    if (!doc.compatible) return false;
    // Generic placeholders (e.g. "RN") require exact episode document proof; never match conflicting or empty RUNs.
    if (isCudyrNeonatalPlaceholder(sourcePatient.patientName) && !doc.episodeDocLinked) {
      return false;
    }
    const recordedName = cudyrNameKey(candidateRow.monthlyEvidence.sourcePatientName || '');
    return Boolean(recordedName && cudyrNameKey(sourcePatient.patientName) === recordedName);
  };

  if (!pairMatches(row, patient, false)) return false;

  // Enforce strict two-way uniqueness on the census day (including legacy untimed newborns)
  // and across the later archive, matching projection semantics.
  const sameDayNewborns = allRows.filter(
    other =>
      other.date === row.date &&
      other.contextSource !== 'eloisa_monthly_report' &&
      (isNewbornReportRow(other) ||
        other.monthlyEvidence?.identityMatch === 'neonatal_provisional_match')
  );
  const matchingDailyRows = sameDayNewborns.filter(other => pairMatches(other, patient, true));
  if (matchingDailyRows.length !== 1 || matchingDailyRows[0]?.key !== row.key) return false;

  const matchingArchivePatients = archivePatients.filter(other => pairMatches(row, other, false));
  return (
    matchingArchivePatients.length === 1 &&
    matchingArchivePatients[0]?.sourceRow === patient.sourceRow
  );
};
