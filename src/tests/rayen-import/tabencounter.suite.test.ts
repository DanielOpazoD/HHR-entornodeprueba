import { resolveExtensionPath } from './extensionSourcePath';
import { EMPTY_PATIENT } from '@/constants/patient';
import type { RayenCensusSnapshot } from '@/features/rayen-import/contracts/rayenSnapshot';
import { enrichSnapshotWithTreatingPhysicianSpecialties } from '@/features/rayen-import/workflow/enrichTreatingPhysicianSnapshot';
import {
  diffSyncablePatientFields,
  mergeSyncablePatient,
} from '@/features/rayen-import/domain/patientSyncPolicy';
import { summarizeTreatingPhysicianSourceQuality } from '@/features/rayen-import/domain/rayenSyncSourceQuality';
import {
  assignProfessionalSpecialty,
  findProfessionalByRayenIdentity,
  mergeDiscoveredTreatingPhysicians,
  professionalCatalogKey,
  resolveVisibleTreatingPhysicianName,
} from '@/services/staff/treatingPhysicianCatalog';
import {
  dismissTreatingPhysician,
  isDismissedTreatingPhysician,
} from '@/shared/census/treatingPhysicianDismissal';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { PatientData } from '@/types/domain/patient';
import type { ProfessionalCatalogItem } from '@/types/domain/professionals';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('tabEncounterAuthorizationSleep', () => {
  const ORIGIN = 'https://hhr-hospitalizados.app';
  const TAB = { origin: ORIGIN, tab: { id: 44 } };
  const OTHER_TAB = { origin: ORIGIN, tab: { id: 45 } };

  type Authorization = {
    add: (sender: unknown, encounterId: string) => boolean;
    has: (sender: unknown, encounterId: string) => boolean;
    authorizeResponse: (
      sender: unknown,
      response: Promise<unknown>,
      select: (response: unknown) => unknown
    ) => Promise<unknown>;
    revoke: (sender: unknown) => Promise<boolean>;
    capture: (sender: unknown) => (encounterId: string) => boolean;
    ready: Promise<void>;
  };

  const source = readFileSync(
    resolveExtensionPath('clinico/tab-encounter-authorization.js'),
    'utf8'
  );

  /** Each call loads the script anew, as a worker waking up from sleep does. */
  const wakeWorker = (storage?: unknown): Authorization => {
    const context: Record<string, unknown> = {};
    context.self = context;
    context.Date = Date;
    vm.createContext(context);
    vm.runInContext(source, context);
    const factory = context.HhrTabEncounterAuthorization as {
      create: (options: unknown) => Authorization;
    };
    return factory.create({ trustedOrigins: new Set([ORIGIN]), storage });
  };

  const fakeSessionStorage = () => {
    let data: Record<string, unknown> = {};
    return {
      get: vi.fn(async (key: string) => ({ [key]: data[key] })),
      set: vi.fn(async (next: Record<string, unknown>) => {
        data = JSON.parse(JSON.stringify({ ...data, ...next }));
      }),
    };
  };

  describe('episode read grants while the extension worker sleeps', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-11-01T12:00:00Z'));
    });
    afterEach(() => vi.useRealTimers());

    it('keeps the grant of a capture after the worker wakes up', async () => {
      const storage = fakeSessionStorage();
      await wakeWorker(storage).authorizeResponse(
        TAB,
        Promise.resolve({ encounters: ['142040'] }),
        () => [{ encounterId: '142040' }]
      );
      const awake = wakeWorker(storage);
      await awake.ready;
      expect(awake.has(TAB, '142040')).toBe(true);
    });

    it('still limits the restored grant to its tab, its episode and its five minutes', async () => {
      const storage = fakeSessionStorage();
      wakeWorker(storage).add(TAB, '142040');
      const awake = wakeWorker(storage);
      await awake.ready;
      expect(awake.has(OTHER_TAB, '142040')).toBe(false);
      expect(awake.has(TAB, '999999')).toBe(false);

      vi.advanceTimersByTime(5 * 60 * 1000 + 1);
      const late = wakeWorker(storage);
      await late.ready;
      expect(late.has(TAB, '142040')).toBe(false);
    });

    it('forgets a grant that a failed capture revoked', async () => {
      const storage = fakeSessionStorage();
      const worker = wakeWorker(storage);
      worker.add(TAB, '142040');
      await worker.authorizeResponse(TAB, Promise.resolve({ error: 'sintético' }), () => null);
      const awake = wakeWorker(storage);
      await awake.ready;
      expect(awake.has(TAB, '142040')).toBe(false);
    });

    it('keeps a grant issued while the stored ones were still loading', async () => {
      const storage = fakeSessionStorage();
      wakeWorker(storage).add(TAB, '111111');
      const awake = wakeWorker(storage);
      awake.add(TAB, '222222');
      await awake.ready;
      expect(awake.has(TAB, '222222')).toBe(true);
    });

    it('denies, without failing, when session storage cannot be read', async () => {
      const worker = wakeWorker({
        get: vi.fn(async () => {
          throw new Error('sintético');
        }),
        set: vi.fn(async () => {
          throw new Error('sintético');
        }),
      });
      await worker.ready;
      expect(worker.has(TAB, '142040')).toBe(false);
      expect(worker.add(TAB, '142040')).toBe(true);
      expect(worker.has(TAB, '142040')).toBe(true);
    });
  });

  describe('HHR session revocation', () => {
    it('revokes only the trusted tab, persists across sleep and requires fresh evidence', async () => {
      const storage = fakeSessionStorage();
      const worker = wakeWorker(storage);
      await worker.ready;
      worker.add(TAB, '142040');
      worker.add(OTHER_TAB, '222222');
      expect(await worker.revoke({ origin: 'https://untrusted.invalid', tab: TAB.tab })).toBe(
        false
      );
      expect(worker.has(TAB, '142040')).toBe(true);
      expect(await worker.revoke(TAB)).toBe(true);
      expect(worker.has(TAB, '142040')).toBe(false);
      const awake = wakeWorker(storage);
      await awake.ready;
      expect(awake.has(TAB, '142040')).toBe(false);
      expect(awake.has(OTHER_TAB, '222222')).toBe(true);
      await awake.authorizeResponse(TAB, Promise.resolve({}), () => [{ encounterId: '333333' }]);
      expect(awake.has(TAB, '142040')).toBe(false);
      expect(awake.has(TAB, '333333')).toBe(true);
    });

    it('fences capture and verified discharge responses that finish after logout', async () => {
      const worker = wakeWorker(fakeSessionStorage());
      await worker.ready;
      let complete!: (value: unknown) => void;
      const response = new Promise(resolve => {
        complete = resolve;
      });
      const pending = worker.authorizeResponse(TAB, response, () => [{ encounterId: '142040' }]);
      const authorizeDischarge = worker.capture(TAB);
      await worker.revoke(TAB);
      complete({});
      await pending;
      expect(authorizeDischarge('142040')).toBe(false);
      expect(worker.has(TAB, '142040')).toBe(false);
      expect(worker.capture(TAB)('222222')).toBe(true);
    });

    it('does not resurrect storage read before a revocation while waking', async () => {
      let restore!: (value: unknown) => void;
      const storage = {
        get: () =>
          new Promise(resolve => {
            restore = resolve;
          }),
        set: vi.fn(async () => {}),
      };
      const worker = wakeWorker(storage);
      const revoked = worker.revoke(TAB);
      restore({
        hhrTabEncounterAuthorization: [
          [44, { encounterIds: ['142040'], expiresAt: Date.now() + 300000 }],
        ],
      });
      await revoked;
      expect(worker.has(TAB, '142040')).toBe(false);
      expect(storage.set).toHaveBeenLastCalledWith({ hhrTabEncounterAuthorization: [] });
    });
  });
});

describe('treatingPhysicianCatalog', () => {
  const snapshot: RayenCensusSnapshot = {
    capturedAt: '2026-07-30T12:00:00.000Z',
    facilityId: 1342,
    encounters: [
      {
        encounterId: '141336',
        run: '123456785',
        firstGivenName: 'Ana',
        firstFamilyName: 'Paciente',
        treatingPhysicianId: '7947',
        treatingPhysicianName: 'Angelica Vargas',
      },
    ],
    physicians: [{ practitionerId: '7947', displayName: 'Angelica Vargas' }],
  };

  const patient = (overrides: Partial<PatientData> = {}): PatientData => ({
    ...EMPTY_PATIENT,
    bedId: 'H1C1',
    patientName: 'Ana Paciente',
    rut: '12.345.678-5',
    specialty: 'Cirugía',
    ...overrides,
  });

  describe('treating physician catalog', () => {
    it('assigns a specialty by stable Rayen identity without changing other physicians', () => {
      const catalog: ProfessionalCatalogItem[] = [
        {
          name: 'Angelica Vargas',
          phone: '',
          rayenPractitionerId: '7947',
          source: 'rayen',
        },
        {
          name: 'Daniel Bahamonde',
          phone: '',
          specialty: 'Cirugía',
          rayenPractitionerId: '8001',
          source: 'rayen',
        },
      ];

      expect(assignProfessionalSpecialty(catalog, 'rayen:7947', 'Psiquiatría')).toEqual([
        { ...catalog[0], specialty: 'Psiquiatría' },
        catalog[1],
      ]);
      expect(catalog[0].specialty).toBeUndefined();
    });

    it('keeps same-name manual professionals independently addressable by phone', () => {
      const catalog: ProfessionalCatalogItem[] = [
        { name: 'Alex Soto', phone: '111' },
        { name: 'Alex Soto', phone: '222' },
      ];
      const firstKey = professionalCatalogKey(catalog[0]);
      const secondKey = professionalCatalogKey(catalog[1]);

      expect(firstKey).not.toBe(secondKey);
      expect(assignProfessionalSpecialty(catalog, secondKey, 'Cirugía')).toEqual([
        catalog[0],
        { ...catalog[1], specialty: 'Cirugía' },
      ]);
    });

    it('keeps three normalized names ambiguous and honors their stable ids', () => {
      const catalog = ['Álex Soto', 'ALEX  SOTO', 'alex soto'].map((name, index) => ({
        name,
        phone: '',
        rayenPractitionerId: String(index),
      }));
      expect(findProfessionalByRayenIdentity(catalog, undefined, 'Alex Soto')).toBeUndefined();
      expect(findProfessionalByRayenIdentity(catalog, '2', 'Alex Soto')).toBe(catalog[2]);
    });

    it('does not replace an unknown stable id with a same-name Rayen physician', () => {
      const catalog: ProfessionalCatalogItem[] = [
        {
          name: 'Alex Soto',
          phone: '',
          specialty: 'Cirugía',
          rayenPractitionerId: 'known-id',
          source: 'rayen',
        },
      ];

      expect(findProfessionalByRayenIdentity(catalog, 'different-id', 'Alex Soto')).toBeUndefined();
      expect(findProfessionalByRayenIdentity(catalog, undefined, 'Alex Soto')).toEqual(catalog[0]);
    });

    it('only presents physicians whose catalog entry has an assigned specialty', () => {
      const catalog: ProfessionalCatalogItem[] = [
        {
          name: 'Ariki Merino',
          phone: '',
          rayenPractitionerId: 'pending-specialty',
          source: 'rayen',
        },
        {
          name: 'Angelica Vargas',
          phone: '',
          specialty: 'Psiquiatría',
          rayenPractitionerId: '7947',
          source: 'rayen',
        },
      ];

      expect(
        resolveVisibleTreatingPhysicianName(catalog, 'pending-specialty', 'Ariki Merino')
      ).toBe('');
      expect(resolveVisibleTreatingPhysicianName(catalog, '7947', 'Nombre capturado')).toBe(
        'Angelica Vargas'
      );
      expect(resolveVisibleTreatingPhysicianName(catalog, 'unknown', 'Angelica Vargas')).toBe('');
    });

    it('discovers a physician once and preserves a locally configured specialty', () => {
      const current: ProfessionalCatalogItem[] = [
        {
          name: 'Angelica Vargas',
          phone: '',
          specialty: 'Psiquiatría',
          rayenPractitionerId: '7947',
          source: 'rayen',
        },
      ];

      expect(mergeDiscoveredTreatingPhysicians(current, snapshot.physicians ?? [])).toEqual({
        catalog: current,
        changed: false,
      });
    });

    it('updates a repeated Rayen id once without mutating the catalog used as the write base', () => {
      const original = {
        name: 'Anterior',
        phone: '123',
        specialty: 'Cirugía',
        rayenPractitionerId: '1',
      };
      const manual = { name: 'Manual', phone: '' };
      const result = mergeDiscoveredTreatingPhysicians(
        [original, manual],
        [
          { practitionerId: '1', displayName: 'Nuevo' },
          { practitionerId: '2', displayName: 'Provisorio' },
          { practitionerId: '2', displayName: 'Definitivo' },
        ]
      );
      expect(original.name).toBe('Anterior');
      expect(result.catalog).toEqual([
        { name: 'Definitivo', phone: '', rayenPractitionerId: '2', source: 'rayen' },
        manual,
        { ...original, name: 'Nuevo', source: 'rayen' },
      ]);
      expect(result.catalog[1]).toBe(manual);
    });

    it('keeps a same-name manual entry separate from a newly discovered Rayen identity', () => {
      const result = mergeDiscoveredTreatingPhysicians(
        [{ name: 'Angelica Vargas', phone: '123', specialty: 'Psiquiatría' }],
        snapshot.physicians ?? []
      );

      expect(result.changed).toBe(true);
      expect(result.catalog).toEqual(
        expect.arrayContaining([
          {
            name: 'Angelica Vargas',
            phone: '123',
            specialty: 'Psiquiatría',
          },
          expect.objectContaining({
            name: 'Angelica Vargas',
            rayenPractitionerId: '7947',
            source: 'rayen',
          }),
        ])
      );
    });

    it('preserves a name-only manual physician when Rayen has no assignment', () => {
      const current = patient({
        treatingPhysicianId: undefined,
        treatingPhysicianName: 'Médico manual',
        specialty: 'Cirugía',
      });
      const incoming = patient({
        treatingPhysicianId: undefined,
        treatingPhysicianName: undefined,
        specialty: '',
      });

      expect(diffSyncablePatientFields(current, incoming)).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'treatingPhysicianName' })])
      );
    });

    it('enriches the planning snapshot from the stable id', () => {
      const enriched = enrichSnapshotWithTreatingPhysicianSpecialties(snapshot, [
        {
          name: 'Nombre distinto permitido',
          phone: '',
          specialty: 'Psiquiatría',
          rayenPractitionerId: '7947',
        },
      ]);

      expect(enriched.encounters[0].treatingPhysicianSpecialty).toBe('Psiquiatría');
    });

    it('restores a missing display name from the persistent catalog using the stable id', () => {
      const missingNameSnapshot: RayenCensusSnapshot = {
        ...snapshot,
        encounters: [{ ...snapshot.encounters[0], treatingPhysicianName: undefined }],
      };
      const enriched = enrichSnapshotWithTreatingPhysicianSpecialties(missingNameSnapshot, [
        {
          name: 'Angelica Vargas',
          phone: '',
          specialty: 'Psiquiatría',
          rayenPractitionerId: '7947',
        },
      ]);

      expect(enriched.encounters[0]).toMatchObject({
        treatingPhysicianName: 'Angelica Vargas',
        treatingPhysicianSpecialty: 'Psiquiatría',
      });
      expect(summarizeTreatingPhysicianSourceQuality(missingNameSnapshot, enriched)).toEqual({
        encounters: 1,
        catalogEntries: 1,
        assignedEncounters: 1,
        sourceResolvedNames: 0,
        plannedResolvedNames: 1,
      });
    });

    it('converts the legacy internal-medicine catalog label to the HHR census label', () => {
      const enriched = enrichSnapshotWithTreatingPhysicianSpecialties(snapshot, [
        {
          name: 'Angelica Vargas',
          phone: '',
          specialty: 'Medicina Interna',
          rayenPractitionerId: '7947',
        },
      ]);

      expect(enriched.encounters[0].treatingPhysicianSpecialty).toBe('Med Interna');
    });

    it('never erases a manual specialty when the physician mapping is pending', () => {
      const current = patient({
        treatingPhysicianId: 'old',
        treatingPhysicianName: 'Médico anterior',
        specialty: 'Cirugía',
      });
      const incoming = patient({
        treatingPhysicianId: '7947',
        treatingPhysicianName: 'Angelica Vargas',
        specialty: '',
      });
      const changes = diffSyncablePatientFields(current, incoming);

      expect(changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'treatingPhysicianId', to: '7947' }),
          expect.objectContaining({ field: 'treatingPhysicianName', to: 'Angelica Vargas' }),
        ])
      );
      expect(changes.some(change => change.field === 'specialty')).toBe(false);
    });

    it('keeps an HHR specialty when Rayen changes the treating physician and its mapping', () => {
      const current = patient({
        treatingPhysicianId: 'old',
        treatingPhysicianName: 'Médico anterior',
        specialty: 'Cirugía',
      });
      const incoming = patient({
        treatingPhysicianId: '7947',
        treatingPhysicianName: 'Angelica Vargas',
        specialty: 'Psiquiatría',
      });
      const changes = diffSyncablePatientFields(current, incoming);

      expect(changes).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'treatingPhysicianId', to: '7947' }),
          expect.objectContaining({ field: 'treatingPhysicianName', to: 'Angelica Vargas' }),
        ])
      );
      expect(changes.some(change => change.field === 'specialty')).toBe(false);
    });

    it('leaves an empty HHR specialty to server decisions despite the physician mapping', () => {
      const changes = diffSyncablePatientFields(
        patient({ specialty: '' }),
        patient({
          treatingPhysicianId: '7947',
          treatingPhysicianName: 'Angelica Vargas',
          specialty: 'Psiquiatría',
        })
      );

      expect(changes.some(change => change.field === 'specialty')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({ field: 'treatingPhysicianId', to: '7947' })
      );
    });

    it('does not erase a verified name when the same stable id is temporarily unresolved', () => {
      const current = patient({
        treatingPhysicianId: '7947',
        treatingPhysicianName: 'Angelica Vargas',
      });
      const incoming = patient({
        treatingPhysicianId: '7947',
        treatingPhysicianName: undefined,
      });

      expect(diffSyncablePatientFields(current, incoming)).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'treatingPhysicianName' })])
      );
    });
  });
});

describe('treatingPhysicianDismissal', () => {
  const patient = DataFactory.createMockPatient('R1', {
    clinicalEpisodeId: 'episode-a',
    treatingPhysicianId: 'physician-a',
    treatingPhysicianName: 'Médica A',
  });
  const dismissed = { ...patient, ...dismissTreatingPhysician(patient) };

  describe('episode-scoped treating physician dismissal', () => {
    it('does not reintroduce the same Rayen physician on repeated sync', () => {
      expect(isDismissedTreatingPhysician(dismissed, patient)).toBe(true);
      expect(diffSyncablePatientFields(dismissed, patient)).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'treatingPhysicianId' })])
      );
      expect(mergeSyncablePatient(dismissed, patient)).toMatchObject({
        treatingPhysicianId: undefined,
        treatingPhysicianName: undefined,
      });
    });

    it('accepts a different practitioner, even when the display name is unchanged', () => {
      const replacement = { ...patient, treatingPhysicianId: 'physician-b' };
      expect(isDismissedTreatingPhysician(dismissed, replacement)).toBe(false);
      expect(mergeSyncablePatient(dismissed, replacement).treatingPhysicianId).toBe('physician-b');
    });

    it('keeps a replacement physician if Rayen sends the dismissed physician again', () => {
      const manuallyReassigned = {
        ...dismissed,
        treatingPhysicianId: 'physician-b',
        treatingPhysicianName: 'Médico B',
      };
      expect(mergeSyncablePatient(manuallyReassigned, patient)).toMatchObject({
        treatingPhysicianId: 'physician-b',
        treatingPhysicianName: 'Médico B',
      });
    });

    it('does not hide a physician in a different clinical episode', () => {
      const nextEpisode = { ...patient, clinicalEpisodeId: 'episode-b' };
      expect(isDismissedTreatingPhysician(dismissed, nextEpisode)).toBe(false);
      expect(diffSyncablePatientFields(dismissed, nextEpisode)).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'treatingPhysicianId' })])
      );
    });

    it('uses the normalized name when Rayen has no stable practitioner id', () => {
      const nameOnly = { ...patient, treatingPhysicianId: undefined };
      const withoutId = { ...nameOnly, ...dismissTreatingPhysician(nameOnly) };
      expect(
        isDismissedTreatingPhysician(withoutId, {
          ...nameOnly,
          treatingPhysicianName: ' médica   a ',
        })
      ).toBe(true);
    });

    it('does not create a durable dismissal without a stable episode ID', () => {
      const withoutEpisode = { ...patient, clinicalEpisodeId: undefined };
      expect(dismissTreatingPhysician(withoutEpisode)).toEqual({
        treatingPhysicianId: undefined,
        treatingPhysicianName: undefined,
      });
      expect(isDismissedTreatingPhysician(dismissed, withoutEpisode)).toBe(false);
    });

    it('matches the same physician when Rayen changes between ID-only and name-only data', () => {
      const idOnly = { ...patient, treatingPhysicianName: undefined };
      const dismissedIdOnly = {
        ...idOnly,
        ...dismissTreatingPhysician(idOnly, { name: 'Médica A' }),
      };
      expect(
        isDismissedTreatingPhysician(dismissedIdOnly, {
          ...patient,
          treatingPhysicianId: undefined,
        })
      ).toBe(true);

      const nameOnly = { ...patient, treatingPhysicianId: undefined };
      const dismissedNameOnly = {
        ...nameOnly,
        ...dismissTreatingPhysician(nameOnly, { practitionerId: 'physician-a' }),
      };
      expect(
        isDismissedTreatingPhysician(dismissedNameOnly, {
          ...patient,
          treatingPhysicianName: undefined,
        })
      ).toBe(true);
    });

    it('keeps both source and catalog name aliases for temporary ID loss', () => {
      const withAliases = {
        ...patient,
        ...dismissTreatingPhysician(patient, { name: 'Dra. Médica A' }),
      };
      expect(
        isDismissedTreatingPhysician(withAliases, {
          ...patient,
          treatingPhysicianId: undefined,
        })
      ).toBe(true);
      expect(
        isDismissedTreatingPhysician(withAliases, {
          ...patient,
          treatingPhysicianId: undefined,
          treatingPhysicianName: 'Dra. Médica A',
        })
      ).toBe(true);
    });
  });
});
