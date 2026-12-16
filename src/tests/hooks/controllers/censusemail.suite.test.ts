import {
  buildRecipientSyncPayload,
  resolveRecipientListForSelection,
  resolveDeferredRecipientSyncInput,
  resolveStoredRecipientSelection,
  shouldSkipRecipientSync,
} from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import { readPreviousCensus } from '@/features/census/hooks/censusPromptController';
import {
  appendClinicalEvent,
  buildAddedClinicalEvent,
  buildClinicalEventAuditPayload,
  buildClinicalEventSuccessFeedback,
  removeClinicalEventFromList,
  updateClinicalEventList,
} from '@/features/handoff/controllers/handoffViewController';
import {
  buildClinicalCribPatch,
  resolveMotherLabel,
} from '@/hooks/controllers/clinicalCribController';
import { resolveDailyRecordBootstrapPhase } from '@/hooks/controllers/dailyRecordBootstrapController';
import {
  createDailyRecordQueryOptions,
  getDailyRecordQueryKey,
} from '@/hooks/controllers/dailyRecordQueryController';
import {
  createDailyRecordReadResult,
  createUnavailableDailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import type {
  DailyRecordQueryResult,
  DailyRecordReadResult,
} from '@/services/repositories/contracts/dailyRecordQueries';
import { createNotFoundDailyRecordReadResult } from '@/services/repositories/dailyRecordReadResultController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { readDailyRecordQuery } from '@/tests/utils/readDailyRecordQuery';
import type { ClinicalEvent, PatientData } from '@/types/domain/patient';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

describe('censusEmailRecipientSelectionController', () => {
  describe('censusEmailRecipientSelectionController', () => {
    it('restores local recipients and active list id when stored values exist', () => {
      expect(resolveStoredRecipientSelection(['Local@Test.com'], 'custom-list')).toEqual({
        recipients: ['local@test.com'],
        recipientsSource: 'local',
        activeRecipientListId: 'custom-list',
      });
    });

    it('falls back to defaults when stored recipients are missing or invalid', () => {
      expect(resolveStoredRecipientSelection(null)).toEqual({
        recipients: [],
        recipientsSource: 'default',
        activeRecipientListId: 'census-default',
      });

      expect(resolveStoredRecipientSelection(['', '   '], null)).toEqual({
        recipients: [],
        recipientsSource: 'default',
        activeRecipientListId: 'census-default',
      });
    });
  });
});
describe('censusEmailRecipientSyncController', () => {
  describe('censusEmailRecipientSyncController', () => {
    it('skips sync when user cannot manage or recipients did not change', () => {
      expect(
        shouldSkipRecipientSync({
          canManageGlobalRecipientLists: false,
          recipientsReady: true,
          recipients: ['a@test.com'],
          lastRemoteRecipients: ['b@test.com'],
        })
      ).toBe(true);

      expect(
        shouldSkipRecipientSync({
          canManageGlobalRecipientLists: true,
          recipientsReady: true,
          recipients: ['a@test.com'],
          lastRemoteRecipients: ['a@test.com'],
        })
      ).toBe(true);
    });

    it('resolves active list and builds sync payload', () => {
      const activeList = resolveRecipientListForSelection(
        [
          { id: 'census-default', name: 'Base', description: null },
          { id: 'sec', name: 'Sec', description: 'd' },
        ] as never,
        'sec'
      );

      expect(activeList?.id).toBe('sec');

      const payload = buildRecipientSyncPayload({
        activeList: activeList as never,
        recipients: ['nuevo@test.com'],
        actor: { uid: 'u1', email: 'admin@test.com' },
      });

      expect(payload.listId).toBe('sec');
      expect(payload.updatedByEmail).toBe('admin@test.com');
      expect(payload.recipients).toEqual(['nuevo@test.com']);
    });

    it('returns deferred sync input only when the sync should really run', () => {
      expect(
        resolveDeferredRecipientSyncInput({
          canManageGlobalRecipientLists: false,
          recipientsReady: true,
          recipients: ['a@test.com'],
          lastRemoteRecipients: ['b@test.com'],
          recipientLists: [],
          activeRecipientListId: 'census-default',
          actor: null,
        })
      ).toBeNull();

      expect(
        resolveDeferredRecipientSyncInput({
          canManageGlobalRecipientLists: true,
          recipientsReady: true,
          recipients: ['a@test.com'],
          lastRemoteRecipients: ['b@test.com'],
          recipientLists: [{ id: 'census-default', name: 'Base', description: null }] as never,
          activeRecipientListId: 'census-default',
          actor: { uid: 'u1', email: 'admin@test.com' },
        })
      ).toEqual({
        canManageGlobalRecipientLists: true,
        recipientsReady: true,
        recipients: ['a@test.com'],
        lastRemoteRecipients: ['b@test.com'],
        recipientLists: [{ id: 'census-default', name: 'Base', description: null }],
        activeRecipientListId: 'census-default',
        actor: { uid: 'u1', email: 'admin@test.com' },
      });
    });
  });
});

describe('censusPromptController', () => {
  const yesterday = '2026-02-12';
  const missing = {
    ...createNotFoundDailyRecordReadResult(yesterday, 'missing'),
    serverConfirmed: true,
  };
  it.each([
    [missing, 'missing'],
    [{ ...missing, serverConfirmed: false }, 'unavailable'],
    [createUnavailableDailyRecordReadResult(yesterday), 'unavailable'],
    [{ ...missing, record: DataFactory.createMockDailyRecord('2026-02-10') }, 'unavailable'],
    [{ ...missing, record: DataFactory.createMockDailyRecord(yesterday) }, 'available'],
  ] as const)(
    'requires proof of the adjacent source or its absence (%#)',
    async (remote, status) => {
      const reader = {
        getLocalForDate: vi.fn().mockResolvedValue(null),
        getForDateWithMeta: vi.fn().mockResolvedValue(remote),
      };
      expect(await readPreviousCensus('2026-02-13', reader)).toEqual(
        status === 'available' ? { status, date: yesterday } : { status }
      );
      expect(reader.getForDateWithMeta).toHaveBeenCalledExactlyOnceWith(yesterday);
    }
  );
});

describe('clinicalCribController', () => {
  describe('clinicalCribController', () => {
    const mother = {
      bedId: 'R1',
      patientName: 'Madre Base',
      firstName: 'Ana',
      lastName: 'Perez',
      secondLastName: 'Diaz',
      rut: '1-9',
      age: '30',
      pathology: 'Dx',
      specialty: Specialty.GINECOBSTETRICIA,
      status: PatientStatus.ESTABLE,
      admissionDate: '2026-03-17',
      hasWristband: true,
      devices: [],
      surgicalComplication: false,
      isUPC: false,
      isBlocked: false,
      bedMode: 'Cama',
      hasCompanionCrib: false,
    } as PatientData;

    it('resolves mother label from name parts and builds crib patch', () => {
      expect(resolveMotherLabel(mother)).toBe('Ana Perez Diaz');
      expect(buildClinicalCribPatch('R1', mother)).toEqual(
        expect.objectContaining({
          'beds.R1.clinicalCrib': expect.objectContaining({
            bedMode: 'Cuna',
            identityStatus: 'provisional',
            patientName: 'RN de Ana Perez Diaz',
            clinicalEpisodeId: expect.stringMatching(/^ep_/),
          }),
          'beds.R1.hasCompanionCrib': false,
        })
      );
    });
  });
});

describe('clinicalEventFeedbackController', () => {
  describe('clinicalEventFeedbackController', () => {
    it('builds a debounced audit payload for clinical event mutations', () => {
      expect(
        buildClinicalEventAuditPayload('CLINICAL_EVENT_ADDED', 'R1', 'Broncoscopía', '2026-03-17')
      ).toEqual({
        action: 'CLINICAL_EVENT_ADDED',
        entityType: 'patient',
        entityId: 'R1',
        details: { event: 'Broncoscopía' },
        patientRut: 'R1',
        recordDate: '2026-03-17',
        authors: undefined,
        waitMs: 10000,
      });
    });

    it('builds success feedback for added clinical events', () => {
      expect(buildClinicalEventSuccessFeedback('Cultivo')).toEqual({
        title: 'Evento agregado',
        description: 'Se ha registrado el evento: Cultivo',
      });
    });
  });
});

describe('clinicalEventMutationController', () => {
  describe('clinicalEventMutationController', () => {
    const existingEvent: ClinicalEvent = {
      id: 'evt-1',
      name: 'Cultivo',
      date: '2026-03-17',
      note: 'Inicial',
      createdAt: '2026-03-17T10:00:00.000Z',
    };

    it('builds a clinical event with generated id and timestamp', () => {
      expect(
        buildAddedClinicalEvent(
          { name: 'Broncoscopía', date: '2026-03-17', note: 'Sin incidentes' },
          () => 'evt-2',
          () => '2026-03-17T11:00:00.000Z'
        )
      ).toEqual({
        id: 'evt-2',
        name: 'Broncoscopía',
        date: '2026-03-17',
        note: 'Sin incidentes',
        createdAt: '2026-03-17T11:00:00.000Z',
      });
    });

    it('appends and updates clinical events immutably', () => {
      const appended = appendClinicalEvent(
        { clinicalEvents: [existingEvent] },
        {
          ...existingEvent,
          id: 'evt-2',
        }
      );
      expect(appended).toHaveLength(2);

      const updated = updateClinicalEventList({ clinicalEvents: [existingEvent] }, 'evt-1', {
        note: 'Actualizado',
      });
      expect(updated[0]?.note).toBe('Actualizado');
    });

    it('removes an event and reports the deleted entry', () => {
      const result = removeClinicalEventFromList({ clinicalEvents: [existingEvent] }, 'evt-1');

      expect(result.nextEvents).toEqual([]);
      expect(result.deletedEvent?.id).toBe('evt-1');
    });
  });
});

describe('dailyRecordAbsenceProvenance', () => {
  const date = '2026-10-18';
  const phase = (result: DailyRecordQueryResult, fetching = false, selected = date) =>
    resolveDailyRecordBootstrapPhase({
      remoteSyncStatus: 'ready',
      record: result.record,
      runtime: result.runtime,
      gracePeriodExpired: false,
      currentDateString: selected,
      isFetching: fetching,
    });

  describe('absence evidence across local cache, Firebase and bootstrap', () => {
    it('never converts a local-only miss to an empty census when remote auth becomes ready', async () => {
      const reader = {
        getForDateWithMeta: vi
          .fn()
          .mockResolvedValue(createNotFoundDailyRecordReadResult(date, 'not_requested')),
      };
      const result = await readDailyRecordQuery(reader, date, false);
      expect(result.runtime.availabilityState).toBe('unconfirmed_missing');
      expect(phase(result)).toBe('remote_record_bootstrapping');
    });
    it('keeps loading while remote data is pending and goes directly to the populated register', async () => {
      let release!: (value: DailyRecordReadResult) => void;
      const reader = {
        getForDateWithMeta: vi
          .fn()
          .mockImplementationOnce(async () =>
            createNotFoundDailyRecordReadResult(date, 'not_requested')
          )
          .mockImplementationOnce(
            () =>
              new Promise<DailyRecordReadResult>(resolve => {
                release = resolve;
              })
          ),
      };
      const local = await readDailyRecordQuery(reader, date, false);
      const pending = readDailyRecordQuery(reader, date, true);
      expect(phase(local, true)).toBe('remote_record_bootstrapping');
      release(
        createDailyRecordReadResult(date, DataFactory.createMockDailyRecord(date), 'firestore')
      );
      expect(phase(await pending)).toBe('record_ready');
    });
    it('requires settled, authoritative absence for the exact selected date', async () => {
      const reader = {
        getForDateWithMeta: vi.fn().mockResolvedValue({
          ...createNotFoundDailyRecordReadResult(date, 'missing'),
          serverConfirmed: true,
        }),
      };
      const confirmed = await readDailyRecordQuery(reader, date, true);
      expect(phase(confirmed)).toBe('confirmed_empty');
      expect(phase(confirmed, true)).toBe('remote_record_bootstrapping');
      expect(phase(confirmed, false, '2026-10-19')).toBe('remote_record_bootstrapping');
      const unconfirmed = await readDailyRecordQuery(
        {
          getForDateWithMeta: vi
            .fn()
            .mockResolvedValue(createNotFoundDailyRecordReadResult(date, 'missing')),
        },
        date,
        true
      );
      expect(phase(unconfirmed)).toBe('remote_record_bootstrapping');
      expect(
        phase({ ...confirmed, runtime: { ...confirmed.runtime, conflictSummary: null } })
      ).toBe('remote_record_bootstrapping');
    });
    it('rejects cached absence after failed revalidation until a successful read', async () => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const reader = {
        getForDateWithMeta: vi.fn().mockResolvedValue({
          ...createNotFoundDailyRecordReadResult(date, 'missing'),
          serverConfirmed: true,
        }),
      };
      const options = {
        ...createDailyRecordQueryOptions(reader, date, client, true),
        staleTime: 0,
      };
      const currentPhase = () => {
        const state = client.getQueryState<DailyRecordQueryResult>(options.queryKey)!;
        return resolveDailyRecordBootstrapPhase({
          remoteSyncStatus: 'ready',
          currentDateString: date,
          record: state.data!.record,
          runtime: state.data!.runtime,
          gracePeriodExpired: false,
          isFetching: state.fetchStatus !== 'idle',
          isError: state.status === 'error',
        });
      };
      try {
        await client.fetchQuery(options);
        expect(currentPhase()).toBe('confirmed_empty');
        reader.getForDateWithMeta.mockRejectedValueOnce(new Error('synthetic remote outage'));
        await expect(client.fetchQuery(options)).rejects.toThrow('synthetic remote outage');
        expect(
          client.getQueryData<DailyRecordQueryResult>(options.queryKey)?.runtime.availabilityState
        ).toBe('confirmed_missing');
        expect(currentPhase()).toBe('remote_record_timeout');
        await client.fetchQuery(options);
        expect(currentPhase()).toBe('confirmed_empty');
      } finally {
        client.clear();
      }
    });
    it('does not let an older in-flight absence erase a newer realtime record', async () => {
      const client = new QueryClient();
      let release!: (value: DailyRecordReadResult) => void;
      const reader = {
        getForDateWithMeta: vi.fn(
          () =>
            new Promise<DailyRecordReadResult>(resolve => {
              release = resolve;
            })
        ),
      };
      const pending = createDailyRecordQueryOptions(reader, date, client).queryFn();
      const record = DataFactory.createMockDailyRecord(date);
      const fresh = await readDailyRecordQuery(
        {
          getForDateWithMeta: vi
            .fn()
            .mockResolvedValue(createDailyRecordReadResult(date, record, 'firestore')),
        },
        date
      );
      client.setQueryData(getDailyRecordQueryKey(date), fresh);
      release(createNotFoundDailyRecordReadResult(date, 'missing'));
      expect((await pending).record).toEqual(record);
      client.clear();
    });
  });
});
