import { describe, expect, it } from 'vitest';

import {
  CLINICAL_LIBRARY_ENTRIES,
  getLibraryEntriesForMode,
} from '@/features/clinical-library/domain/libraryCatalog';
import {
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
  resolveLibraryEntryIdForEditorOrTool,
} from '@/features/clinical-library/domain/libraryVisibility';
import { SCORE_DEFINITIONS } from '@/features/clinical-library/domain/scoreDefinitions';

describe('clinical library visibility contract', () => {
  it('stays in exact lockstep with the canonical catalog (24 entries) and scores (9)', () => {
    expect(CLINICAL_LIBRARY_ENTRY_IDS).toEqual(CLINICAL_LIBRARY_ENTRIES.map(entry => entry.id));
    expect(CLINICAL_LIBRARY_ENTRY_IDS).toHaveLength(24);
    expect(CLINICAL_LIBRARY_ENTRY_IDS).not.toContain('clinical-checklists');
    expect(CLINICAL_SCORE_IDS).toEqual(SCORE_DEFINITIONS.map(score => score.id));
    expect(CLINICAL_SCORE_IDS).toHaveLength(9);
    for (const score of SCORE_DEFINITIONS) {
      expect(CLINICAL_SCORE_LABELS[score.id as keyof typeof CLINICAL_SCORE_LABELS]).toBe(
        score.shortName
      );
    }
  });

  it('resolves document editor aliases to their canonical catalog entry IDs', () => {
    expect(resolveLibraryEntryIdForEditorOrTool('medif')).toBe('medif-latam');
    expect(resolveLibraryEntryIdForEditorOrTool('pharmacy-return')).toBe(
      'acta-devolucion-farmacos'
    );
    expect(resolveLibraryEntryIdForEditorOrTool('pharmacy-disposal')).toBe(
      'acta-entrega-eliminados'
    );
    expect(resolveLibraryEntryIdForEditorOrTool('registro-cnaf')).toBe('registro-cnaf');
    expect(resolveLibraryEntryIdForEditorOrTool('registro-glicemia')).toBe('registro-glicemia');
    expect(resolveLibraryEntryIdForEditorOrTool('solicitud-imagenologia')).toBe(
      'solicitud-imagenologia'
    );
    expect(resolveLibraryEntryIdForEditorOrTool('infusion')).toBe('infusion');
    expect(resolveLibraryEntryIdForEditorOrTool('unknown-entry')).toBeNull();
  });

  it('decodes absent documents as empty revision 0 and normalizes valid Firestore payloads', () => {
    expect(decodeClinicalLibraryVisibility(undefined)).toEqual(EMPTY_CLINICAL_LIBRARY_VISIBILITY);

    const decoded = decodeClinicalLibraryVisibility({
      schemaVersion: CLINICAL_LIBRARY_VISIBILITY_SCHEMA_VERSION,
      revision: 3,
      hiddenEntryIds: ['scores', 'clinical-checklists', 'medif-latam', 'future-document-v2'],
      hiddenScoreIds: ['wells-pe', 'news2', 'future-score-v2'],
      updatedAt: { seconds: 1 },
      updatedByUid: 'user_admin',
    });

    expect(decoded).toEqual({
      revision: 3,
      hiddenEntryIds: ['medif-latam', 'scores'],
      hiddenScoreIds: ['news2', 'wells-pe'],
    });
  });

  it('allows revision 0 only when explicitly decoding a cached absent snapshot', () => {
    const cachedEmpty = {
      schemaVersion: 1,
      revision: 0,
      hiddenEntryIds: [],
      hiddenScoreIds: [],
    };
    expect(() => decodeClinicalLibraryVisibility(cachedEmpty)).toThrow(
      MalformedClinicalLibraryVisibilityError
    );
    expect(decodeClinicalLibraryVisibility(cachedEmpty, { allowZeroRevision: true })).toEqual(
      EMPTY_CLINICAL_LIBRARY_VISIBILITY
    );
  });

  it('rejects malformed payloads, bad schemaVersion, invalid revisions and duplicate IDs', () => {
    for (const bad of [
      null,
      [],
      'invalid',
      { schemaVersion: 2, revision: 1, hiddenEntryIds: [], hiddenScoreIds: [] },
      { schemaVersion: 1, revision: 0, hiddenEntryIds: [], hiddenScoreIds: [] },
      { schemaVersion: 1, revision: 1.5, hiddenEntryIds: [], hiddenScoreIds: [] },
      { schemaVersion: 1, revision: 1, hiddenEntryIds: 'medif-latam', hiddenScoreIds: [] },
      { schemaVersion: 1, revision: 1, hiddenEntryIds: [123], hiddenScoreIds: [] },
      {
        schemaVersion: 1,
        revision: 1,
        hiddenEntryIds: ['medif-latam', 'medif-latam'],
        hiddenScoreIds: [],
      },
      {
        schemaVersion: 1,
        revision: 1,
        hiddenEntryIds: [],
        hiddenScoreIds: ['news2', 'news2'],
      },
    ]) {
      expect(() => decodeClinicalLibraryVisibility(bad)).toThrow(
        MalformedClinicalLibraryVisibilityError
      );
    }
  });

  it('encodes strictly in canonical order and rejects unknown IDs or invalid metadata on write', () => {
    const encoded = encodeClinicalLibraryVisibility(
      {
        hiddenEntryIds: ['infusion', 'medif-latam'],
        hiddenScoreIds: ['cha2ds2vasc', 'qsofa'],
      },
      2,
      'admin-uid'
    );
    expect(encoded).toEqual({
      schemaVersion: 1,
      revision: 2,
      hiddenEntryIds: ['medif-latam', 'infusion'],
      hiddenScoreIds: ['qsofa', 'cha2ds2vasc'],
      updatedByUid: 'admin-uid',
    });

    expect(() =>
      encodeClinicalLibraryVisibility({ hiddenEntryIds: ['not-real'], hiddenScoreIds: [] }, 1, 'a')
    ).toThrow(MalformedClinicalLibraryVisibilityError);
    expect(() =>
      encodeClinicalLibraryVisibility(
        { hiddenEntryIds: [], hiddenScoreIds: ['not-real' as never] },
        1,
        'a'
      )
    ).toThrow(MalformedClinicalLibraryVisibilityError);
    expect(() =>
      encodeClinicalLibraryVisibility({ hiddenEntryIds: [], hiddenScoreIds: [] }, 0, 'a')
    ).toThrow(MalformedClinicalLibraryVisibilityError);
    expect(() =>
      encodeClinicalLibraryVisibility({ hiddenEntryIds: [], hiddenScoreIds: [] }, 1, '   ')
    ).toThrow(MalformedClinicalLibraryVisibilityError);
  });

  it('filters documents, ICU tools, editor aliases and individual scores consistently', () => {
    const visibility = {
      hiddenEntryIds: ['medif-latam', 'infusion'],
      hiddenScoreIds: ['sas', 'cam-icu'] as const,
    };

    expect(isLibraryEntryVisible('medif-latam', visibility)).toBe(false);
    expect(isLibraryEntryVisible('medif', visibility)).toBe(false);
    expect(isLibraryEntryVisible('infusion', visibility)).toBe(false);
    expect(isLibraryEntryVisible('dosing', visibility)).toBe(true);
    expect(isLibraryEntryVisible('scores', visibility)).toBe(true);

    const visibleDocs = filterVisibleLibraryEntries(
      getLibraryEntriesForMode('documents'),
      visibility
    );
    expect(visibleDocs.map(entry => entry.id)).not.toContain('medif-latam');
    expect(visibleDocs).toHaveLength(19);

    const visibleIcu = filterVisibleLibraryEntries(getLibraryEntriesForMode('icu'), visibility);
    expect(visibleIcu.map(entry => entry.id)).toEqual(['critical-medications', 'dosing', 'scores']);

    expect(isClinicalScoreVisible('sas', visibility)).toBe(false);
    expect(isClinicalScoreVisible('news2', visibility)).toBe(true);
    expect(filterVisibleClinicalScores(SCORE_DEFINITIONS, visibility)).toHaveLength(7);
  });

  it('hides the scores ICU tool automatically when every individual score is hidden', () => {
    const allScoresHidden = {
      hiddenEntryIds: [],
      hiddenScoreIds: [...CLINICAL_SCORE_IDS],
    };

    expect(hasAnyVisibleClinicalScore(allScoresHidden)).toBe(false);
    expect(isLibraryEntryVisible('scores', allScoresHidden)).toBe(false);
    expect(
      filterVisibleLibraryEntries(getLibraryEntriesForMode('icu'), allScoresHidden).map(
        entry => entry.id
      )
    ).toEqual(['critical-medications', 'infusion', 'dosing']);
  });
});
