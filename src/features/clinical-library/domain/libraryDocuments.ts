import { CLINICAL_LIBRARY_ENTRIES } from './libraryCatalog';
import type { LibraryEntry } from './libraryCatalogTypes';
import { LIBRARY_DOCUMENT_GROUP_IDS, type LibraryDocumentGroupId } from './libraryGroups';

export const MAX_DOCUMENT_SIZE = 5 * 1024 * 1024;
export const MAX_TITLE_LENGTH = 120;
export const isUploadedId = (id: string) => /^upload-[a-f0-9]{32}$/.test(id);

export interface UploadedDocument {
  id: string;
  title: string;
  group: LibraryDocumentGroupId;
  format: 'pdf' | 'docx';
  size: number;
  hidden: boolean;
}

export type DocumentSetting =
  UploadedDocument | { id: string; title: string } | { id: string; removed: true };

export interface LibraryDocuments {
  revision: number;
  items: DocumentSetting[];
}

export const EMPTY_DOCUMENTS: LibraryDocuments = { revision: 0, items: [] };

export const validTitle = (title: unknown): title is string =>
  typeof title === 'string' &&
  title.trim().length > 0 &&
  title.length <= MAX_TITLE_LENGTH &&
  !/[\u0000-\u001f\u007f]/.test(title);

const invalid = () => new Error('La configuración de documentos contiene datos inválidos.');

export const decodeDocuments = (value: unknown): LibraryDocuments => {
  if (value === undefined) return EMPTY_DOCUMENTS;
  const data = value as LibraryDocuments;
  if (
    !data ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 1 ||
    !Array.isArray(data.items)
  ) {
    throw invalid();
  }
  const ids = new Set<string>();
  const items = data.items.map(item => {
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)) throw invalid();
    ids.add(item.id);
    if (isUploadedId(item.id)) {
      if (
        !('group' in item) ||
        !validTitle(item.title) ||
        !LIBRARY_DOCUMENT_GROUP_IDS.includes(item.group) ||
        !['pdf', 'docx'].includes(item.format) ||
        typeof item.hidden !== 'boolean' ||
        !Number.isSafeInteger(item.size) ||
        item.size < 1 ||
        item.size > MAX_DOCUMENT_SIZE
      )
        throw invalid();
      return item;
    }
    // Preserve overrides for built-in documents introduced by newer versions.
    if ('removed' in item && item.removed === true) return item;
    if ('title' in item && validTitle(item.title)) return item;
    throw invalid();
  });
  return { revision: data.revision, items };
};

export const catalogDocuments = (settings: LibraryDocuments): LibraryEntry[] => {
  const entries: LibraryEntry[] = [];
  const overrides = new Map(settings.items.map(item => [item.id, item]));
  for (const entry of CLINICAL_LIBRARY_ENTRIES) {
    const setting = overrides.get(entry.id);
    if (entry.kind !== 'document' || !setting) entries.push(entry);
    else if ('title' in setting) {
      entries.push({ ...entry, title: setting.title, keywords: [...entry.keywords, entry.title] });
    }
  }
  for (const item of settings.items) {
    if ('group' in item) {
      entries.push({
        kind: 'document',
        id: item.id,
        title: item.title,
        category: 'forms',
        format: item.format,
        sizeKb: Math.ceil(item.size / 1024),
        description: '',
        keywords: [],
        url: '',
        uploaded: item,
      });
    }
  }
  return entries;
};
