/**
 * Contrato puro de visibilidad institucional de la biblioteca clínica.
 *
 * Guarda solo excepciones (entradas del catálogo y scores clínicos ocultos por
 * administración). Un documento ausente o listas vacías muestran todo el catálogo.
 * Este módulo no importa `scoreDefinitions.ts` ni Firebase para mantener liviano
 * el chunk público de Documentos.
 */

import { CLINICAL_LIBRARY_ENTRIES } from './libraryCatalog';
import type { LibraryEntry } from './libraryCatalogTypes';

export const CLINICAL_LIBRARY_VISIBILITY_SCHEMA_VERSION = 1 as const;

/** IDs canónicos de los 9 scores clínicos; el test de integridad los verifica contra SCORE_DEFINITIONS. */
export const CLINICAL_SCORE_IDS = [
  'news2',
  'qsofa',
  'glasgow',
  'sas',
  'cam-icu',
  'curb65',
  'wells-pe',
  'padua',
  'cha2ds2vasc',
] as const;

export type ClinicalScoreId = (typeof CLINICAL_SCORE_IDS)[number];

/** Etiquetas cortas canónicas de scores; el test las contrasta con SCORE_DEFINITIONS sin importarlo aquí. */
export const CLINICAL_SCORE_LABELS: Readonly<Record<ClinicalScoreId, string>> = {
  news2: 'NEWS2',
  qsofa: 'qSOFA',
  glasgow: 'Glasgow',
  sas: 'SAS',
  'cam-icu': 'CAM-ICU',
  curb65: 'CURB-65',
  'wells-pe': 'Wells TEP',
  padua: 'Padua',
  cha2ds2vasc: 'CHA₂DS₂-VASc',
};

export interface ClinicalLibraryVisibility {
  hiddenEntryIds: readonly string[];
  hiddenScoreIds: readonly ClinicalScoreId[];
}

export interface ClinicalLibraryVisibilitySnapshot extends ClinicalLibraryVisibility {
  revision: number;
}

export interface EncodedClinicalLibraryVisibility {
  schemaVersion: typeof CLINICAL_LIBRARY_VISIBILITY_SCHEMA_VERSION;
  revision: number;
  hiddenEntryIds: string[];
  hiddenScoreIds: ClinicalScoreId[];
  updatedByUid: string;
}

export const EMPTY_CLINICAL_LIBRARY_VISIBILITY: ClinicalLibraryVisibilitySnapshot = {
  revision: 0,
  hiddenEntryIds: [],
  hiddenScoreIds: [],
};

export const CLINICAL_LIBRARY_ENTRY_IDS: readonly string[] = CLINICAL_LIBRARY_ENTRIES.map(
  entry => entry.id
);

const ALLOWED_ENTRY_ID_SET: ReadonlySet<string> = new Set(CLINICAL_LIBRARY_ENTRY_IDS);
const ALLOWED_SCORE_ID_SET: ReadonlySet<string> = new Set(CLINICAL_SCORE_IDS);

const EDITOR_OR_TOOL_TO_ENTRY_ID: ReadonlyMap<string, string> = new Map(
  CLINICAL_LIBRARY_ENTRIES.flatMap(entry => {
    const pairs: Array<[string, string]> = [[entry.id, entry.id]];
    if (entry.kind === 'document' && entry.editorId && entry.editorId !== entry.id) {
      pairs.push([entry.editorId, entry.id]);
    }
    return pairs;
  })
);

export class MalformedClinicalLibraryVisibilityError extends Error {
  override name = 'MalformedClinicalLibraryVisibilityError';

  constructor(
    message = 'La configuración de visibilidad de documentos contiene campos inválidos.'
  ) {
    super(message);
  }
}

const MAX_READ_ID_LIST_SIZE = 100;

const asRecord = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new MalformedClinicalLibraryVisibilityError();
  }
  return value as Record<string, unknown>;
};

const parseStringIdList = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length > MAX_READ_ID_LIST_SIZE) {
    throw new MalformedClinicalLibraryVisibilityError();
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || item.length === 0 || seen.has(item)) {
      throw new MalformedClinicalLibraryVisibilityError();
    }
    seen.add(item);
    result.push(item);
  }
  return result;
};

/** Ordena y depura IDs de catálogo contra la lista canónica vigente. */
export const normalizeHiddenEntryIds = (ids: Iterable<string>): string[] => {
  const selected = new Set(ids);
  return CLINICAL_LIBRARY_ENTRY_IDS.filter(id => selected.has(id));
};

/** Ordena y depura IDs de scores contra la lista canónica vigente. */
export const normalizeHiddenScoreIds = (ids: Iterable<string>): ClinicalScoreId[] => {
  const selected = new Set(ids);
  return CLINICAL_SCORE_IDS.filter(id => selected.has(id));
};

/**
 * Decodifica un documento de Firestore (`revision >= 1`) o `undefined` cuando
 * el servidor confirma que el documento aún no existe (`revision: 0`).
 * Ignora IDs desconocidos de versiones más nuevas para tolerar despliegues graduales,
 * pero rechaza estructuras, versiones, revisiones o duplicados inválidos.
 */
export const decodeClinicalLibraryVisibility = (
  raw: unknown,
  { allowZeroRevision = false }: { allowZeroRevision?: boolean } = {}
): ClinicalLibraryVisibilitySnapshot => {
  if (raw === undefined) {
    return EMPTY_CLINICAL_LIBRARY_VISIBILITY;
  }
  const record = asRecord(raw);
  const revision = record.revision;
  const minRevision = allowZeroRevision ? 0 : 1;
  if (
    record.schemaVersion !== CLINICAL_LIBRARY_VISIBILITY_SCHEMA_VERSION ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < minRevision
  ) {
    throw new MalformedClinicalLibraryVisibilityError();
  }
  const rawEntryIds = parseStringIdList(record.hiddenEntryIds);
  const rawScoreIds = parseStringIdList(record.hiddenScoreIds);
  return {
    revision,
    hiddenEntryIds: normalizeHiddenEntryIds(rawEntryIds),
    hiddenScoreIds: normalizeHiddenScoreIds(rawScoreIds),
  };
};

/** Codifica y valida estrictamente el payload antes de escribir en Firestore. */
export const encodeClinicalLibraryVisibility = (
  visibility: ClinicalLibraryVisibility,
  revision: number,
  updatedByUid: string
): EncodedClinicalLibraryVisibility => {
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new MalformedClinicalLibraryVisibilityError('La revisión de visibilidad es inválida.');
  }
  if (!updatedByUid.trim()) {
    throw new MalformedClinicalLibraryVisibilityError('Falta la identidad del administrador.');
  }
  const entryList = parseStringIdList(visibility.hiddenEntryIds);
  const scoreList = parseStringIdList(visibility.hiddenScoreIds);
  if (
    entryList.some(id => !ALLOWED_ENTRY_ID_SET.has(id)) ||
    scoreList.some(id => !ALLOWED_SCORE_ID_SET.has(id))
  ) {
    throw new MalformedClinicalLibraryVisibilityError(
      'La visibilidad contiene identificadores que no existen en el catálogo.'
    );
  }
  return {
    schemaVersion: CLINICAL_LIBRARY_VISIBILITY_SCHEMA_VERSION,
    revision,
    hiddenEntryIds: normalizeHiddenEntryIds(entryList),
    hiddenScoreIds: normalizeHiddenScoreIds(scoreList),
    updatedByUid,
  };
};

/** Resuelve un ID de entrada, herramienta o `editorId` (p. ej. `medif` -> `medif-latam`). */
export const resolveLibraryEntryIdForEditorOrTool = (id: string): string | null =>
  EDITOR_OR_TOOL_TO_ENTRY_ID.get(id) ?? null;

export const isClinicalScoreVisible = (
  scoreId: string,
  visibility: ClinicalLibraryVisibility
): boolean => !visibility.hiddenScoreIds.includes(scoreId as ClinicalScoreId);

export const hasAnyVisibleClinicalScore = (visibility: ClinicalLibraryVisibility): boolean =>
  CLINICAL_SCORE_IDS.some(id => !visibility.hiddenScoreIds.includes(id));

export const isLibraryEntryVisible = (
  entryOrEditorId: string,
  visibility: ClinicalLibraryVisibility
): boolean => {
  const canonicalId = resolveLibraryEntryIdForEditorOrTool(entryOrEditorId) ?? entryOrEditorId;
  if (visibility.hiddenEntryIds.includes(canonicalId)) {
    return false;
  }
  if (canonicalId === 'scores' && !hasAnyVisibleClinicalScore(visibility)) {
    return false;
  }
  return true;
};

export const filterVisibleLibraryEntries = <T extends LibraryEntry>(
  entries: ReadonlyArray<T>,
  visibility: ClinicalLibraryVisibility
): T[] => entries.filter(entry => isLibraryEntryVisible(entry.id, visibility));

export const filterVisibleClinicalScores = <T extends { id: string }>(
  scores: ReadonlyArray<T>,
  visibility: ClinicalLibraryVisibility
): T[] => scores.filter(score => isClinicalScoreVisible(score.id, visibility));
