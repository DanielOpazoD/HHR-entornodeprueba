import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAdminMock,
  createDailyRecordWriteAuthorityFunctions,
  makeContext,
  makeRecord,
} from '@/tests/functions/dailyRecordWriteAuthorityFunctions.test-support';

describe('dailyRecordWriteAuthorityFunctions', () => {
  // The records belong to 2026-05-13: the clock sits inside the nurse editing window.
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-05-13T12:00:00.000Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('writes daily records in a transaction after clinical authority validation', async () => {
    const { admin, set, docRef, historySet, telemetryAdd } = createAdminMock({
      remoteData: {
        date: '2026-05-13',
        lastUpdated: '2026-05-13T10:00:00.000Z',
        beds: {},
      },
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    const result = await functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        date: '2026-05-13',
        expectedLastUpdated: '2026-05-13T10:00:00.000Z',
        mode: 'enforced',
        origin: 'outbox',
        syncContract: {
          expectedVersion: '2026-05-13T10:00:00.000Z',
          changedPaths: ['beds.R1.pathology'],
        },
        record: makeRecord(),
      },
      ...makeContext(),
    });

    // El historial se escribe después del commit, fuera de la transacción.
    expect(historySet).toHaveBeenCalledWith(
      expect.objectContaining({
        date: '2026-05-13',
        snapshotTimestamp: expect.anything(),
      })
    );
    expect(set).toHaveBeenCalledWith(
      docRef,
      expect.objectContaining({
        date: '2026-05-13',
        beds: expect.objectContaining({
          R1: expect.objectContaining({ clinicalEpisodeId: 'ep-uno' }),
        }),
        lastUpdated: expect.anything(),
      })
    );
    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        date: '2026-05-13',
        mode: 'enforced',
        authorityStatus: 'ok',
        coverage: {
          activePatients: 1,
          canonicalEpisodeIds: 1,
          fallbackEpisodeKeys: 0,
          degenerateFallbackEpisodeKeys: 0,
        },
        violations: [],
      })
    );
    expect(telemetryAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        service: 'dailyRecordWriteAuthority',
        operation: 'saveDailyRecordWithClinicalAuthority',
        status: 'success',
        context: expect.objectContaining({
          date: '2026-05-13',
          mode: 'enforced',
          origin: 'outbox',
          authorityStatus: 'ok',
          violationTypes: '',
          changedPathsCount: 1,
          activePatients: 1,
          canonicalEpisodeIds: 1,
          fallbackEpisodeKeys: 0,
          degenerateFallbackEpisodeKeys: 0,
        }),
      })
    );
    expect(JSON.stringify(telemetryAdd.mock.calls[0]?.[0])).not.toContain('11.111.111-1');
    expect(JSON.stringify(telemetryAdd.mock.calls[0]?.[0])).not.toContain('Paciente Uno');
  });

  it('applies partial patches inside the authority transaction against the current remote record', async () => {
    const { admin, set, update, docRef, historySet, telemetryAdd } = createAdminMock({
      remoteData: {
        ...makeRecord(),
        lastUpdated: '2026-05-13T10:00:05.000Z',
        meta: {
          revision: 4,
          lastMutationId: 'previous-mutation',
        },
        beds: {
          R1: {
            ...makeRecord().beds.R1,
            pathology: 'Diagnostico remoto base',
            status: 'Grave',
          },
        },
      },
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('nurse_hospital'),
    });

    const result = await functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        date: '2026-05-13',
        expectedLastUpdated: '2026-05-13T10:00:05.000Z',
        mode: 'enforced',
        origin: 'direct_partial_update',
        syncContract: {
          expectedVersion: '2026-05-13T10:00:05.000Z',
          changedPaths: ['beds.R1.pathology'],
          mutationId: 'mutation-1',
          clientId: 'client-1',
          tabId: 'tab-1',
        },
        patch: {
          'beds.R1.pathology': 'Diagnostico local nuevo',
        },
      },
      ...makeContext(),
    });

    // El historial se escribe después del commit, fuera de la transacción.
    expect(historySet).toHaveBeenCalledWith(
      expect.objectContaining({
        date: '2026-05-13',
        snapshotTimestamp: expect.anything(),
      })
    );
    // La transacción escribe sólo los paths tocados (update), no el registro completo.
    expect(update).toHaveBeenCalledWith(
      docRef,
      expect.objectContaining({
        date: '2026-05-13',
        'beds.R1.pathology': 'Diagnostico local nuevo',
        meta: expect.objectContaining({
          revision: 5,
          lastMutationId: 'mutation-1',
          lastWriterClientId: 'client-1',
          lastWriterTabId: 'tab-1',
          lastChangedPaths: ['beds.R1.pathology'],
        }),
        lastUpdated: expect.anything(),
      })
    );
    expect(set).not.toHaveBeenCalledWith(docRef, expect.anything());
    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        date: '2026-05-13',
        mode: 'enforced',
        authorityStatus: 'ok',
        revision: 5,
        mutationId: 'mutation-1',
      })
    );
    expect(telemetryAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'patchDailyRecordWithClinicalAuthority',
        status: 'success',
        context: expect.objectContaining({
          changedPathsCount: 1,
          mutationId: 'mutation-1',
        }),
      })
    );
  });

  it('applies Qx and derived UPC bed type patches inside the authority transaction', async () => {
    const { admin, update, docRef } = createAdminMock({
      remoteData: {
        ...makeRecord(),
        bedTypeOverrides: {},
        beds: {
          R1: {
            ...makeRecord().beds.R1,
            surgicalComplication: false,
            isUPC: false,
          },
        },
      },
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('nurse_hospital'),
    });

    await functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        date: '2026-05-13',
        expectedLastUpdated: '2026-05-13T10:00:00.000Z',
        mode: 'enforced',
        origin: 'direct_partial_update',
        syncContract: {
          expectedVersion: '2026-05-13T10:00:00.000Z',
          changedPaths: [
            'beds.R1.surgicalComplication',
            'beds.R1.upcChecklist',
            'beds.R1.isUPC',
            'bedTypeOverrides.R1',
          ],
          mutationId: 'mutation-upc-qx-1',
        },
        patch: {
          'beds.R1.surgicalComplication': true,
          'beds.R1.upcChecklist': {
            uciCriteria: ['uci_vmi'],
            utiCriteria: [],
            classification: 'UPC_UCI',
            evaluatedAt: '2026-05-13T10:05:00.000Z',
          },
          'beds.R1.isUPC': true,
          'bedTypeOverrides.R1': 'UCI',
        },
      },
      ...makeContext(),
    });

    expect(update).toHaveBeenCalledWith(
      docRef,
      expect.objectContaining({
        'beds.R1.surgicalComplication': true,
        'beds.R1.isUPC': true,
        'beds.R1.upcChecklist': expect.objectContaining({
          classification: 'UPC_UCI',
        }),
        'bedTypeOverrides.R1': 'UCI',
      })
    );
  });

  it('rejects non-clinical census paths for roles without structural edit authority', async () => {
    const { admin, set } = createAdminMock({
      remoteData: makeRecord(),
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('doctor_urgency'),
    });

    await expect(
      functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          expectedLastUpdated: makeRecord().lastUpdated,
          date: '2026-05-13',
          mode: 'enforced',
          origin: 'direct_partial_update',
          patch: {
            'beds.R1.patientName': 'Nombre alterado desde callable',
          },
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'invalid-argument',
    });

    expect(set).not.toHaveBeenCalled();
  });

  it('rejects authority patches for beds that are not present in the current remote record', async () => {
    const { admin, set } = createAdminMock({
      remoteData: makeRecord(),
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('doctor_urgency'),
    });

    await expect(
      functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          expectedLastUpdated: makeRecord().lastUpdated,
          date: '2026-05-13',
          mode: 'enforced',
          origin: 'direct_partial_update',
          patch: {
            'beds.R9.pathology': 'Diagnostico en cama inexistente',
          },
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
    });

    expect(set).not.toHaveBeenCalled();
  });

  it('rejects partial authority patches when expectedLastUpdated is older than the remote record', async () => {
    const { admin, set } = createAdminMock({
      remoteData: {
        ...makeRecord(),
        lastUpdated: '2026-05-13T10:30:00.000Z',
        beds: {
          R1: {
            ...makeRecord().beds.R1,
            pathology: 'Diagnostico remoto actualizado',
          },
        },
      },
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('nurse_hospital'),
    });

    await expect(
      functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          date: '2026-05-13',
          expectedLastUpdated: '2026-05-13T10:00:00.000Z',
          mode: 'enforced',
          origin: 'direct_partial_update',
          patch: {
            'beds.R1.pathology': 'Diagnostico stale desde cliente',
          },
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'aborted',
    });

    expect(set).not.toHaveBeenCalled();
  });

  it('rejects partial authority patches when baseRevision is stale', async () => {
    const { admin, set } = createAdminMock({
      remoteData: {
        ...makeRecord(),
        lastUpdated: '2026-05-13T10:00:00.000Z',
        meta: {
          revision: 8,
        },
      },
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('nurse_hospital'),
    });

    await expect(
      functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          date: '2026-05-13',
          expectedLastUpdated: '2026-05-13T10:00:00.000Z',
          mode: 'enforced',
          origin: 'direct_partial_update',
          syncContract: {
            expectedVersion: '2026-05-13T10:00:00.000Z',
            baseRevision: 7,
            changedPaths: ['beds.R1.pathology'],
            mutationId: 'stale-revision-mutation',
          },
          patch: {
            'beds.R1.pathology': 'Diagnostico con revision obsoleta',
          },
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'aborted',
      message: expect.stringContaining('revision_mismatch'),
    });

    expect(set).not.toHaveBeenCalled();
  });

  it('rejects full saves that duplicate an active clinical episode', async () => {
    const { admin, set } = createAdminMock();
    const record = makeRecord();
    record.beds.R2 = {
      ...record.beds.R1,
      bedId: 'R2',
    };
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          expectedLastUpdated: makeRecord().lastUpdated,
          date: '2026-05-13',
          record,
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
    });

    expect(set).not.toHaveBeenCalled();
  });

  it('rejects stale expected versions inside the transaction', async () => {
    const { admin, set } = createAdminMock({
      remoteData: {
        date: '2026-05-13',
        lastUpdated: '2026-05-13T10:30:00.000Z',
        beds: {},
      },
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          date: '2026-05-13',
          expectedLastUpdated: '2026-05-13T10:00:00.000Z',
          record: makeRecord(),
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'aborted',
    });

    expect(set).not.toHaveBeenCalled();
  });

  it('rejects viewer role even when authenticated', async () => {
    const { admin, set } = createAdminMock();
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('viewer'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          expectedLastUpdated: makeRecord().lastUpdated,
          date: '2026-05-13',
          record: makeRecord(),
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'permission-denied',
    });

    expect(set).not.toHaveBeenCalled();
  });

  it('rejects non-admin roles (doctor_urgency, doctor_specialist, editor) patching closed historical days', async () => {
    for (const role of ['doctor_urgency', 'doctor_specialist', 'editor'] as const) {
      const { admin, set } = createAdminMock({
        remoteData: {
          ...makeRecord(),
          date: '2026-01-10',
          lastUpdated: '2026-01-10T10:00:00.000Z',
        },
      });
      const functionsApi = createDailyRecordWriteAuthorityFunctions({
        firestore: admin.firestore(),
        Timestamp: admin.firestore.Timestamp,
        resolveRoleForEmail: vi.fn().mockResolvedValue(role),
      });

      await expect(
        functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
          data: {
            expectedLastUpdated: '2026-01-10T10:00:00.000Z',
            date: '2026-01-10',
            mode: 'enforced',
            origin: 'direct_partial_update',
            patch: { 'beds.R1.pathology': 'Cambio historico indebido' },
          },
          ...makeContext(),
        })
      ).rejects.toMatchObject({
        code: 'permission-denied',
      });
      expect(set).not.toHaveBeenCalled();
    }
  });

  it('strips parenthesized patient names from errorMessage stored in functionsTelemetry', async () => {
    const emptyRecord = {
      ...makeRecord(),
      beds: { R1: { bedId: 'R1', patientName: '', rut: '', isBlocked: false } },
    };
    const { admin, telemetryAdd } = createAdminMock({
      remoteData: makeRecord(),
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          expectedLastUpdated: makeRecord().lastUpdated,
          date: '2026-05-13',
          mode: 'enforced',
          origin: 'outbox',
          record: emptyRecord,
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });

    expect(telemetryAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'failure',
        errorMessage: expect.not.stringContaining('Paciente Uno'),
      })
    );
  });

  it('strips patient names from multi-bed and clinical-crib erasure errorMessage in functionsTelemetry', async () => {
    const remote = {
      ...makeRecord(),
      beds: {
        R1: {
          ...makeRecord().beds.R1,
          patientName: 'Madre Uno',
          clinicalCrib: {
            bedId: 'R1',
            patientName: 'RN Maria Gonzalez',
            rut: '11.111.111-1',
            admissionDate: '2026-05-13',
            admissionTime: '08:00',
            clinicalEpisodeId: 'ep-rn-uno',
            isBlocked: false,
          },
        },
        R2: {
          bedId: 'R2',
          patientName: 'Juan Perez',
          rut: '22.222.222-2',
          admissionDate: '2026-05-13',
          admissionTime: '09:00',
          clinicalEpisodeId: 'ep-dos',
          isBlocked: false,
        },
      },
    };
    const incoming = {
      ...makeRecord(),
      beds: {
        R1: { ...makeRecord().beds.R1, patientName: 'Madre Uno' },
        R2: { bedId: 'R2', patientName: '', rut: '', isBlocked: false },
      },
    };
    const { admin, telemetryAdd } = createAdminMock({ remoteData: remote });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('admin'),
    });

    await expect(
      functionsApi.saveDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          expectedLastUpdated: remote.lastUpdated,
          date: '2026-05-13',
          mode: 'enforced',
          origin: 'outbox',
          record: incoming,
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });

    const recordedMessage = String(telemetryAdd.mock.calls[0]?.[0]?.errorMessage ?? '');
    expect(recordedMessage).toContain('R1 (cuna RN)');
    expect(recordedMessage).not.toContain('RN Maria Gonzalez');
    expect(recordedMessage).not.toContain('Juan Perez');
  });

  it('allows unblocking and editing blockedReason on a blocked bed while rejecting blocking occupied beds', async () => {
    const remote = {
      ...makeRecord(),
      dateTimestamp: Date.now(),
      beds: {
        R1: { ...makeRecord().beds.R1, patientName: 'Paciente Activo', isBlocked: false },
        R3: {
          bedId: 'R3',
          patientName: '',
          rut: '',
          isBlocked: true,
          blockedReason: 'Aislamiento',
        },
      },
    };
    const { admin, update } = createAdminMock({
      remoteData: remote,
      policyData: { schemaVersion: 2, clinicalBatchMode: 'enforced' },
    });
    const functionsApi = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: vi.fn().mockResolvedValue('nurse_hospital'),
    });

    const editReasonResult = await functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        expectedLastUpdated: remote.lastUpdated,
        date: '2026-05-13',
        mode: 'enforced',
        origin: 'direct_partial_update',
        patch: { 'beds.R3.blockedReason': 'Mantención eléctrica' },
      },
      ...makeContext(),
    });
    expect(editReasonResult.success).toBe(true);

    const unblockResult = await functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        expectedLastUpdated: remote.lastUpdated,
        date: '2026-05-13',
        mode: 'enforced',
        origin: 'direct_partial_update',
        patch: { 'beds.R3.isBlocked': false, 'beds.R3.blockedReason': '' },
      },
      ...makeContext(),
    });
    expect(unblockResult.success).toBe(true);
    expect(update).toHaveBeenCalled();

    await expect(
      functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          expectedLastUpdated: remote.lastUpdated,
          date: '2026-05-13',
          mode: 'enforced',
          origin: 'direct_partial_update',
          patch: { 'beds.R1.isBlocked': true, 'beds.R1.blockedReason': 'Error' },
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringContaining('Cannot block an occupied bed: R1'),
    });

    await expect(
      functionsApi.patchDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          expectedLastUpdated: remote.lastUpdated,
          date: '2026-05-13',
          mode: 'enforced',
          origin: 'direct_partial_update',
          patch: { 'beds.R3.patientName': 'Paciente Indebido' },
        },
        ...makeContext(),
      })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringContaining('target bed is blocked: R3'),
    });
  });
});
