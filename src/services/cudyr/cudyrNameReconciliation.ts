import { groupBy } from './cudyrArchiveCoverage';
import type { CudyrReportDataset, CudyrReportRow } from '@/types/domain/cudyrReport';
import type { CudyrSupplementReport } from '@/types/domain/cudyrSupplement';
import { composeRayenGivenNames, normalizeOptionalPersonName } from '@/utils/eloisaPersonName';
import { isValidRut } from '@/utils/rutUtils';
import { cudyrDocumentKey, cudyrNameKey } from '@/domain/cudyr/cudyrSourceIdentity';
import {
  isExplicitNewbornName,
  isNewbornReportRow,
  type CudyrNeonatalContextMap,
} from './cudyrNeonatalIdentity';

const words = (value: string) => cudyrNameKey(value).replace(/\*/g, '').trim().split(/\s+/);
export const cudyrOrderedIdentity = (document: string, name: string) =>
  JSON.stringify([
    cudyrDocumentKey(document),
    cudyrNameKey(name)
      .split(/[^A-Z0-9Ñ]+/)
      .filter(Boolean)
      .join(' '),
  ]);
const normalizedGiven = (value: string) => cudyrNameKey(composeRayenGivenNames(value));
/** Name words without Eloísa's administrative tokens, placeholders or punctuation. */
const nameWords = (value: string) =>
  cudyrNameKey(composeRayenGivenNames(value))
    .replace(/\b(?:NO\s*REFIERE|NO\s*INFORMAD[OA]?|SIN\s+INFORMACION)\b/g, ' ')
    .split(/[^A-Z0-9Ñ]+/)
    .filter(Boolean);
const isNewborn = (value: string) =>
  isExplicitNewbornName(value) || /^PACIENTE NN\b/.test(cudyrNameKey(value));

/** Only census-supported corrections. Surnames retain their order and spelling;
 * spaces may differ within the complete given names, but no letters are dropped.
 */
export const cudyrMatchesCensusName = (name: string, row: CudyrReportRow) => {
  if (!row.firstName || !row.lastName || isNewborn(name) || isNewborn(row.patientName))
    return false;
  const second = normalizeOptionalPersonName(row.secondLastName);
  const surnames = words([row.lastName, second].filter(Boolean).join(' '));
  const source = words(name);
  if (!second && /^(NO\s*INFORMAD[OA]?|SIN INFORMACION)$/.test(source.slice(-2).join(' ')))
    source.splice(-2);
  else if (!second && !normalizeOptionalPersonName(source.at(-1))) source.pop();
  if (source.length <= surnames.length) return false;
  const family = surnames.join(' ');
  // Some reports print surname block first. Only move the entire ordered block;
  // never sort individual name/surname words or exchange their meaning.
  const sourceGiven =
    source.slice(-surnames.length).join(' ') === family
      ? source.slice(0, -surnames.length)
      : source.slice(0, surnames.length).join(' ') === family
        ? source.slice(surnames.length)
        : null;
  if (!sourceGiven) return false;
  // In surname-first layouts the absent optional surname sits before the given names.
  if (!second && source.slice(0, surnames.length).join(' ') === family) {
    if (sourceGiven.length > 2 && !normalizeOptionalPersonName(sourceGiven.slice(0, 2).join(' ')))
      sourceGiven.splice(0, 2);
    else if (sourceGiven.length > 1 && !normalizeOptionalPersonName(sourceGiven[0]))
      sourceGiven.splice(0, 1);
  }
  const given = normalizedGiven(sourceGiven.join(' '));
  const expected = normalizedGiven(row.firstName);
  return Boolean(given && expected && given.replace(/ /g, '') === expected.replace(/ /g, ''));
};

/** One spelling in every report version: the census-supported rule that predates versions. */
const keepsOneSpelling = (name: string, census: CudyrReportRow) => {
  const [firstGiven] = normalizedGiven(census.firstName).split(' ');
  return (
    cudyrMatchesCensusName(name, census) ||
    (firstGiven !== undefined &&
      firstGiven !== '' &&
      normalizedGiven(name)
        .split(/[^A-Z0-9]+/)
        .includes(firstGiven))
  );
};

/** Eloísa may drop words or add placeholders between versions, but every word of every
 * spelling must belong to the census name, and each spelling keeps the census first given
 * name and the whole first surname: another person sharing a mistyped RUN stays apart.
 */
const joinsChangedSpellings = (sourceNames: string[], census: CudyrReportRow) => {
  const censusWords = new Set(
    nameWords(
      [census.firstName, census.lastName, normalizeOptionalPersonName(census.secondLastName)]
        .filter(Boolean)
        .join(' ')
    )
  );
  const [firstGiven] = nameWords(census.firstName || '');
  const firstSurname = nameWords(census.lastName || '');
  if (!firstGiven || !firstSurname.length) return false;
  return sourceNames.every(name => {
    const spelling = nameWords(name);
    return (
      spelling.includes(firstGiven) &&
      firstSurname.every(word => spelling.includes(word)) &&
      spelling.every(word => censusWords.has(word))
    );
  });
};

/** An alias is enabled only when every archived/census identity sharing this document
 * agrees with one structured census name. Never uses score, bed, fuzzy distance or an empty RUT.
 * The original names/documents remain untouched; episode/day ambiguity is handled downstream.
 */
export const createCudyrIdentityResolver = (
  data: CudyrReportDataset,
  reports: CudyrSupplementReport[],
  neonatalContexts?: CudyrNeonatalContextMap
): typeof cudyrOrderedIdentity => {
  const aliases = new Map<string, string>();
  const rowsByDocument = groupBy(
    data.rows.filter(row => row.contextSource !== 'eloisa_monthly_report'),
    row => cudyrDocumentKey(row.rut)
  );
  const sourcesByDocument = new Map<string, string[]>();
  // Two spellings inside one report version are two source rows (e.g. mother and newborn);
  // a spelling that changes only between versions is Eloísa rewriting the same person.
  // Explicit newborn rows sharing a maternal valid RUN stay in their own namespace so they
  // neither merge into the mother nor poison her adult RUN normalization.
  const sharedAdultInOneReport = new Set<string>();
  for (const report of reports) {
    const inReportAdult = new Map<string, string>();
    for (const patient of report.patients) {
      const document = cudyrDocumentKey(patient.document);
      if (!document) continue;
      const names = sourcesByDocument.get(document);
      if (names) names.push(patient.patientName);
      else sourcesByDocument.set(document, [patient.patientName]);
      if (isExplicitNewbornName(patient.patientName)) continue;
      const identity = cudyrOrderedIdentity(document, patient.patientName);
      if ((inReportAdult.get(document) ?? identity) !== identity)
        sharedAdultInOneReport.add(document);
      inReportAdult.set(document, identity);
    }
  }
  const rowsByKey = new Map(data.rows.map(row => [row.key, row]));
  const maternalSharedDocuments = new Set<string>();
  const maternalSharedWithNamedNewborn = new Set<string>();
  if (neonatalContexts) {
    for (const [key, ctx] of neonatalContexts) {
      if (!ctx.maternalRut) continue;
      maternalSharedDocuments.add(ctx.maternalRut);
      const row = rowsByKey.get(key);
      if (row && !isExplicitNewbornName(row.patientName)) {
        maternalSharedWithNamedNewborn.add(ctx.maternalRut);
      }
    }
  }
  for (const [document, rows] of rowsByDocument) {
    const sourceNames = sourcesByDocument.get(document);
    if (!sourceNames || rows.some(r => !r.clinicalEpisodeId)) continue;
    // A validated, non-shared adult RUN is the primary identifier. Only explicitly RN-labelled
    // rows sharing the mother's RUN are partitioned out; a context-only named newborn linked to
    // the mother's RUN (even with a blank census RUT) keeps adult aliasing disabled so it can
    // never be attributed to the mother.
    const adultRows = rows.filter(r => !isExplicitNewbornName(r.patientName));
    const adultSourceNames = sourceNames.filter(name => !isExplicitNewbornName(name));
    const hasNewbornOnDocument =
      adultRows.length !== rows.length ||
      adultSourceNames.length !== sourceNames.length ||
      maternalSharedDocuments.has(document);
    const [census] = adultRows;
    const oneSpelling =
      new Set(adultSourceNames.map(name => cudyrOrderedIdentity(document, name))).size === 1;
    if (
      isValidRut(document) &&
      adultRows.length > 0 &&
      adultSourceNames.length > 0 &&
      !maternalSharedWithNamedNewborn.has(document) &&
      !adultRows.some(r => r.documentType === 'Pasaporte') &&
      new Set(adultRows.map(r => r.clinicalEpisodeId)).size === 1 &&
      !adultRows.some(r => isNewbornReportRow(r, neonatalContexts) || isNewborn(r.patientName)) &&
      !adultSourceNames.some(isNewborn) &&
      !sharedAdultInOneReport.has(document) &&
      census &&
      (oneSpelling && !hasNewbornOnDocument
        ? adultSourceNames.every(name => keepsOneSpelling(name, census))
        : joinsChangedSpellings(adultSourceNames, census))
    ) {
      const canonical = JSON.stringify([document, 'RUN']);
      for (const name of [...adultRows.map(r => r.patientName), ...adultSourceNames])
        aliases.set(cudyrOrderedIdentity(document, name), canonical);
      continue;
    }
    if (maternalSharedWithNamedNewborn.has(document)) continue;
    const names = [...new Set([...rows.map(r => r.patientName), ...sourceNames])];
    if (new Set(names.map(name => cudyrOrderedIdentity(document, name))).size < 2) continue;
    // Every census row must agree internally AND with the same structured identity.
    if (rows.some(row => !cudyrMatchesCensusName(row.patientName, row))) continue;
    const signatures = new Set(
      rows.map(row =>
        JSON.stringify([
          normalizedGiven(row.firstName).replace(/ /g, ''),
          cudyrNameKey(row.lastName),
          cudyrNameKey(normalizeOptionalPersonName(row.secondLastName)),
        ])
      )
    );
    if (signatures.size !== 1) continue;
    const anchors = rows.filter(row => names.every(name => cudyrMatchesCensusName(name, row)));
    if (!anchors.length) continue;
    const canonical = anchors
      .map(r =>
        cudyrOrderedIdentity(
          document,
          [
            composeRayenGivenNames(r.firstName),
            r.lastName,
            normalizeOptionalPersonName(r.secondLastName),
          ]
            .filter(Boolean)
            .join(' ')
        )
      )
      .sort()[0];
    if (canonical === undefined) continue;
    for (const name of names) aliases.set(cudyrOrderedIdentity(document, name), canonical);
  }
  // Pure per (document, name): projections ask for the same pair once per row and source cell.
  const known = new Map<string, Map<string, string>>();
  return (document, name) => {
    const byName = known.get(document) || new Map<string, string>();
    known.set(document, byName);
    let identity = byName.get(name);
    if (identity === undefined) {
      const ordered = cudyrOrderedIdentity(document, name);
      identity = aliases.get(ordered) || ordered;
      byName.set(name, identity);
    }
    return identity;
  };
};
