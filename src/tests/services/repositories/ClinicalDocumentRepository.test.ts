import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';

vi.mock('@/services/storage/firestore', () => ({
  firestoreDb: {
    getDocs: vi.fn(),
    countDocs: vi.fn(),
    getDoc: vi.fn(),
    setDoc: vi.fn(),
    setDocIfVersionMatches: vi.fn(),
    updateDoc: vi.fn(),
    deleteDoc: vi.fn(),
    subscribeQuery: vi.fn(),
  },
}));

vi.mock(
  '@/services/storage/firestore/firestoreDatabaseProvider',
  () => import('@/services/storage/firestore')
);

vi.mock('@/services/repositories/repositoryConfig', () => ({
  isFirestoreEnabled: vi.fn(() => true),
}));

import { firestoreDb } from '@/services/storage/firestore';
import { isFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { ClinicalDocumentRepository } from '@/services/repositories/ClinicalDocumentRepository';

import { countClinicalDocuments } from '@/services/repositories/clinicalDocumentStore';
import { buildDoc } from './clinicalDocumentRepositoryFixture';

describe('ClinicalDocumentRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(isFirestoreEnabled).mockReturnValue(true);
  });

  it('persists and serves local-only draft documents without querying Firestore when disabled', async () => {
    vi.mocked(isFirestoreEnabled).mockReturnValue(false);
    const document = buildDoc('doc-local', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z');

    await expect(
      ClinicalDocumentRepository.listByEpisode('rut-1__2026-03-01', 'hhr')
    ).resolves.toEqual([]);

    const callback = vi.fn();
    const unsubscribe = ClinicalDocumentRepository.subscribeByEpisode(
      'rut-1__2026-03-01',
      callback,
      'hhr'
    );

    expect(callback).toHaveBeenCalledWith([]);
    await expect(ClinicalDocumentRepository.createDraft(document, 'hhr')).resolves.toMatchObject({
      id: 'doc-local',
    });
    await expect(
      ClinicalDocumentRepository.listByEpisode('rut-1__2026-03-01', 'hhr')
    ).resolves.toEqual([expect.objectContaining({ id: 'doc-local' })]);
    await expect(ClinicalDocumentRepository.get('doc-local', 'hhr')).resolves.toMatchObject({
      id: 'doc-local',
    });
    expect(callback).toHaveBeenLastCalledWith([expect.objectContaining({ id: 'doc-local' })]);
    await expect(countClinicalDocuments(document.episodeKey, 'hhr')).resolves.toBe(1);
    await expect(countClinicalDocuments(document.episodeKey, 'other')).resolves.toBe(0);
    expect(firestoreDb.countDocs).not.toHaveBeenCalled();
    unsubscribe();
    expect(firestoreDb.getDocs).not.toHaveBeenCalled();
    expect(firestoreDb.getDoc).not.toHaveBeenCalled();
    expect(firestoreDb.subscribeQuery).not.toHaveBeenCalled();
  });

  it.each(['pending', 'exported', 'failed'] as const)(
    'reads historical PDF metadata with %s status without rewriting the document',
    async exportStatus => {
      const pdf = {
        exportStatus,
        exportError: 'Synthetic historical export error',
        fileId: 'synthetic-legacy-file',
        webViewLink: 'https://drive.google.com/file/d/synthetic-legacy-file/view',
        folderPath: 'Synthetic/Epicrisis',
        exportedAt: '2026-03-05T10:00:00.000Z',
      };
      const document = {
        ...buildDoc('legacy-pdf', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z'),
        pdf,
      };
      vi.mocked(firestoreDb.getDoc).mockResolvedValueOnce(document);

      const result = await ClinicalDocumentRepository.get(document.id, 'hhr');

      expect(result?.pdf).toEqual(pdf);
      expect(firestoreDb.setDoc).not.toHaveBeenCalled();
      expect(firestoreDb.updateDoc).not.toHaveBeenCalled();
    }
  );

  it('filters invalid documents returned by the repository query', async () => {
    const invalid: Partial<ClinicalDocumentRecord> = {
      ...buildDoc('broken', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z'),
    };
    delete invalid.id;
    vi.mocked(firestoreDb.getDocs).mockResolvedValueOnce([
      buildDoc('d-1', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z'),
      invalid as ClinicalDocumentRecord,
    ]);

    const result = await ClinicalDocumentRepository.listByEpisode('rut-1__2026-03-01', 'hhr');

    expect(result.map(document => document.id)).toEqual(['d-1']);
  });

  it('rejects documents with incomplete audit actors instead of fabricating legacy defaults', async () => {
    const incompleteActor = {
      uid: 'legacy-user',
      email: 'legacy@hospital.cl',
    };
    const incompleteAuditDocument = {
      ...buildDoc('legacy-audit', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z'),
      audit: {
        createdAt: '2026-03-05T10:00:00.000Z',
        createdBy: incompleteActor,
        updatedAt: '2026-03-05T11:00:00.000Z',
        updatedBy: incompleteActor,
      },
    } as unknown as ClinicalDocumentRecord;
    vi.mocked(firestoreDb.getDocs).mockResolvedValueOnce([incompleteAuditDocument]);

    const result = await ClinicalDocumentRepository.listByEpisode('rut-1__2026-03-01', 'hhr');

    expect(result).toEqual([]);
  });

  it('still rejects structurally broken clinical documents after legacy hydration', async () => {
    const structurallyBroken = {
      ...buildDoc('broken-structure', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z'),
      patientFields: [
        {
          id: 'nombre',
          label: 'Nombre',
          value: 123,
          type: 'text',
        },
      ],
    } as unknown as ClinicalDocumentRecord;
    vi.mocked(firestoreDb.getDocs).mockResolvedValueOnce([structurallyBroken]);

    const result = await ClinicalDocumentRepository.listByEpisode('rut-1__2026-03-01', 'hhr');

    expect(result).toEqual([]);
  });

  it('normalizes legacy signed documents back to editable drafts on read', async () => {
    vi.mocked(firestoreDb.getDocs).mockResolvedValueOnce([
      {
        ...buildDoc('legacy-signed', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z', 'signed'),
        isLocked: true,
      },
    ]);

    const [result] = await ClinicalDocumentRepository.listByEpisode('rut-1__2026-03-01', 'hhr');

    expect(result.status).toBe('draft');
    expect(result.isLocked).toBe(false);
  });

  it('preserves version section snapshots when creating a draft', async () => {
    const document = {
      ...buildDoc('d-snapshots', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z'),
      sections: [
        {
          id: 'evolucion',
          title: 'Evolución clínica',
          content: 'Contenido inicial.',
          order: 1,
        },
      ],
      versionHistory: [
        {
          version: 1,
          savedAt: '2026-03-05T10:00:00.000Z',
          savedBy: {
            uid: 'u1',
            email: 'test@hospital.cl',
            displayName: 'Test',
            role: 'doctor_urgency',
          },
          reason: 'manual' as const,
          changedSectionIds: ['evolucion'],
          sectionSnapshots: [
            {
              sectionId: 'evolucion',
              title: 'Evolución clínica',
              content: 'Contenido inicial.',
              order: 1,
            },
          ],
        },
      ],
    };

    await ClinicalDocumentRepository.createDraft(document, 'hhr');

    const persisted = vi.mocked(firestoreDb.setDoc).mock.calls[0]?.[2] as ClinicalDocumentRecord;
    expect(persisted.versionHistory[0]?.changedSectionIds).toEqual(['evolucion']);
    expect(persisted.versionHistory[0]?.sectionSnapshots).toEqual([
      expect.objectContaining({
        sectionId: 'evolucion',
        title: 'Evolución clínica',
        content: 'Contenido inicial.',
      }),
    ]);
  });

  it('counts episode documents via server aggregation without downloading or Zod-parsing bodies', async () => {
    const runtimeContracts = await import('@/domain/clinical-documents/runtimeContracts');
    const parseSpy = vi.spyOn(runtimeContracts, 'safeParseClinicalDocumentRecord');
    const countDocsMock = vi.mocked(firestoreDb.countDocs!);
    countDocsMock.mockResolvedValueOnce(2).mockResolvedValueOnce(0);

    await expect(countClinicalDocuments('rut-1__2026-03-01', 'hhr')).resolves.toBe(2);
    await expect(countClinicalDocuments('rut-2__2026-03-02', 'hhr')).resolves.toBe(0);
    expect(firestoreDb.countDocs).toHaveBeenCalledTimes(2);
    expect(firestoreDb.countDocs).toHaveBeenNthCalledWith(1, 'hospitals/hhr/clinicalDocuments', {
      where: [
        { field: 'episodeKey', operator: '==', value: 'rut-1__2026-03-01' },
        { field: 'status', operator: '!=', value: 'archived' },
      ],
    });
    expect(firestoreDb.countDocs).toHaveBeenNthCalledWith(2, 'hospitals/hhr/clinicalDocuments', {
      where: [
        { field: 'episodeKey', operator: '==', value: 'rut-2__2026-03-02' },
        { field: 'status', operator: '!=', value: 'archived' },
      ],
    });
    expect(firestoreDb.getDocs).not.toHaveBeenCalled();
    expect(parseSpy).not.toHaveBeenCalled();
    parseSpy.mockRestore();
  });

  it('uses transactional version guard when saveDraft receives expectedVersion', async () => {
    const document = {
      ...buildDoc('d-versioned', 'rut-1__2026-03-01', '2026-03-05T10:00:00.000Z'),
      currentVersion: 2,
    };

    await ClinicalDocumentRepository.saveDraft(document, 'hhr', 1);

    expect(firestoreDb.setDocIfVersionMatches).toHaveBeenCalledWith(
      'hospitals/hhr/clinicalDocuments',
      'd-versioned',
      expect.objectContaining({ id: 'd-versioned', currentVersion: 2 }),
      1
    );
    expect(firestoreDb.setDoc).not.toHaveBeenCalled();
  });
});
