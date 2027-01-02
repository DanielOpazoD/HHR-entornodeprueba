import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAdminMock,
  createDailyRecordWriteAuthorityFunctions,
  makeCanonicalEmptyBed,
  makeContext,
  makeRecord,
} from '@/tests/functions/dailyRecordWriteAuthorityFunctions.test-support';

const DATE = '2026-05-13';
const BASE_TIME = '2026-05-13T10:00:00.000Z';
const NEWER_TIME = '2026-05-13T10:05:00.000Z';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-05-13T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

const setup = ({
  remoteOverrides = {},
  policyData = { schemaVersion: 2, clinicalBatchMode: 'enforced', mode: 'preview', revision: 1 },
  role = 'nurse_hospital',
}: {
  remoteOverrides?: Record<string, unknown>;
  policyData?: Record<string, unknown>;
  role?: string;
} = {}) => {
  const remoteData = {
    ...makeRecord(),
    date: DATE,
    dateTimestamp: Date.parse(`${DATE}T00:00:00.000Z`),
    lastUpdated: BASE_TIME,
    meta: { revision: 3, lastMutationId: 'prior-mutation' },
    discharges: [],
    transfers: [],
    cma: [],
    activeExtraBeds: [],
    ...remoteOverrides,
  };
  const mock = createAdminMock({ remoteData, policyData });
  const api = createDailyRecordWriteAuthorityFunctions({
    firestore: mock.admin.firestore(),
    Timestamp: mock.admin.firestore.Timestamp,
    resolveRoleForEmail: vi.fn().mockResolvedValue(role),
  });
  return {
    ...mock,
    remoteData,
    patch: (data: Record<string, unknown>) =>
      api.patchDailyRecordWithClinicalAuthoritySantiago.run({
        data: {
          date: DATE,
          expectedLastUpdated: BASE_TIME,
          syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-next' },
          ...data,
        },
        ...makeContext(),
      }),
  };
};

describe('patchDailyRecordWithClinicalAuthority day-level fields and atomic movements', () => {
  it('commits nursing handoff, staffing, activeExtraBeds, and terminal Rayen audit fields for hospital nurses', async () => {
    const handoff = setup();
    const handoffRes = await handoff.patch({
      historyPolicy: 'skip',
      responseMode: 'delta',
      patch: {
        handoffNovedadesDayShift: 'Turno sin incidentes.',
        'handoffDayChecklist.escalaBraden': true,
        'handoffSharedChecklist.crashCartCode': '00123456',
        handoffNightReceives: ['Enf. Noche 1'],
      },
    });
    expect(handoffRes).toMatchObject({
      success: true,
      revision: 4,
      recordState: {
        delta: {
          baseRevision: 3,
          baseLastUpdated: BASE_TIME,
          values: {
            handoffNovedadesDayShift: 'Turno sin incidentes.',
            'handoffDayChecklist.escalaBraden': true,
            'handoffSharedChecklist.crashCartCode': '00123456',
            handoffNightReceives: ['Enf. Noche 1'],
          },
        },
      },
    });
    expect(handoff.historySet).not.toHaveBeenCalled();

    const staffing = setup();
    const staffingRes = await staffing.patch({
      historyPolicy: 'skip',
      patch: {
        nurses: ['Enf. A', 'Enf. B'],
        nursesDayShift: ['Enf. A', 'Enf. B'],
        nursesNightShift: ['Enf. C', 'Enf. D'],
        tensDayShift: ['TENS 1'],
        tensNightShift: ['TENS 2'],
        staffingDetailsV1: { day: { nurses: [], tens: [] }, night: { nurses: [], tens: [] } },
      },
    });
    expect(staffingRes).toMatchObject({ success: true, revision: 4 });
    expect(staffing.historySet).not.toHaveBeenCalled();

    const terminalEvent = {
      id: 'run-1',
      sourceDate: DATE,
      startedAt: BASE_TIME,
      by: 'nurse@hospital.cl',
      status: 'complete',
    };
    const rayenAudit = setup({
      remoteOverrides: {
        rayenSync: { runId: 'run-1', at: BASE_TIME, by: 'nurse@hospital.cl', status: 'applied' },
        rayenSyncHistory: [{ ...terminalEvent, status: 'applied' }],
      },
    });
    const auditRes = await rayenAudit.patch({
      historyPolicy: 'skip',
      patch: {
        rayenSync: { runId: 'run-1', at: BASE_TIME, by: 'nurse@hospital.cl', status: 'complete' },
        rayenSyncHistory: [terminalEvent],
        activeExtraBeds: ['E1'],
      },
    });
    expect(auditRes).toMatchObject({ success: true, revision: 4 });
    expect(rayenAudit.historySet).not.toHaveBeenCalled();
  });

  it.each(['doctor_urgency', 'doctor_specialist', 'editor'])(
    'rejects day-level patches from non-structural role %s without writing',
    async role => {
      const { patch, update } = setup({ role });
      await expect(
        patch({ patch: { handoffNovedadesDayShift: 'No autorizado' } })
      ).rejects.toMatchObject({ code: 'invalid-argument' });
      await expect(patch({ patch: { nursesDayShift: ['Dr. X'] } })).rejects.toMatchObject({
        code: 'invalid-argument',
      });
      await expect(patch({ patch: { discharges: [] } })).rejects.toMatchObject({
        code: 'invalid-argument',
      });
      expect(update).not.toHaveBeenCalled();
    }
  );

  it('enforces the nurse editing window on day-level fields while allowing admin', async () => {
    vi.setSystemTime(new Date('2026-05-16T12:00:00.000Z'));
    const nurse = setup({ role: 'nurse_hospital' });
    await expect(
      nurse.patch({ patch: { handoffNovedadesDayShift: 'Tarde' } })
    ).rejects.toMatchObject({ code: 'permission-denied' });
    expect(nurse.update).not.toHaveBeenCalled();

    const admin = setup({ role: 'admin' });
    await expect(
      admin.patch({ patch: { handoffNovedadesDayShift: 'Correccion admin' } })
    ).resolves.toMatchObject({ success: true, revision: 4 });
  });

  it('rejects invalid day-field shapes, nested rayenSyncHistory paths, and forged dateTimestamp', async () => {
    const { patch, update } = setup();
    await expect(patch({ patch: { discharges: 'not-an-array' } })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(
      patch({ patch: { 'rayenSyncHistory.0.status': 'complete' } })
    ).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(patch({ patch: { activeExtraBeds: [123] } })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    await expect(
      patch({ patch: { dateTimestamp: Date.parse('2026-05-14T00:00:00.000Z') } })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(patch({ patch: { unknownRootField: 'rejected' } })).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    // Strict checklist validation for both dot-paths and whole-object patches.
    await expect(
      patch({ patch: { 'handoffDayChecklist.escalaBraden': 'false' } })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(
      patch({ patch: { handoffDayChecklist: { escalaBraden: 'false' } } })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(
      patch({ patch: { 'handoffNightChecklist.estadistica': 'true' } })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(
      patch({ patch: { 'handoffNightChecklist.conteoNoControladosProximaFecha': true } })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(
      patch({ patch: { handoffNightChecklist: { unknownCheck: true } } })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(update).not.toHaveBeenCalled();

    // Valid night date string and boolean fields still pass.
    await expect(
      patch({
        historyPolicy: 'skip',
        patch: {
          'handoffNightChecklist.estadistica': true,
          'handoffNightChecklist.conteoNoControladosProximaFecha': '2026-05-20',
        },
      })
    ).resolves.toMatchObject({ success: true, revision: 4 });
  });

  it('preserves promoted newborn inline moved fields during mother-only discharge on a clinicalDerived split day', async () => {
    const newbornHistory = [{ recordedAt: BASE_TIME, systolic: 72 }];
    const newbornCheckpoint = { lastRunId: 'run-rn-1', completedAt: BASE_TIME };
    const motherDischarge = {
      id: 'dis-mother-1',
      bedId: 'R1',
      bedName: 'R1',
      bedType: 'UCI',
      patientName: 'Paciente Uno',
      rut: '11.111.111-1',
      clinicalEpisodeId: 'ep-1',
      diagnosis: 'Puerperio',
      time: '11:45',
      status: 'Vivo',
      isNested: false,
    };
    const splitDay = setup({
      remoteOverrides: {
        clinicalDerivedLayout: { schemaVersion: 1, layoutId: 'layout-split-1' },
        beds: {
          R1: {
            ...makeRecord().beds.R1,
            clinicalEpisodeId: 'ep_mother_1',
            clinicalCrib: {
              bedId: 'R1',
              bedMode: 'Cuna',
              patientName: 'RN de Paciente Uno',
              rut: '11.111.111-1',
              admissionDate: DATE,
              admissionTime: '08:00',
              clinicalEpisodeId: 'ep_newborn_1',
              isBlocked: false,
              vitalSignsHistory: newbornHistory,
              clinicalSyncCheckpoint: newbornCheckpoint,
            },
          },
        },
      },
    });
    const promotedNewbornBed = {
      bedId: 'R1',
      bedMode: 'Cama',
      patientName: 'RN de Paciente Uno',
      rut: '11.111.111-1',
      admissionDate: DATE,
      admissionTime: '08:00',
      clinicalEpisodeId: 'ep_newborn_1',
      isBlocked: false,
      clinicalCrib: null,
    };
    const res = await splitDay.patch({
      patch: {
        discharges: [{ ...motherDischarge, clinicalEpisodeId: 'ep_mother_1' }],
        'beds.R1': promotedNewbornBed,
      },
    });
    expect(res).toMatchObject({ success: true, revision: 4 });
    expect(splitDay.update).toHaveBeenCalledWith(
      splitDay.docRef,
      expect.objectContaining({
        'beds.R1': expect.objectContaining({
          clinicalEpisodeId: 'ep_newborn_1',
          vitalSignsHistory: newbornHistory,
          clinicalSyncCheckpoint: newbornCheckpoint,
        }),
      })
    );
  });

  it('normalizes stored null fields, schema defaults, and originalData snapshots when reconciling concurrent movement edits', async () => {
    const storedDischargeA = {
      id: 'dis-null-1',
      patientName: 'Maria Paz Perez Soto',
      rut: '11.111.111-1',
      diagnosis: 'Dx A',
      time: '10:00',
      age: null,
      insurance: null,
      bedName: null,
      originalData: {
        bedId: 'R1',
        patientName: 'Maria Paz Perez Soto',
        rut: '11.111.111-1',
        pathology: 'Dx A',
        specialty: 'Ginecología',
        documentType: '',
      },
    };
    const storedDischargeB = {
      id: 'dis-other-2',
      patientName: 'Paciente B',
      rut: '22.222.222-2',
      diagnosis: 'Dx B',
      time: '11:00',
    };
    const hydratedBaseDischargeA = {
      id: 'dis-null-1',
      patientName: 'Maria Paz Perez Soto',
      rut: '11.111.111-1',
      diagnosis: 'Dx A',
      time: '10:00',
      bedName: '',
      bedId: '',
      bedType: '',
      status: 'Vivo',
      originalData: {
        bedId: 'R1',
        isBlocked: false,
        bedMode: 'Cama',
        hasCompanionCrib: false,
        patientName: 'Maria Paz Perez Soto',
        firstName: 'Maria Paz',
        lastName: 'Perez',
        secondLastName: 'Soto',
        identityStatus: 'official',
        rut: '11.111.111-1',
        age: '',
        pathology: 'Dx A',
        specialty: 'Ginecobstetricia',
        status: '',
        admissionDate: '',
        admissionTime: '',
        hasWristband: true,
        devices: [],
        surgicalComplication: false,
        isUPC: false,
        clinicalEvents: [],
      },
    };
    const editedDischargeA = {
      ...hydratedBaseDischargeA,
      time: '10:30',
    };

    const mock = setup({
      remoteOverrides: {
        lastUpdated: NEWER_TIME,
        meta: { revision: 5, lastMutationId: 'other-nurse' },
        discharges: [storedDischargeA, storedDischargeB],
      },
    });
    const res = await mock.patch({
      expectedLastUpdated: BASE_TIME,
      syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-dis-time' },
      baseValues: { discharges: [hydratedBaseDischargeA] },
      patch: { discharges: [editedDischargeA] },
    });
    expect(res).toMatchObject({ success: true, revision: 6 });
    expect(mock.update).toHaveBeenCalledWith(
      mock.docRef,
      expect.objectContaining({
        discharges: [editedDischargeA, storedDischargeB],
      })
    );
  });

  it('admits a patient into an empty bed with identity and clinical fields in one patch', async () => {
    const empty = setup({
      remoteOverrides: {
        beds: { R1: { ...makeCanonicalEmptyBed('R1', ''), secondarySpecialty: null } },
      },
    });
    await expect(
      empty.patch({
        patch: {
          'beds.R1.patientName': 'Paciente Nuevo',
          'beds.R1.rut': '22.222.222-2',
          'beds.R1.admissionDate': DATE,
          'beds.R1.pathology': 'Neumonia',
        },
      })
    ).resolves.toMatchObject({ success: true, revision: 4 });

    // Clinical fields alone still need a patient already in the bed.
    const orphan = setup({
      remoteOverrides: {
        beds: { R1: { ...makeCanonicalEmptyBed('R1', ''), secondarySpecialty: null } },
      },
    });
    await expect(
      orphan.patch({ patch: { 'beds.R1.pathology': 'Sin paciente' } })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
    });
    expect(orphan.update).not.toHaveBeenCalled();
  });

  it('commits atomic discharge + 2-segment bed clear in one transaction and still enforces erasure guard', async () => {
    const emptyR1 = {
      ...makeCanonicalEmptyBed('R1', ''),
      secondarySpecialty: null,
    };
    const dischargeItem = {
      id: 'dis-1',
      bedId: 'R1',
      bedName: 'R1',
      bedType: 'UCI',
      patientName: 'Paciente Uno',
      rut: '11.111.111-1',
      clinicalEpisodeId: 'ep-1',
      diagnosis: 'Neumonia',
      time: '11:30',
      status: 'Vivo',
      isNested: false,
    };

    const valid = setup();
    const res = await valid.patch({
      historyPolicy: 'skip',
      patch: {
        discharges: [dischargeItem],
        'beds.R1': emptyR1,
      },
    });
    expect(res).toMatchObject({ success: true, revision: 4 });
    expect(valid.update).toHaveBeenCalledWith(
      valid.docRef,
      expect.objectContaining({
        discharges: [dischargeItem],
        'beds.R1': expect.objectContaining({ bedId: 'R1', patientName: '' }),
      })
    );
    // Bed-touching writes always persist a history snapshot even when historyPolicy is 'skip'.
    expect(valid.historySet).toHaveBeenCalledOnce();

    // Clearing R1 with an unrelated discharge must still be blocked by assertNoPatientErasures.
    const erasure = setup();
    await expect(
      erasure.patch({
        patch: {
          discharges: [
            {
              ...dischargeItem,
              id: 'dis-other',
              bedId: 'R2',
              patientName: 'Otro Paciente',
              rut: '99.999.999-9',
              clinicalEpisodeId: 'ep-other',
            },
          ],
          'beds.R1': emptyR1,
        },
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(erasure.update).not.toHaveBeenCalled();
  });

  it('reconciles disjoint plain day-field edits over newer revisions and rejects conflicting edits', async () => {
    const remoteOverrides = {
      lastUpdated: NEWER_TIME,
      meta: { revision: 5, lastMutationId: 'other-writer' },
      handoffNovedadesNightShift: 'Editado por otro turno',
    };

    // Disjoint edit: remote changed NightShift, incoming edits DayShift (untouched unset base '').
    const disjoint = setup({ remoteOverrides });
    const disjointRes = await disjoint.patch({
      expectedLastUpdated: BASE_TIME,
      syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-disjoint' },
      baseValues: { handoffNovedadesDayShift: '' },
      patch: { handoffNovedadesDayShift: 'Novedad turno dia' },
    });
    expect(disjointRes).toMatchObject({
      success: true,
      revision: 6,
      recordState: {
        record: expect.objectContaining({
          handoffNovedadesDayShift: 'Novedad turno dia',
          handoffNovedadesNightShift: 'Editado por otro turno',
        }),
      },
    });

    // Conflicting edit on the same field fails closed with field_changed_elsewhere.
    const conflict = setup({ remoteOverrides });
    await expect(
      conflict.patch({
        expectedLastUpdated: BASE_TIME,
        syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-conflict' },
        baseValues: { handoffNovedadesNightShift: 'Texto anterior' },
        patch: { handoffNovedadesNightShift: 'Mi edicion conflictiva' },
      })
    ).rejects.toMatchObject({
      code: 'aborted',
      message: expect.stringContaining('field_changed_elsewhere'),
    });
    expect(conflict.update).not.toHaveBeenCalled();

    // Without baseValues, stale revision still fails with revision_mismatch.
    const noBase = setup({ remoteOverrides });
    await expect(
      noBase.patch({
        expectedLastUpdated: BASE_TIME,
        syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-nobase' },
        patch: { handoffNovedadesDayShift: 'Sin baseValues' },
      })
    ).rejects.toMatchObject({
      code: 'aborted',
      message: expect.stringContaining('revision_mismatch'),
    });
  });

  it('returns idempotent state without bumping revision when plain day values already match stored state', async () => {
    const { patch, update, historySet } = setup({
      remoteOverrides: { handoffNovedadesDayShift: 'Ya guardado' },
    });
    const res = await patch({
      patch: { handoffNovedadesDayShift: 'Ya guardado' },
    });
    expect(res).toMatchObject({
      success: true,
      authorityStatus: 'idempotent',
      revision: 3,
    });
    expect(update).not.toHaveBeenCalled();
    expect(historySet).not.toHaveBeenCalled();
  });

  it('performs 3-way per-ID movement list reconciliation and blocks conflicting edits or active lineage conflicts', async () => {
    const itemA = { id: 'dis-a', patientName: 'Paciente A', diagnosis: 'Dx A' };
    const itemB = { id: 'dis-b', patientName: 'Paciente B', diagnosis: 'Dx B' };
    const itemC = { id: 'dis-c', patientName: 'Paciente C', diagnosis: 'Dx C' };

    const mergedSetup = setup({
      remoteOverrides: {
        lastUpdated: NEWER_TIME,
        meta: { revision: 4, lastMutationId: 'other-nurse' },
        discharges: [itemA, itemB],
      },
    });
    const mergedRes = await mergedSetup.patch({
      expectedLastUpdated: BASE_TIME,
      syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-dis-c' },
      baseValues: { discharges: [itemA] },
      patch: { discharges: [itemA, itemC] },
    });
    expect(mergedRes).toMatchObject({ success: true, revision: 5 });
    expect(mergedSetup.update).toHaveBeenCalledWith(
      mergedSetup.docRef,
      expect.objectContaining({
        discharges: [itemA, itemB, itemC],
      })
    );

    // Same movement ID edited differently fails closed.
    const sameIdConflict = setup({
      remoteOverrides: {
        lastUpdated: NEWER_TIME,
        meta: { revision: 4, lastMutationId: 'other-nurse' },
        discharges: [{ ...itemA, diagnosis: 'Dx Remoto' }],
      },
    });
    await expect(
      sameIdConflict.patch({
        expectedLastUpdated: BASE_TIME,
        syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-conflict' },
        baseValues: { discharges: [itemA] },
        patch: { discharges: [{ ...itemA, diagnosis: 'Dx Local' }] },
      })
    ).rejects.toMatchObject({
      code: 'aborted',
      message: expect.stringContaining('field_changed_elsewhere'),
    });

    // Active lineage conflict across classifications fails closed.
    const lineageConflict = setup({
      remoteOverrides: {
        lastUpdated: NEWER_TIME,
        meta: { revision: 4, lastMutationId: 'other-nurse' },
        cma: [{ id: 'cma-1', movementProvenance: { lineageId: 'lin-1' } }],
        discharges: [],
      },
    });
    await expect(
      lineageConflict.patch({
        expectedLastUpdated: BASE_TIME,
        syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-lineage' },
        baseValues: { discharges: [] },
        patch: {
          discharges: [{ id: 'dis-1', movementProvenance: { lineageId: 'lin-1' } }],
        },
      })
    ).rejects.toMatchObject({
      code: 'aborted',
      message: expect.stringContaining('movement_lineage_conflict'),
    });
  });

  it('enforces strict whole-day CAS for staffing, movement reclassifications, and explicit exactCas', async () => {
    const staleRemote = {
      lastUpdated: NEWER_TIME,
      meta: { revision: 5, lastMutationId: 'other-writer' },
    };

    const staffing = setup({ remoteOverrides: staleRemote });
    await expect(
      staffing.patch({
        expectedLastUpdated: BASE_TIME,
        syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-staff' },
        baseValues: { nursesDayShift: ['Old'] },
        patch: { nursesDayShift: ['New'] },
      })
    ).rejects.toMatchObject({ code: 'aborted' });

    const reclass = setup({ remoteOverrides: staleRemote });
    await expect(
      reclass.patch({
        expectedLastUpdated: BASE_TIME,
        syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-reclass' },
        baseValues: { discharges: [], cma: [] },
        patch: { discharges: [{ id: 'dis-1' }], cma: [] },
      })
    ).rejects.toMatchObject({ code: 'aborted' });

    const explicitExact = setup({ remoteOverrides: staleRemote });
    await expect(
      explicitExact.patch({
        expectedLastUpdated: BASE_TIME,
        syncContract: { baseRevision: 3, expectedVersion: BASE_TIME, mutationId: 'mut-exact' },
        exactCas: true,
        baseValues: { handoffNovedadesDayShift: '' },
        patch: { handoffNovedadesDayShift: 'Requiere CAS exacto' },
      })
    ).rejects.toMatchObject({ code: 'aborted' });
  });

  it('allows atomic clinicalCrib creation with identity and clinical fields while rejecting orphan crib writes', async () => {
    const { patch } = setup();
    await expect(
      patch({
        patch: { 'beds.R1.clinicalCrib.isUPC': true },
      })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringContaining('target clinical crib is not present'),
    });

    const created = await patch({
      patch: {
        'beds.R1.clinicalCrib.bedId': 'R1',
        'beds.R1.clinicalCrib.bedMode': 'Cuna',
        'beds.R1.clinicalCrib.patientName': 'RN de Paciente Uno',
        'beds.R1.clinicalCrib.clinicalEpisodeId': 'ep_rn_new',
        'beds.R1.clinicalCrib.isUPC': false,
        'beds.R1.hasCompanionCrib': false,
      },
    });
    expect(created.success).toBe(true);
    expect(created.recordState?.record?.beds?.R1?.clinicalCrib).toMatchObject({
      patientName: 'RN de Paciente Uno',
      clinicalEpisodeId: 'ep_rn_new',
      isUPC: false,
    });
  });
});
