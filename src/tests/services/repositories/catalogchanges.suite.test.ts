import { createEmptyPatient } from '@/domain/patient/patientFactory';
import type { ClinicalAttachmentRecord } from '@/features/clinical-documents/contracts/clinicalAttachmentContracts';
import { createClinicalAttachmentRepository } from '@/features/clinical-documents/services/ClinicalAttachmentRepository';
import type { ClinicalAttachmentStorageRuntime } from '@/features/clinical-documents/services/clinicalAttachmentRuntime';
import {
  executeListClinicalAttachmentsByEpisode,
  executeListClinicalAttachmentsByPatient,
} from '@/features/clinical-documents/use-cases/clinicalAttachmentUseCases';
import { canCarryClinicalEvidence } from '@/services/repositories/clinicalCarryoverIdentity';
import {
  applyCatalogChanges,
  catalogChangesAccepted,
  diffCatalog,
  exactStaffName,
  professionalCatalogIdentity,
  savedCatalogEdit,
} from '@/services/repositories/contracts/catalogChanges';
import {
  normalizeProfessionalCatalog,
  normalizeStringCatalog,
} from '@/services/repositories/contracts/catalogContracts';
import { savedTextsOfRow, staffCatalogRows } from '@/services/staff/eloisaStaffIdentity';
import type { PatientData } from '@/types/domain/patient';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('catalogChanges', () => {
  const merge = (base: string[], next: string[], current: string[]) =>
    applyCatalogChanges(
      current,
      diffCatalog(normalizeStringCatalog(base), normalizeStringCatalog(next), exactStaffName),
      exactStaffName
    );
  describe('catalog changes', () => {
    it('adds to a real empty base and deduplicates normalized names', () => {
      expect(merge([], [' Uno ', 'Uno'], ['Dos'])).toEqual(['Dos', 'Uno']);
    });
    it('removes and renames while preserving unrelated additions', () => {
      expect(merge(['Uno'], ['Renombrado'], ['Uno', 'Dos'])).toEqual(['Renombrado', 'Dos']);
      expect(merge(['Uno'], [], ['Uno', 'Dos'])).toEqual(['Dos']);
    });
    it('rejects removing a person another computer already removed', () => {
      expect(() => merge(['Uno', 'Dos'], ['Dos'], ['Dos'])).toThrow('La lista cambió');
    });
    it('rejects a rename after delete or another rename', () => {
      expect(() => merge(['Uno'], ['Nuevo'], [])).toThrow('La lista cambió');
      expect(() => merge(['Uno'], ['Nuevo'], ['Otro'])).toThrow('La lista cambió');
    });
    it('detects incompatible edits of the same stable professional id', () => {
      const base = [
        {
          name: 'Sintético',
          phone: '',
          rayenPractitionerId: 'synthetic-id',
          specialty: 'Pediatría',
        },
      ];
      const next = [{ ...base[0], specialty: 'Cirugía' }];
      const current = [{ ...base[0], specialty: 'Medicina Interna' }];
      const key = (x: (typeof base)[number]) => x.rayenPractitionerId;
      expect(() => applyCatalogChanges(current, diffCatalog(base, next, key), key)).toThrow(
        'La lista cambió'
      );
    });
  });

  it('recognizes a late confirmation including unrelated changes', () => {
    const key = (name: string) => name;
    const changes = diffCatalog(['Base'], ['Nuevo'], key);
    expect(catalogChangesAccepted(['Otro', 'Nuevo'], changes, key)).toBe(true);
    expect(catalogChangesAccepted(['Base', 'Otro'], changes, key)).toBe(false);
  });

  describe('saved texts are compared exactly', () => {
    it('keeps «Ana Pena» and «Ana Peña» as two people', () => {
      expect(merge(['Ana Pena'], ['Ana Pena', 'Ana Peña'], ['Ana Pena'])).toEqual([
        'Ana Pena',
        'Ana Peña',
      ]);
      expect(merge(['Ana Pena'], [], ['Ana Pena', 'Ana Peña'])).toEqual(['Ana Peña']);
      expect(merge(['Ana Pena'], ['Ana Nueva'], ['Ana Pena', 'Ana Peña'])).toEqual([
        'Ana Nueva',
        'Ana Peña',
      ]);
    });
    it('treats a text another computer changed, even only in case, as a conflict', () => {
      expect(() => merge(['Sintético Uno'], ['Sintético Nuevo'], ['sintético uno'])).toThrow(
        'La lista cambió'
      );
    });
    it('renames in place of the first replaced text and drops the others', () => {
      expect(
        merge(
          ['Otro', 'Sintético Uno', 'sintético uno'],
          ['Otro', 'Sintético Nuevo'],
          ['Otro', 'Sintético Uno', 'sintético uno']
        )
      ).toEqual(['Otro', 'Sintético Nuevo']);
      expect(
        merge(['Uno', 'Dos', 'Tres'], ['Uno', 'Nuevo', 'Tres'], ['Uno', 'Dos', 'Tres'])
      ).toEqual(['Uno', 'Nuevo', 'Tres']);
    });
    it('collapses a new name another computer already added into one element', () => {
      expect(merge(['Uno'], ['Nuevo'], ['Uno', 'Nuevo'])).toEqual(['Nuevo']);
    });
  });

  describe('shown rows know their saved texts', () => {
    const eloisa = [
      {
        key: 'synthetic',
        role: 'nurse' as const,
        name: 'Sintético Canónico',
        aliases: ['Sintético Alias'],
      },
      { key: 'synthetic-2', role: 'nurse' as const, name: 'Sintético Eloísa', aliases: [] },
    ];
    const saved = ['Sintético Alias', 'Sintético Otro', 'Ana Pena', 'Ana Peña'];
    const rows = staffCatalogRows(saved, eloisa, 'nurse');
    const textsOf = savedTextsOfRow(rows);
    const shown = rows.map(row => row.name);
    const edit = (next: string[]) => savedCatalogEdit({ list: saved, textsOf }, shown, next).next;
    const without = (name: string) => shown.filter(row => row !== name);
    const renamed = (name: string, to: string) => shown.map(row => (row === name ? to : row));

    it('groups rows exactly as the screen shows them', () => {
      expect(rows).toEqual([
        { name: 'Sintético Canónico', saved: ['Sintético Alias'] },
        { name: 'Sintético Otro', saved: ['Sintético Otro'] },
        { name: 'Ana Peña', saved: ['Ana Pena', 'Ana Peña'] },
        { name: 'Sintético Eloísa', saved: [] },
      ]);
    });
    it('removing a row removes exactly its saved texts', () => {
      expect(edit(without('Sintético Canónico'))).toEqual([
        'Sintético Otro',
        'Ana Pena',
        'Ana Peña',
      ]);
      expect(edit(without('Ana Peña'))).toEqual(['Sintético Alias', 'Sintético Otro']);
    });
    it('a row without saved texts changes nothing when removed and is added when renamed', () => {
      expect(edit(without('Sintético Eloísa'))).toEqual(saved);
      expect(edit(renamed('Sintético Eloísa', 'Sintético Nuevo'))).toEqual([
        ...saved,
        'Sintético Nuevo',
      ]);
    });
    it('renaming a row takes the place of its first saved text', () => {
      expect(edit(renamed('Ana Peña', 'Ana Nueva'))).toEqual([
        'Sintético Alias',
        'Sintético Otro',
        'Ana Nueva',
      ]);
    });
    it('without a confirmed saved list, each shown name stands for itself', () => {
      expect(savedCatalogEdit(undefined, ['Uno', 'Dos'], ['Nuevo', 'Dos'])).toEqual({
        base: ['Uno', 'Dos'],
        next: ['Nuevo', 'Dos'],
      });
    });
    it('adding appends the new name', () => {
      expect(edit([...shown, 'Sintético Nuevo'])).toEqual([...saved, 'Sintético Nuevo']);
    });
  });

  describe('treating physicians', () => {
    it('never confuse two different people', () => {
      const pena = { name: 'Ana Pena', phone: '111' };
      const pegna = { name: 'Ana Peña', phone: '111' };
      expect(professionalCatalogIdentity(pena)).not.toBe(professionalCatalogIdentity(pegna));
      const first = { name: 'Sintético', phone: '', rayenPractitionerId: 'synthetic-1' };
      const second = { name: 'Sintético', phone: '', rayenPractitionerId: 'synthetic-2' };
      expect(professionalCatalogIdentity(first)).not.toBe(professionalCatalogIdentity(second));
      expect(
        applyCatalogChanges(
          [pena, pegna],
          diffCatalog([pena], [], professionalCatalogIdentity),
          professionalCatalogIdentity
        )
      ).toEqual([pegna]);
    });
  });
});

describe('catalogContracts', () => {
  describe('catalogContracts', () => {
    it('normalizes string catalogs removing empty/duplicates', () => {
      const result = normalizeStringCatalog([' Ana ', '', 'Pedro', 'Ana', null]);

      expect(result).toEqual(['Ana', 'Pedro']);
    });

    it('normalizes professionals, preserves pending specialties and prefers stable Rayen ids', () => {
      const result = normalizeProfessionalCatalog([
        { name: ' Dra. Ana ', phone: ' 123 ', specialty: 'medico', period: ' Semanal ' },
        { name: 'Dra. Ana', phone: '123', specialty: 'medicina interna' },
        { name: 'Sin Especialidad', phone: '999' },
        { name: 'Subespecialista', phone: '', specialty: 'Infectología' },
        {
          name: 'Dr. Rayen',
          phone: '',
          rayenPractitionerId: '7947',
          source: 'rayen',
        },
        {
          name: 'Nombre duplicado actualizado',
          phone: '',
          specialty: 'cirugia',
          rayenPractitionerId: '7947',
          source: 'rayen',
        },
        { name: '', specialty: 'ginecobstetricia', phone: '777' },
        null,
      ]);

      expect(result).toEqual([
        {
          name: 'Dra. Ana',
          phone: '123',
          specialty: 'Medicina Interna',
          rayenPractitionerId: undefined,
          source: undefined,
          period: 'Semanal',
          lastUsed: undefined,
        },
        {
          name: 'Sin Especialidad',
          phone: '999',
          specialty: undefined,
          rayenPractitionerId: undefined,
          source: undefined,
          period: undefined,
          lastUsed: undefined,
        },
        {
          name: 'Subespecialista',
          phone: '',
          specialty: 'Infectología',
          rayenPractitionerId: undefined,
          source: undefined,
          period: undefined,
          lastUsed: undefined,
        },
        {
          name: 'Dr. Rayen',
          phone: '',
          specialty: undefined,
          rayenPractitionerId: '7947',
          source: 'rayen',
          period: undefined,
          lastUsed: undefined,
        },
      ]);
    });
  });
});

describe('ClinicalAttachmentRepository', () => {
  const actor = {
    uid: 'u1',
    email: 'doctor@example.com',
    displayName: 'Doctor',
    role: 'doctor_urgency',
  };

  const buildFile = (name = 'informe.pdf', type = 'application/pdf'): File =>
    new File([new Uint8Array(1024)], name, { type });

  const buildDb = () => ({
    getDoc: vi.fn(),
    getDocs: vi.fn(),
    setDoc: vi.fn(),
    updateDoc: vi.fn(),
    deleteDoc: vi.fn(),
    subscribeDoc: vi.fn(),
    subscribeQuery: vi.fn(),
  });

  const buildRuntime = (): ClinicalAttachmentStorageRuntime =>
    ({
      getStorage: vi.fn(async () => ({ bucket: 'storage' }) as never),
      ref: vi.fn((_storage: unknown, path: string) => ({ path })),
      uploadBytes: vi.fn(async () => undefined),
      getBlob: vi.fn(async () => new Blob(['bytes'], { type: 'application/pdf' })),
      getDownloadURL: vi.fn(async (ref: { path: string }) => `https://storage.test/${ref.path}`),
      deleteObject: vi.fn(async () => undefined),
      listAll: vi.fn(async () => ({ items: [], prefixes: [] })),
    }) as unknown as ClinicalAttachmentStorageRuntime;

  const buildUploadInput = () => ({
    id: 'att_1',
    hospitalId: 'hhr',
    patientRut: '10.000.117-9',
    patientName: 'Paciente Test',
    episodeKey: '10.000.117-9__2026-04-15',
    documentId: 'doc_1',
    documentType: 'epicrisis' as const,
    sectionId: 'annexes',
    file: buildFile(),
    actor,
    now: '2026-05-21T10:00:00.000Z',
  });

  describe('ClinicalAttachmentRepository', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('uploads the file to Storage and writes validated Firestore metadata', async () => {
      const db = buildDb();
      const runtime = buildRuntime();
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: runtime });

      const result = await repository.upload(buildUploadInput());

      expect(runtime.uploadBytes).toHaveBeenCalledWith(
        { path: 'clinical-attachments/hhr/10000117-9/10000117-9__2026-04-15/att_1/informe.pdf' },
        expect.any(File),
        expect.objectContaining({
          contentType: 'application/pdf',
          cacheControl: 'private, no-store',
          customMetadata: expect.objectContaining({
            hospitalId: 'hhr',
            patientRut: '10.000.117-9',
            episodeKey: '10.000.117-9__2026-04-15',
            module: 'clinical-attachments',
          }),
        })
      );
      expect(runtime.getDownloadURL).not.toHaveBeenCalled();
      expect(db.setDoc).toHaveBeenCalledWith(
        'hospitals/hhr/clinicalAttachments',
        'att_1',
        expect.objectContaining({
          id: 'att_1',
          patientRutKey: '10000117-9',
          fileKind: 'pdf',
          status: 'active',
        })
      );
      expect(result.downloadUrl).toBeUndefined();
    });

    it('loads attachment blobs via authenticated Storage getBlob', async () => {
      const db = buildDb();
      const runtime = buildRuntime();
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: runtime });

      const blob = await repository.loadBlob('clinical-attachments/hhr/rut/ep/att_1/informe.pdf');

      expect(blob).toBeInstanceOf(Blob);
      expect(runtime.getBlob).toHaveBeenCalledWith({
        path: 'clinical-attachments/hhr/rut/ep/att_1/informe.pdf',
      });
    });

    it('does not create metadata when Storage upload fails', async () => {
      const db = buildDb();
      const runtime = buildRuntime();
      (
        runtime.uploadBytes as unknown as { mockRejectedValueOnce: (error: Error) => void }
      ).mockRejectedValueOnce(new Error('storage down'));
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: runtime });

      await expect(repository.upload(buildUploadInput())).rejects.toThrow('storage down');

      expect(db.setDoc).not.toHaveBeenCalled();
    });

    it('deletes the uploaded object when metadata write fails', async () => {
      const db = buildDb();
      db.setDoc.mockRejectedValueOnce(new Error('firestore down'));
      const runtime = buildRuntime();
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: runtime });

      await expect(repository.upload(buildUploadInput())).rejects.toThrow('firestore down');

      expect(runtime.deleteObject).toHaveBeenCalledWith({
        path: 'clinical-attachments/hhr/10000117-9/10000117-9__2026-04-15/att_1/informe.pdf',
      });
    });

    it('lists active attachments by episode and by patient', async () => {
      const db = buildDb();
      const activeRecord = {
        ...((await createClinicalAttachmentRepository({
          db,
          storageRuntime: buildRuntime(),
        }).upload(buildUploadInput())) as ClinicalAttachmentRecord),
      };
      const deletedRecord = { ...activeRecord, id: 'deleted', status: 'deleted' as const };
      db.getDocs.mockResolvedValue([deletedRecord, activeRecord]);
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: buildRuntime() });

      await expect(repository.listByEpisode('10.000.117-9__2026-04-15', 'hhr')).resolves.toEqual({
        records: [expect.objectContaining({ id: 'att_1' })],
        omittedCount: 0,
      });
      expect(db.getDocs).toHaveBeenCalledWith('hospitals/hhr/clinicalAttachments', {
        where: [{ field: 'episodeKey', operator: '==', value: '10.000.117-9__2026-04-15' }],
      });

      db.getDocs.mockClear();
      db.getDocs.mockResolvedValue([activeRecord]);
      await expect(repository.listByPatient('10.000.117-9', 'hhr')).resolves.toEqual({
        records: [expect.objectContaining({ id: 'att_1' })],
        omittedCount: 0,
      });
      expect(db.getDocs).toHaveBeenCalledWith('hospitals/hhr/clinicalAttachments', {
        where: [{ field: 'patientRutKey', operator: '==', value: '10000117-9' }],
      });

      db.getDocs.mockClear();
      const passportModern = {
        ...activeRecord,
        id: 'att_pas_new',
        patientRut: 'C6XXXVHG5',
        patientRutKey: 'c6xxxvhg5',
      };
      const passportLegacy = {
        ...activeRecord,
        id: 'att_pas_legacy',
        patientRut: 'C6XXXVHG5',
        patientRutKey: '65',
      };
      const collidingOtherPassport = {
        ...activeRecord,
        id: 'att_pas_other',
        patientRut: 'A6B5',
        patientRutKey: '65',
      };
      db.getDocs.mockResolvedValue([passportModern, passportLegacy, collidingOtherPassport]);
      await expect(repository.listByPatient('C6XXXVHG5', 'hhr')).resolves.toEqual({
        records: [
          expect.objectContaining({ id: 'att_pas_new' }),
          expect.objectContaining({ id: 'att_pas_legacy' }),
        ],
        omittedCount: 0,
      });
      expect(db.getDocs).toHaveBeenCalledWith('hospitals/hhr/clinicalAttachments', {
        where: [{ field: 'patientRutKey', operator: 'in', value: ['c6xxxvhg5', '65'] }],
      });
    });

    it.each(['episode', 'patient'] as const)(
      'marks %s reads with invalid metadata as partial without losing valid files',
      async scope => {
        const db = buildDb();
        const repository = createClinicalAttachmentRepository({
          db,
          storageRuntime: buildRuntime(),
        });
        const valid = await repository.upload(buildUploadInput());
        db.getDocs.mockResolvedValue([valid, { secret: 'synthetic-private-metadata' }]);
        const outcome =
          scope === 'episode'
            ? await executeListClinicalAttachmentsByEpisode(
                { episodeKey: valid.episodeKey, hospitalId: 'hhr' },
                { repository }
              )
            : await executeListClinicalAttachmentsByPatient(
                { patientRut: valid.patientRut, hospitalId: 'hhr' },
                { repository }
              );
        expect(outcome.data).toEqual([valid]);
        expect(outcome.status).toBe('partial');
        expect(outcome.issues).toEqual([
          expect.objectContaining({ kind: 'validation', technicalContext: { omittedCount: 1 } }),
        ]);
        expect(JSON.stringify(outcome.issues)).not.toContain('synthetic-private-metadata');
      }
    );

    it.each(['episode', 'patient'] as const)(
      'keeps %s transport failures in the failed outcome channel',
      async scope => {
        const db = buildDb();
        const repository = createClinicalAttachmentRepository({
          db,
          storageRuntime: buildRuntime(),
        });
        const error = new Error('permission-denied');
        db.getDocs.mockRejectedValue(error);
        const read = scope === 'episode' ? repository.listByEpisode : repository.listByPatient;
        await expect(read('synthetic-key', 'hhr')).rejects.toBe(error);
        const outcome =
          scope === 'episode'
            ? await executeListClinicalAttachmentsByEpisode(
                { episodeKey: 'episode-1', hospitalId: 'hhr' },
                { repository }
              )
            : await executeListClinicalAttachmentsByPatient(
                { patientRut: '10.000.117-9', hospitalId: 'hhr' },
                { repository }
              );
        expect(outcome.status).toBe('failed');
      }
    );

    it('keeps a genuinely empty patient read successful and empty', async () => {
      const db = buildDb();
      db.getDocs.mockResolvedValue([]);
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: buildRuntime() });
      await expect(
        executeListClinicalAttachmentsByPatient(
          { patientRut: '10.000.117-9', hospitalId: 'hhr' },
          { repository }
        )
      ).resolves.toMatchObject({ status: 'success', data: [], issues: [] });
    });

    it('does not report success when every metadata record is invalid', async () => {
      const db = buildDb();
      db.getDocs.mockResolvedValue([{}]);
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: buildRuntime() });
      await expect(
        executeListClinicalAttachmentsByPatient(
          { patientRut: '10.000.117-9', hospitalId: 'hhr' },
          { repository }
        )
      ).resolves.toMatchObject({
        status: 'partial',
        data: [],
        issues: [expect.objectContaining({ technicalContext: { omittedCount: 1 } })],
      });
    });

    it('marks metadata as deleted and attempts Storage deletion', async () => {
      const db = buildDb();
      const runtime = buildRuntime();
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: runtime });

      await repository.delete({
        attachmentId: 'att_1',
        hospitalId: 'hhr',
        storagePath: 'clinical-attachments/hhr/rut/episode/att_1/informe.pdf',
        actor,
        now: '2026-05-21T11:00:00.000Z',
      });

      expect(db.updateDoc).toHaveBeenCalledWith(
        'hospitals/hhr/clinicalAttachments',
        'att_1',
        expect.objectContaining({
          status: 'deleted',
          deletedAt: '2026-05-21T11:00:00.000Z',
          deletedBy: actor,
        })
      );
      expect(runtime.deleteObject).toHaveBeenCalledWith({
        path: 'clinical-attachments/hhr/rut/episode/att_1/informe.pdf',
      });
    });

    it('updates only attachment display metadata when renaming', async () => {
      const db = buildDb();
      const runtime = buildRuntime();
      const repository = createClinicalAttachmentRepository({ db, storageRuntime: runtime });

      await repository.rename({
        attachmentId: 'att_1',
        hospitalId: 'hhr',
        displayName: 'Eco abdomen ingreso.pdf',
        actor,
        now: '2026-05-21T11:30:00.000Z',
      });

      expect(db.updateDoc).toHaveBeenCalledWith('hospitals/hhr/clinicalAttachments', 'att_1', {
        displayName: 'Eco abdomen ingreso.pdf',
        updatedAt: '2026-05-21T11:30:00.000Z',
        updatedBy: actor,
      });
      expect(runtime.uploadBytes).not.toHaveBeenCalled();
      expect(runtime.deleteObject).not.toHaveBeenCalled();
    });

    it('regenerates session-scoped blob access without minting or persisting a bearer downloadUrl', async () => {
      const db = buildDb();
      const runtime = buildRuntime();
      const createObjectUrlSpy = vi
        .spyOn(URL, 'createObjectURL')
        .mockReturnValueOnce('blob:https://hhr.test/att_1');
      try {
        const repository = createClinicalAttachmentRepository({ db, storageRuntime: runtime });

        const objectUrl = await repository.regenerateAccess({
          attachmentId: 'att_1',
          hospitalId: 'hhr',
          storagePath: 'clinical-attachments/hhr/rut/episode/att_1/informe.pdf',
          actor,
          now: '2026-05-21T12:00:00.000Z',
        });

        expect(objectUrl).toBe('blob:https://hhr.test/att_1');
        expect(runtime.getBlob).toHaveBeenCalledWith({
          path: 'clinical-attachments/hhr/rut/episode/att_1/informe.pdf',
        });
        expect(runtime.getDownloadURL).not.toHaveBeenCalled();
        expect(db.updateDoc).toHaveBeenCalledWith('hospitals/hhr/clinicalAttachments', 'att_1', {
          downloadUrl: '',
          updatedAt: '2026-05-21T12:00:00.000Z',
          updatedBy: actor,
        });
        expect(runtime.uploadBytes).not.toHaveBeenCalled();
        expect(runtime.deleteObject).not.toHaveBeenCalled();
      } finally {
        createObjectUrlSpy.mockRestore();
      }
    });
  });
});

describe('clinicalCarryoverIdentity', () => {
  const source = (): PatientData => ({
    ...createEmptyPatient('R1'),
    patientName: 'PACIENTE SINTETICO',
    rut: '12.345.678-5',
    clinicalEpisodeId: 'synthetic-episode-1',
    admissionDate: '2026-10-17',
    admissionTime: '09:00',
  });
  const eligible = (from: PatientData, to: PatientData) =>
    canCarryClinicalEvidence(from, to, '2026-10-18', '2026-10-19');

  describe('clinical carryover identity boundary', () => {
    it('accepts the same episode across a bed move and document formatting changes', () => {
      const patient = source();
      expect(eligible(patient, { ...patient, bedId: 'R2', rut: '123456785' })).toBe(true);
    });

    it.each([
      { rut: '87654321-5' },
      { clinicalEpisodeId: 'synthetic-readmission' },
      { clinicalEpisodeId: undefined },
      { admissionDate: '2026-10-18' },
      { admissionTime: '12:00' },
      { rut: '' },
    ])('rejects changed or missing ownership even on the same bed: %j', change => {
      const patient = source();
      expect(eligible(patient, { ...patient, ...change })).toBe(false);
    });

    it('does not substitute a matching name for an unknown episode', () => {
      const patient = { ...source(), clinicalEpisodeId: undefined };
      expect(eligible(patient, { ...patient })).toBe(false);
    });

    it.each([
      ['2026-10-18', '2026-10-18'],
      ['2026-10-18', '2026-10-17'],
      ['2026-02-30', '2026-10-19'],
      ['2026-10-18', 'not-a-date'],
      ['2026-10-16', '2026-10-19'],
    ])('rejects backwards, malformed or pre-admission day context %s -> %s', (from, to) => {
      const patient = source();
      expect(canCarryClinicalEvidence(patient, patient, from, to)).toBe(false);
    });

    it('checks a crib independently and never uses the maternal identity', () => {
      const mother = source();
      const crib = { ...source(), rut: '87654321-5', clinicalEpisodeId: 'synthetic-newborn' };
      expect(eligible(mother, crib)).toBe(false);
      expect(eligible(crib, { ...crib, bedId: 'R2' })).toBe(true);
    });
  });
});
