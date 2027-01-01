import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DataFactory } from '@/tests/factories/DataFactory';
const mocks = vi.hoisted(() => ({ pages: vi.fn(), local: vi.fn() }));
vi.mock('@/services/storage/firestore', () => ({ getRecordPagesFromFirestore: mocks.pages }));
vi.mock('@/services/storage/indexeddb/indexedDbRecordService', () => ({
  visitLocalRecords: async (visit: (record: unknown) => void) =>
    Object.values(await mocks.local()).forEach(visit),
}));
import { getPatientMovementHistoryDetailed } from '@/features/census/services/patientHistoryService';
import { loadPatientHistoryRecords } from '@/features/census/services/patientHistoryRecordLoader';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';

// Remote sync on for this file through the real runtime switch, not a module double.
setFirestoreEnabled(true);

const record = (date: string) =>
  DataFactory.createMockDailyRecord(date, {
    beds: {
      R1: DataFactory.createMockPatient('R1', { rut: 'synthetic-1', admissionDate: '2026-01-01' }),
    },
  });
describe('complete paged patient history', () => {
  beforeEach(() => vi.resetAllMocks());
  it('counts every day read but only retains dates matching the patient, including corrections', async () => {
    const days = Array.from({ length: 365 }, (_, i) => ({
      date: new Date(Date.UTC(2024, 0, i + 1)).toISOString().slice(0, 10),
      beds: {},
    }));
    const progress = vi.fn();
    mocks.pages.mockImplementation(async function* () {
      yield [record(days[0].date), ...days.slice(1)];
      yield [days[0], record('2026-01-01')];
    });
    const { records } = await loadPatientHistoryRecords('synthetic-1', { onProgress: progress });
    expect(progress.mock.calls).toEqual([[365], [367]]);
    expect(records.map(day => day.date)).toEqual(['2026-01-01']);
  });

  it('preserves episode transitions across pages and ignores tombstoned departures', async () => {
    const a = record('2026-01-01');
    const b = record('2026-01-02');
    b.beds = { R2: { ...a.beds.R1, bedId: 'R2' } };
    b.discharges = [
      DataFactory.createMockDischarge({ rut: 'synthetic-1', deletedAt: '2026-01-02T10:00:00Z' }),
    ];
    const c = record('2026-01-03');
    c.beds = {};
    c.discharges = [
      DataFactory.createMockDischarge({
        rut: 'synthetic-1',
        bedId: 'R2',
        bedName: 'R2',
        dischargeType: 'Domicilio (Habitual)',
      }),
    ];
    const d = record('2026-02-01');
    d.beds.R1.admissionDate = '2026-02-01';
    const e = record('2026-02-02');
    e.beds = {};
    e.transfers = [DataFactory.createMockTransfer({ rut: 'synthetic-1', bedId: 'R1' })];
    mocks.pages.mockImplementation(async function* () {
      yield [e, d, c];
      yield [b, a];
    });
    const progress = vi.fn();
    const result = await getPatientMovementHistoryDetailed('synthetic-1', {
      forceFullRemoteHydration: true,
      onProgress: progress,
    });
    expect(result.source).toBe('server');
    expect(result.history?.movements.map(m => [m.date, m.type])).toEqual([
      ['2026-01-01', 'admission'],
      ['2026-01-02', 'internal_move'],
      ['2026-01-03', 'discharge'],
      ['2026-02-01', 'admission'],
      ['2026-02-02', 'transfer'],
    ]);
    expect(progress.mock.calls).toEqual([[3], [5]]);
    expect(mocks.local).not.toHaveBeenCalled();
  });

  it('keeps a RUT and a numeric passport separate across beds, cribs and departures', async () => {
    const rut = '1.000.122-6';
    const passport = '10001226';
    const admittedRut = record('2026-01-01');
    const admittedPassport = record('2026-01-02');
    const transferredRut = record('2026-01-03');
    const dischargedPassport = record('2026-01-04');
    const rutPatient = DataFactory.createMockPatient('R1', {
      rut,
      documentType: 'RUT',
      admissionDate: admittedRut.date,
    });
    const passportPatient = DataFactory.createMockPatient('R1-cuna', {
      rut: passport,
      documentType: 'Pasaporte',
      admissionDate: admittedPassport.date,
    });
    admittedRut.beds = { R1: rutPatient };
    admittedPassport.beds.R1.rut = '';
    admittedPassport.beds.R1.clinicalCrib = passportPatient;
    transferredRut.beds = {};
    transferredRut.transfers = [DataFactory.createMockTransfer({ rut, bedId: 'R1' })];
    dischargedPassport.beds = {};
    dischargedPassport.discharges = [
      DataFactory.createMockDischarge({
        rut: passport,
        bedId: 'R1-cuna',
        originalData: passportPatient,
      }),
    ];
    mocks.pages.mockImplementation(async function* () {
      yield [dischargedPassport, transferredRut];
      yield [admittedPassport, admittedRut];
    });

    const rutHistory = await getPatientMovementHistoryDetailed(rut, {
      documentType: 'RUT',
      forceFullRemoteHydration: true,
    });
    const passportHistory = await getPatientMovementHistoryDetailed(passport, {
      documentType: 'Pasaporte',
      forceFullRemoteHydration: true,
    });
    expect(rutHistory.history?.movements).toMatchObject([
      { date: admittedRut.date, type: 'admission', bedId: 'R1' },
      { date: transferredRut.date, type: 'transfer', bedId: 'R1' },
    ]);
    expect(passportHistory.history?.movements).toMatchObject([
      { date: admittedPassport.date, type: 'admission', bedId: 'R1-cuna' },
      { date: dischargedPassport.date, type: 'discharge', bedId: 'R1-cuna' },
    ]);
  });

  it('discards partial server pages and labels the local fallback explicitly', async () => {
    mocks.pages.mockImplementation(async function* () {
      yield [record('2026-01-01')];
      throw new Error('next page failed');
    });
    mocks.local.mockResolvedValue({ '2026-02-01': record('2026-02-01') });
    const result = await getPatientMovementHistoryDetailed('synthetic-1', {
      forceFullRemoteHydration: true,
    });
    expect(result.source).toBe('local');
    expect(result.history?.movements.map(m => m.date)).toEqual(['2026-02-01']);
  });

  it('does not fall back or return complete history when cancelled on the final page', async () => {
    const controller = new AbortController();
    mocks.pages.mockImplementation(async function* () {
      yield [record('2026-01-01')];
    });
    await expect(
      getPatientMovementHistoryDetailed('synthetic-1', {
        forceFullRemoteHydration: true,
        signal: controller.signal,
        onProgress: () => controller.abort(),
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.local).not.toHaveBeenCalled();
  });

  it('returns authoritative absence after an empty traversal rather than resurrecting local days', async () => {
    mocks.pages.mockImplementation(async function* () {
      yield [];
    });
    mocks.local.mockResolvedValue({ '2026-01-01': record('2026-01-01') });
    await expect(
      getPatientMovementHistoryDetailed('synthetic-1', { forceFullRemoteHydration: true })
    ).resolves.toEqual({ history: null, source: 'server' });
    expect(mocks.local).not.toHaveBeenCalled();
  });

  it('retains only matching occupants and active movements without copying clinical snapshots', async () => {
    const original = record('2026-01-01');
    original.beds.R1.clinicalCrib = DataFactory.createMockPatient('R1-cuna', {
      rut: 'unrelated-1',
    });
    original.beds.R2 = DataFactory.createMockPatient('R2', {
      rut: 'unrelated-2',
      clinicalCrib: DataFactory.createMockPatient('R2-cuna', { rut: 'synthetic-1' }),
    });
    original.beds.R3 = DataFactory.createMockPatient('R3', { rut: 'unrelated-3' });
    original.discharges = [
      DataFactory.createMockDischarge({
        rut: 'synthetic-1',
        originalData: original.beds.R1,
        deletedAt: '2026-01-02T10:00:00Z',
      }),
      DataFactory.createMockDischarge({ rut: 'unrelated-3', originalData: original.beds.R3 }),
    ];
    original.transfers = [
      DataFactory.createMockTransfer({ rut: 'synthetic-1', originalData: original.beds.R1 }),
      DataFactory.createMockTransfer({ rut: 'unrelated-3', originalData: original.beds.R3 }),
    ];
    const copy = structuredClone(original);
    mocks.pages.mockImplementation(async function* () {
      yield [original];
    });
    const {
      records: [projected],
    } = await loadPatientHistoryRecords('synthetic-1', {
      forceFullRemoteHydration: true,
    });

    expect(projected.beds).toMatchObject([
      { bedId: 'R1', patient: { patientName: original.beds.R1.patientName }, crib: null },
      {
        bedId: 'R2',
        patient: null,
        crib: { patientName: original.beds.R2.clinicalCrib?.patientName },
      },
    ]);
    expect(projected.beds[0].patient).not.toHaveProperty('vitalSigns');
    expect(projected.discharges).toHaveLength(0);
    expect(projected.transfers).toHaveLength(1);
    expect(projected.transfers[0]).not.toHaveProperty('originalData');
    expect(original).toEqual(copy);
  });
});
