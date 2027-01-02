import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createAdminMock,
  createDailyRecordWriteAuthorityFunctions,
  makeContext,
} from './dailyRecordWriteAuthorityFunctions.test-support';
import { reconstructAuthorityFullSaveResponse } from '@/services/storage/firestore/dailyRecordAuthorityDeltaReconstructor';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { PatientData } from '@/types/domain/patient';

const buildLargeSyntheticDay = (date: string): DailyRecord => {
  const beds: Record<string, PatientData> = {};
  for (let i = 1; i <= 25; i += 1) {
    beds[`R${i}`] = DataFactory.createMockPatient(`R${i}`, {
      patientName: `Paciente Sintetico ${i}`,
      rut: `${10 + i}.111.111-1`,
      clinicalEpisodeId: `ep_compact_${i}`,
      pathology: `Diagnostico sintetico extenso ${'detalle '.repeat(40)}${i}`,
      admissionDate: date,
      devices: ['VVP#1'],
      medicalHandoffNote: `Notas clinicas extensas ${'evolucion '.repeat(60)}${i}`,
    });
  }
  const day = DataFactory.createMockDailyRecord(date, {
    beds,
    lastUpdated: `${date}T10:00:00.000Z`,
  });
  Object.assign(day, { meta: { revision: 4 } });
  return day;
};

describe('PR 12: lightweight compact fullSave authority response', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-05-10T12:00:00.000Z') });
  });
  afterEach(() => vi.useRealTimers());
  it('returns a < 5 KB compact response when server accepts without additional mutations and reconstructs identically on client', async () => {
    const date = '2026-05-10';
    const remoteDay = buildLargeSyntheticDay(date);
    const incomingDay = structuredClone(remoteDay);
    (incomingDay.beds.R1 as { pathology: string }).pathology = 'Neumonia comunitaria actualizada';

    const { admin } = createAdminMock({
      remoteData: structuredClone(remoteDay) as unknown as Record<string, unknown>,
    });
    const api = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: async () => 'admin',
    });

    const response = await api.saveDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        date,
        record: incomingDay,
        expectedLastUpdated: remoteDay.lastUpdated,
        mode: 'enforced',
        origin: 'direct_save',
        responseMode: 'compact',
        syncContract: {
          baseRevision: 4,
          expectedVersion: remoteDay.lastUpdated,
          changedPaths: ['beds.R1.pathology'],
          mutationId: 'mut-compact-1',
        },
      },
      ...makeContext(),
    });

    const serializedBytes = Buffer.byteLength(JSON.stringify(response), 'utf8');
    expect(serializedBytes).toBeLessThan(5_000);
    expect(response.recordState).toMatchObject({
      acceptedAsSent: true,
      lastUpdated: expect.any(String),
      meta: expect.objectContaining({ revision: 5 }),
    });
    expect(response.recordState?.record).toBeUndefined();

    const reconstructed = reconstructAuthorityFullSaveResponse(response, incomingDay);
    expect(reconstructed.recordState?.record).toMatchObject({
      date,
      lastUpdated: response.recordState?.lastUpdated,
      meta: expect.objectContaining({ revision: 5 }),
      beds: expect.objectContaining({
        R1: expect.objectContaining({ pathology: 'Neumonia comunitaria actualizada' }),
      }),
    });
  });

  it('falls back to full recordState.record when the server mutates the record (Rayen clinical fence)', async () => {
    const date = '2026-05-10';
    const remoteDay = buildLargeSyntheticDay(date);
    (remoteDay.beds.R1 as { devices: string[] }).devices = ['SNG', 'VVP#1'];
    const incomingDay = structuredClone(remoteDay);
    (incomingDay.beds.R1 as { devices: string[] }).devices = [];

    const { admin } = createAdminMock({
      remoteData: structuredClone(remoteDay) as unknown as Record<string, unknown>,
      policyData: { schemaVersion: 2, mode: 'enforced', revision: 1 },
    });
    const api = createDailyRecordWriteAuthorityFunctions({
      firestore: admin.firestore(),
      Timestamp: admin.firestore.Timestamp,
      resolveRoleForEmail: async () => 'admin',
    });

    const response = await api.saveDailyRecordWithClinicalAuthoritySantiago.run({
      data: {
        date,
        record: incomingDay,
        expectedLastUpdated: remoteDay.lastUpdated,
        mode: 'enforced',
        origin: 'rayen_sync',
        responseMode: 'compact',
        syncContract: {
          baseRevision: 4,
          expectedVersion: remoteDay.lastUpdated,
          changedPaths: ['*'],
          mutationId: 'mut-compact-fence-1',
        },
      },
      ...makeContext(),
    });

    expect(response.recordState?.record).toBeDefined();
    expect(response.recordState?.acceptedAsSent).toBeUndefined();
    expect(response.recordState?.record?.beds?.R1?.devices).toEqual(['SNG', 'VVP#1']);
  });

  it('fails closed in reconstructAuthorityFullSaveResponse when compact metadata is invalid', () => {
    const day = buildLargeSyntheticDay('2026-05-10');
    const broken = reconstructAuthorityFullSaveResponse(
      {
        success: true,
        date: '2026-05-10',
        mode: 'enforced',
        authorityStatus: 'ok',
        violations: [],
        recordState: {
          lastUpdated: '',
          meta: {},
          acceptedAsSent: true,
        },
      },
      day
    );
    expect(broken.recordState).toBeUndefined();
  });
});
