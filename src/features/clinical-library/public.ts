/**
 * @module clinical-library (public API)
 * @description Biblioteca de documentos y herramientas clínicas del censo:
 * botón «Documentos» de la barra de fechas y panel lateral con formularios,
 * protocolos, infografías y calculadoras. Consumir sólo desde este entrypoint
 * (o desde `quick-action.ts`, el barrel liviano para el shell autenticado).
 */

export { ClinicalLibraryDrawer } from './components/ClinicalLibraryDrawer';
export {
  CLINICAL_LIBRARY_ENTRIES,
  LIBRARY_CATEGORIES,
  getLibraryEntriesForMode,
  isIcuEntry,
} from './domain/libraryCatalog';
export {
  CLINICAL_LIBRARY_ENTRY_IDS,
  CLINICAL_LIBRARY_VISIBILITY_SCHEMA_VERSION,
  CLINICAL_SCORE_IDS,
  CLINICAL_SCORE_LABELS,
  EMPTY_CLINICAL_LIBRARY_VISIBILITY,
  MalformedClinicalLibraryVisibilityError,
  decodeClinicalLibraryVisibility,
  encodeClinicalLibraryVisibility,
  filterVisibleClinicalScores,
  filterVisibleLibraryEntries,
  hasAnyVisibleClinicalScore,
  isClinicalScoreVisible,
  isLibraryEntryVisible,
  normalizeHiddenEntryIds,
  normalizeHiddenScoreIds,
  resolveLibraryEntryIdForEditorOrTool,
} from './domain/libraryVisibility';
export type {
  ClinicalLibraryVisibility,
  ClinicalLibraryVisibilitySnapshot,
  ClinicalScoreId,
  EncodedClinicalLibraryVisibility,
} from './domain/libraryVisibility';
export type {
  IcuToolId,
  LibraryCategoryId,
  LibraryDocumentEntry,
  LibraryEntry,
  LibraryMode,
  LibraryPatientOption,
  LibraryToolEntry,
  LibraryToolId,
} from './domain/libraryCatalogTypes';
