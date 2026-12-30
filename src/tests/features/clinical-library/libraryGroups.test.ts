import { describe, expect, it } from 'vitest';
import { getLibraryEntriesForMode } from '@/features/clinical-library/domain/libraryCatalog';
import {
  LIBRARY_DOCUMENT_GROUPS,
  buildDocumentDisplaySections,
  getAvailableDocumentGroupChips,
  getLibraryDocumentGroupId,
} from '@/features/clinical-library/domain/libraryGroups';

describe('clinical library document groups', () => {
  const documentEntries = getLibraryEntriesForMode('documents');

  it('covers all 19 Documentos entries exactly once with zero duplicates or unknowns', () => {
    const groupedIds = LIBRARY_DOCUMENT_GROUPS.flatMap(group => group.entryIds);
    expect(groupedIds).toHaveLength(19);
    expect(new Set(groupedIds).size).toBe(19);
    expect(new Set(groupedIds)).toEqual(new Set(documentEntries.map(entry => entry.id)));
    expect(groupedIds).not.toContain('clinical-checklists');
    for (const entry of documentEntries) {
      expect(
        LIBRARY_DOCUMENT_GROUPS.some(group => group.id === getLibraryDocumentGroupId(entry.id))
      ).toBe(true);
    }
  });

  it('pins favorites at the top of Todo without duplicating rows in lower sections', () => {
    const sections = buildDocumentDisplaySections(documentEntries, {
      filter: 'all',
      query: '',
      favoriteIds: new Set(['medif-latam', 'solicitud-imagenologia']),
    });

    expect(sections[0].id).toBe('favorites');
    expect(sections[0].entries.map(entry => entry.id)).toEqual([
      'solicitud-imagenologia',
      'medif-latam',
    ]);

    const allRenderedIds = sections.flatMap(section => section.entries.map(entry => entry.id));
    expect(allRenderedIds).toHaveLength(19);
    expect(new Set(allRenderedIds).size).toBe(19);
  });

  it('keeps starred entries visible when filtering directly by their clinical group', () => {
    const sections = buildDocumentDisplaySections(documentEntries, {
      filter: 'transfers',
      query: '',
      favoriteIds: new Set(['medif-latam']),
    });
    expect(sections).toHaveLength(1);
    expect(sections[0].entries.map(entry => entry.id)).toContain('medif-latam');
  });

  it('omits empty group chips when all entries in a group are hidden', () => {
    const withoutPharmacy = documentEntries.filter(
      entry => getLibraryDocumentGroupId(entry.id) !== 'pharmacy-admin'
    );
    const chips = getAvailableDocumentGroupChips(withoutPharmacy);
    expect(chips.map(chip => chip.id)).not.toContain('pharmacy-admin');
    expect(chips).toHaveLength(4);
  });
});
