/**
 * Organización clínica por tipo para el panel «Documentos».
 *
 * Mantiene una sola fila por entrada (sin duplicados) y oculta grupos vacíos
 * cuando la búsqueda o la visibilidad institucional los dejan sin elementos.
 */

import { foldSearchText } from '@/utils/stringUtils';
import {
  LIBRARY_CATEGORY_IDS,
  type LibraryCategoryId,
  type LibraryEntry,
} from './libraryCatalogTypes';

export type LibraryCategoryFilter = LibraryCategoryId | 'all';

export interface LibraryFilter {
  query: string;
  category: LibraryCategoryFilter;
}

/** Minúsculas sin tildes ni espacios repetidos: «Imagenología» y «imagenologia» son lo mismo. */
export const normalizeSearchText = (value: string): string =>
  foldSearchText(value).replace(/\s+/g, ' ');

const entryHaystack = (entry: LibraryEntry): string =>
  normalizeSearchText([entry.title, entry.description, ...entry.keywords].join(' '));

export const matchesLibraryQuery = (entry: LibraryEntry, query: string): boolean => {
  const tokens = normalizeSearchText(query).split(' ').filter(Boolean);
  if (tokens.length === 0) return true;
  const haystack = entryHaystack(entry);
  return tokens.every(token => haystack.includes(token));
};

export const filterLibraryEntries = (
  entries: ReadonlyArray<LibraryEntry>,
  filter: LibraryFilter
): LibraryEntry[] =>
  entries.filter(
    entry =>
      (filter.category === 'all' || entry.category === filter.category) &&
      matchesLibraryQuery(entry, filter.query)
  );

export interface LibraryEntryGroup {
  category: LibraryCategoryId;
  entries: LibraryEntry[];
}

/** Agrupa en el orden canónico de categorías; conserva grupos vacíos para mostrar su estado. */
export const groupLibraryEntriesByCategory = (
  entries: ReadonlyArray<LibraryEntry>,
  categories: ReadonlyArray<LibraryCategoryId> = LIBRARY_CATEGORY_IDS
): LibraryEntryGroup[] =>
  categories.map(category => ({
    category,
    entries: entries.filter(entry => entry.category === category),
  }));

export const LIBRARY_DOCUMENT_GROUP_IDS = [
  'exams',
  'transfers',
  'monitoring',
  'surveillance',
  'pharmacy-admin',
] as const;

export type LibraryDocumentGroupId = (typeof LIBRARY_DOCUMENT_GROUP_IDS)[number];
export type LibraryDocumentFilterId = 'all' | 'favorites' | LibraryDocumentGroupId;

export interface LibraryDocumentGroupMeta {
  id: LibraryDocumentGroupId;
  chipLabel: string;
  heading: string;
  entryIds: readonly string[];
}

export const LIBRARY_DOCUMENT_GROUPS: readonly LibraryDocumentGroupMeta[] = [
  {
    id: 'exams',
    chipLabel: 'Exámenes',
    heading: 'Exámenes, procedimientos y UMT',
    entryIds: [
      'solicitud-imagenologia',
      'encuesta-contraste',
      'solicitud-laboratorio-policlinico',
      'solicitud-transfusion-hemocomponentes',
      'consentimiento-informado',
    ],
  },
  {
    id: 'transfers',
    chipLabel: 'Traslados',
    heading: 'Derivaciones y traslados',
    entryIds: [
      'solicitud-interconsulta-hhr',
      'medif-latam',
      'informe-traslado-hospital-salvador',
      'transfer-cover',
    ],
  },
  {
    id: 'monitoring',
    chipLabel: 'Cuidados',
    heading: 'Cuidados y monitoreo',
    entryIds: [
      'registro-glicemia',
      'registro-cnaf',
      'pauta-braden-lpp',
      'planilla-monitorizacion-ventilatoria',
    ],
  },
  {
    id: 'surveillance',
    chipLabel: 'Serología',
    heading: 'Serología y vigilancia epidemiológica',
    entryIds: [
      'notificacion-ira-grave',
      'solicitud-tuberculosis',
      'solicitud-vdrl-mha-tp',
      'solicitud-serologia-hepatitis-chagas',
    ],
  },
  {
    id: 'pharmacy-admin',
    chipLabel: 'Farmacia',
    heading: 'Farmacia y uso interno',
    entryIds: [
      'acta-devolucion-farmacos',
      'acta-entrega-eliminados',
      'denuncia-accidente-trabajo-diat',
    ],
  },
];

const GROUP_BY_ENTRY_ID: ReadonlyMap<string, LibraryDocumentGroupId> = new Map(
  LIBRARY_DOCUMENT_GROUPS.flatMap(group =>
    group.entryIds.map(entryId => [entryId, group.id] as const)
  )
);

const ORDER_BY_ENTRY_ID: ReadonlyMap<string, number> = new Map(
  LIBRARY_DOCUMENT_GROUPS.flatMap(group => group.entryIds).map((entryId, index) => [entryId, index])
);

export const getLibraryDocumentGroupId = (entryId: string): LibraryDocumentGroupId =>
  GROUP_BY_ENTRY_ID.get(entryId) ?? 'exams';

const entryGroup = (entry: LibraryEntry) =>
  entry.kind === 'document' && entry.uploaded
    ? entry.uploaded.group
    : getLibraryDocumentGroupId(entry.id);

export const compareLibraryDocumentOrder = (left: LibraryEntry, right: LibraryEntry): number => {
  const leftOrder = ORDER_BY_ENTRY_ID.get(left.id) ?? Number.MAX_SAFE_INTEGER;
  const rightOrder = ORDER_BY_ENTRY_ID.get(right.id) ?? Number.MAX_SAFE_INTEGER;
  return leftOrder - rightOrder;
};

export interface LibraryDisplaySection {
  id: string;
  heading: string;
  entries: LibraryEntry[];
}

export const getAvailableDocumentGroupChips = (
  visibleEntries: ReadonlyArray<LibraryEntry>
): LibraryDocumentGroupMeta[] => {
  const presentGroups = new Set(visibleEntries.map(entry => entryGroup(entry)));
  return LIBRARY_DOCUMENT_GROUPS.filter(group => presentGroups.has(group.id));
};

/**
 * Construye las secciones visibles del panel Documentos respetando el orden:
 * visibilidad (ya aplicada en `visibleEntries`) → filtro/favoritos → búsqueda → agrupación.
 * En «Todo» sin búsqueda, los favoritos aparecen fijados arriba sin duplicarse en su grupo.
 */
export const buildDocumentDisplaySections = (
  visibleEntries: ReadonlyArray<LibraryEntry>,
  {
    filter,
    query,
    favoriteIds,
  }: {
    filter: LibraryDocumentFilterId;
    query: string;
    favoriteIds: ReadonlySet<string>;
  }
): LibraryDisplaySection[] => {
  const trimmedQuery = query.trim();
  const matchingEntries = visibleEntries
    .filter(entry => matchesLibraryQuery(entry, trimmedQuery))
    .sort(compareLibraryDocumentOrder);

  if (filter === 'favorites') {
    const favorites = matchingEntries.filter(entry => favoriteIds.has(entry.id));
    return favorites.length > 0
      ? [{ id: 'favorites', heading: 'Favoritos', entries: favorites }]
      : [];
  }

  if (filter !== 'all') {
    const groupMeta = LIBRARY_DOCUMENT_GROUPS.find(group => group.id === filter);
    if (!groupMeta) return [];
    const entries = matchingEntries.filter(entry => entryGroup(entry) === filter);
    return entries.length > 0 ? [{ id: groupMeta.id, heading: groupMeta.heading, entries }] : [];
  }

  const sections: LibraryDisplaySection[] = [];
  const pinFavorites = !trimmedQuery;
  const pinnedIds = new Set<string>();

  if (pinFavorites) {
    const favorites = matchingEntries.filter(entry => favoriteIds.has(entry.id));
    if (favorites.length > 0) {
      for (const entry of favorites) pinnedIds.add(entry.id);
      sections.push({ id: 'favorites', heading: 'Favoritos', entries: favorites });
    }
  }

  for (const group of LIBRARY_DOCUMENT_GROUPS) {
    const entries = matchingEntries.filter(
      entry => entryGroup(entry) === group.id && !pinnedIds.has(entry.id)
    );
    if (entries.length > 0) {
      sections.push({ id: group.id, heading: group.heading, entries });
    }
  }

  return sections;
};
