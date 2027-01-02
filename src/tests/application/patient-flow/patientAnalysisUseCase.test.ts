import { setSessionGeneration } from '@/services/session/sessionStorageTransition';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  executeAnalyzePatients,
  executeMigratePatients,
  executeResolvePatientConflict,
} from '@/features/admin/patient-flow/patientAnalysisUseCase';
import type { MasterPatient } from '@/types/domain/patientMaster';

describe('patientAnalysisUseCase', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-03-10T15:00:00.000Z') });
  });
  afterEach(() => vi.useRealTimers());
  const analyze = async (beds: unknown[]) => {
    const dates = beds.map((_, i) => '2026-03-0' + (i + 1));
    const repository = {
      getAvailableDates: vi.fn().mockResolvedValue(dates),
      getForDate: vi.fn().mockImplementation(async date => ({
        date,
        beds: beds[dates.indexOf(date)],
        lastUpdated: date + 'T12:00:00Z',
      })),
    };
    const { data } = await executeAnalyzePatients({ dailyRecordRepository: repository });
    expect(data).not.toBeNull();
    return { analysis: data!, repository };
  };
  const adult = { rut: '11.111.111-1', patientName: 'Alfa' };
  const infant = { rut: '22.222.222-2', patientName: 'Beta', clinicalEpisodeId: 'demo-child' };
  it('excludes ambiguous identities while allowing unrelated patients', async () => {
    const bulkUpsertPatients = vi.fn().mockResolvedValue({ successes: 1, errors: 0 });
    const migrate = async (withOther: boolean) => {
      const { analysis } = await analyze([
        { A: adult },
        { A: { ...adult, patientName: 'Otro' }, ...(withOther ? { B: infant } : {}) },
      ]);
      return executeMigratePatients({ analysis, patientMasterRepository: { bulkUpsertPatients } });
    };
    expect((await migrate(false)).status).not.toBe('success');
    expect(bulkUpsertPatients).not.toHaveBeenCalled();
    expect((await migrate(true)).status).toBe('partial');
    expect(bulkUpsertPatients.mock.calls[0][0].map((p: MasterPatient) => p.rut)).toEqual([
      infant.rut,
    ]);
  });
  it.each(['ok', 'different episode', 'duplicate'])(
    'guards the nested crib path: %s',
    async scenario => {
      const { analysis, repository } = await analyze([
        { A: { ...adult, clinicalCrib: infant } },
        { A: { ...adult, clinicalCrib: { ...infant, patientName: 'Gamma' } } },
      ]);
      expect(analysis.uniquePatients).toBe(2);
      const updatePartial = vi.fn(confirmed);
      const getAuthoritativeForDate = vi.fn().mockImplementation(async date => {
        const record = await repository.getForDate(date);
        if (scenario === 'different episode')
          record.beds.A.clinicalCrib.clinicalEpisodeId = 'replacement';
        if (scenario === 'duplicate') record.beds.B = infant;
        return record;
      });
      const result = await executeResolvePatientConflict({
        analysis,
        rut: infant.rut,
        correctName: 'Gamma',
        harmonizeHistory: true,
        dailyRecordRepository: { ...repository, getAuthoritativeForDate, updatePartial },
        auditPort: { writeEvent: vi.fn().mockResolvedValue(undefined) },
        currentUserEmail: 'test@example.org',
      });
      if (scenario === 'ok') {
        expect(result.status).toBe('success');
        expect(updatePartial.mock.calls).toEqual([
          ['2026-03-01', { 'beds.A.clinicalCrib.patientName': 'Gamma' }, expect.anything()],
        ]);
      } else {
        expect(result.status).toBe('failed');
        expect(updatePartial).not.toHaveBeenCalled();
      }
    }
  );
  it.each([
    ['episode-a', 'episode-b', 2],
    ['episode-a', 'episode-a', 1],
    [undefined, 'episode-b', 1],
    ['legacy_ep_synthetic', 'episode-b', 1],
  ] as const)('compares consecutive episodes %s and %s', async (first, second, count) => {
    const { analysis } = await analyze([
      { A: { ...adult, clinicalEpisodeId: first, admissionDate: '2026-03-01' } },
      { B: { ...adult, clinicalEpisodeId: second, admissionDate: '2026-03-02' } },
    ]);
    expect(
      analysis.validPatients[0].hospitalizations?.filter(event => event.type === 'Ingreso')
    ).toHaveLength(count);
    expect(analysis.validPatients[0].lastClinicalEpisodeId).toBe(second);
  });
  it('does not carry an earlier ID into an admission with no reliable ID', async () => {
    const { analysis } = await analyze([
      { A: { ...adult, clinicalEpisodeId: 'episode-a' } },
      {},
      { B: { ...adult, clinicalEpisodeId: 'legacy_ep_hash' } },
    ]);
    expect(analysis.validPatients[0].lastClinicalEpisodeId).toBeUndefined();
  });
  it('builds analysis from repository records', async () => {
    const repository = {
      getAvailableDates: vi.fn().mockResolvedValue(['2026-03-05']),
      getForDate: vi.fn().mockResolvedValue({
        date: '2026-03-05',
        beds: {
          R1: {
            rut: '11.111.111-1',
            patientName: 'John Doe',
            admissionDate: '2026-03-05',
          },
        },
        discharges: [],
        transfers: [],
      }),
      updatePartial: vi.fn(),
    };

    const outcome = await executeAnalyzePatients({ dailyRecordRepository: repository });
    expect(outcome.status).toBe('success');
    expect(outcome.data?.uniquePatients).toBe(1);
  });

  it('detects name conflicts and closes missing census episodes automatically', async () => {
    const records = new Map([
      [
        '2026-03-05',
        {
          date: '2026-03-05',
          beds: {
            R1: {
              rut: '11.111.111-1',
              patientName: 'John Doe',
              admissionDate: '2026-03-05',
              pathology: 'Neumonía',
            },
          },
          discharges: [],
          transfers: [],
        },
      ],
      [
        '2026-03-06',
        {
          date: '2026-03-06',
          beds: {
            R1: {
              rut: '11.111.111-1',
              patientName: 'Jon Doe',
              admissionDate: '2026-03-05',
              pathology: 'Neumonía',
            },
          },
          discharges: [],
          transfers: [],
        },
      ],
      [
        '2026-03-07',
        {
          date: '2026-03-07',
          beds: {},
          discharges: [],
          transfers: [],
        },
      ],
    ]);
    const repository = {
      getAvailableDates: vi.fn().mockResolvedValue(['2026-03-05', '2026-03-06', '2026-03-07']),
      getForDate: vi.fn().mockImplementation(async (date: string) => records.get(date) ?? null),
      updatePartial: vi.fn(),
    };

    const outcome = await executeAnalyzePatients({ dailyRecordRepository: repository });

    expect(outcome.status).toBe('success');
    expect(outcome.data?.conflicts).toEqual([
      expect.objectContaining({
        rut: '11.111.111-1',
        options: ['John Doe', 'Jon Doe'],
        records: [
          { date: '2026-03-05', bedId: 'R1', name: 'John Doe' },
          { date: '2026-03-06', bedId: 'R1', name: 'Jon Doe' },
        ],
      }),
    ]);
    expect(outcome.data?.validPatients[0]).toEqual(
      expect.objectContaining({
        lastAdmission: '2026-03-05',
        lastDischarge: '2026-03-06',
      })
    );
    expect(outcome.data?.validPatients[0].hospitalizations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'Ingreso', date: '2026-03-05' }),
        expect.objectContaining({ type: 'Egreso', date: '2026-03-06' }),
      ])
    );
  });

  const historicalDay = (date: string) => ({
    date,
    lastUpdated: date + 'T18:00:00Z',
    beds: { R1: { rut: '11.111.111-1', patientName: 'Wrong Name' } },
  });
  const confirmed = async (date: string) =>
    ({ state: 'confirmed', date, savedHere: true, localCopy: 'current' }) as const;
  const resolution = (
    repository: Parameters<typeof executeResolvePatientConflict>[0]['dailyRecordRepository']
  ) =>
    executeResolvePatientConflict({
      analysis: {
        totalRecords: 2,
        uniquePatients: 1,
        validPatients: [],
        conflicts: [
          {
            rut: '11.111.111-1',
            description: 'Nombre',
            options: ['Wrong Name', 'Correct Name'],
            records: ['2026-03-05', '2026-03-06'].map(date => ({
              date,
              bedId: 'R1',
              name: 'Wrong Name',
            })),
          },
        ],
      },
      rut: '11.111.111-1',
      correctName: 'Correct Name',
      harmonizeHistory: true,
      dailyRecordRepository: repository,
      auditPort: { writeEvent: vi.fn().mockResolvedValue(undefined) },
      currentUserEmail: 'test@example.invalid',
    });
  it.each(['local', 'held', 'not_saved'])(
    'keeps the conflict open on %s and stops the batch',
    async state => {
      const updatePartial = vi.fn().mockResolvedValue({ state, savedHere: true });
      const outcome = await resolution({
        getAvailableDates: vi.fn(),
        getForDate: vi.fn(),
        getAuthoritativeForDate: vi.fn().mockImplementation(async date => historicalDay(date)),
        updatePartial,
      });
      expect(outcome.status).toBe('failed');
      expect(updatePartial).toHaveBeenCalledTimes(1);
    }
  );
  it('does not write over a replacement occupant or repeat a confirmed day', async () => {
    const updatePartial = vi.fn(confirmed);
    const read = vi
      .fn()
      .mockResolvedValueOnce({
        ...historicalDay('2026-03-05'),
        beds: { R1: { rut: '11.111.111-1', patientName: 'Correct Name' } },
      })
      .mockResolvedValueOnce({
        ...historicalDay('2026-03-06'),
        beds: { R1: { rut: '22.222.222-2', patientName: 'Wrong Name' } },
      });
    const outcome = await resolution({
      getAvailableDates: vi.fn(),
      getForDate: vi.fn(),
      getAuthoritativeForDate: read,
      updatePartial,
    });
    expect(updatePartial).not.toHaveBeenCalled();
    expect(outcome.status).toBe('failed');
  });
  it('rejects a new episode even if the bed, name and document match', async () => {
    const updatePartial = vi.fn(confirmed);
    const record = historicalDay('2026-03-05');
    const read = vi.fn().mockResolvedValue({
      ...record,
      beds: { R1: { ...record.beds.R1, clinicalEpisodeId: 'replacement' } },
    });
    const outcome = await resolution({
      getAvailableDates: vi.fn(),
      getForDate: vi.fn(),
      getAuthoritativeForDate: read,
      updatePartial,
    });
    expect(outcome.status).toBe('failed');
    expect(updatePartial).not.toHaveBeenCalled();
  });
  it('retries only missing confirmations after a partial batch', async () => {
    const saved = new Set<string>();
    const read = vi.fn().mockImplementation(async date => {
      const record = historicalDay(date);
      if (saved.has(date)) record.beds.R1.patientName = 'Correct Name';
      return record;
    });
    const updatePartial = vi.fn().mockImplementation(async date => {
      if (date === '2026-03-06' && saved.size === 1 && !retried) return { date, state: 'held' };
      saved.add(date);
      return confirmed(date);
    });
    let retried = false;
    const repository = {
      getAvailableDates: vi.fn(),
      getForDate: vi.fn(),
      getAuthoritativeForDate: read,
      updatePartial,
    };
    expect((await resolution(repository)).status).toBe('failed');
    retried = true;
    expect((await resolution(repository)).status).toBe('success');
    expect(updatePartial.mock.calls.map(([date]) => date)).toEqual([
      '2026-03-05',
      '2026-03-06',
      '2026-03-06',
    ]);
    expect(updatePartial.mock.calls[0][2]).toMatchObject({
      requireAtomicCas: true,
      requireRemoteAuthorityFirst: true,
      baseRecord: historicalDay('2026-03-05'),
    });
  });
  it('stops after a session change during the first read', async () => {
    const updatePartial = vi.fn(confirmed);
    const read = vi.fn().mockImplementation(async date => {
      setSessionGeneration('other-session');
      return historicalDay(date);
    });
    try {
      const outcome = await resolution({
        getAvailableDates: vi.fn(),
        getForDate: vi.fn(),
        getAuthoritativeForDate: read,
        updatePartial,
      });
      expect(outcome.status).toBe('failed');
      expect(read).toHaveBeenCalledOnce();
      expect(updatePartial).not.toHaveBeenCalled();
    } finally {
      setSessionGeneration(null);
    }
  });
  it('resolves a conflict and optionally harmonizes history', async () => {
    const repository = {
      getAvailableDates: vi.fn(),
      getForDate: vi.fn(),
      getAuthoritativeForDate: vi.fn().mockImplementation(async date => historicalDay(date)),
      updatePartial: vi.fn(confirmed),
    };
    const analysis = {
      totalRecords: 1,
      uniquePatients: 1,
      validPatients: [
        {
          rut: '11.111.111-1',
          fullName: 'Wrong Name',
          hospitalizations: [],
          vitalStatus: 'Vivo',
          createdAt: 1,
          updatedAt: 1,
        },
      ] as MasterPatient[],
      conflicts: [
        {
          rut: '11.111.111-1',
          description: 'Diferencia',
          options: ['Wrong Name', 'Correct Name'],
          records: ['2026-03-05'].map(date => ({ date, bedId: 'R1', name: 'Wrong Name' })),
        },
      ],
    };

    const outcome = await executeResolvePatientConflict({
      analysis,
      rut: '11.111.111-1',
      correctName: 'Correct Name',
      harmonizeHistory: true,
      dailyRecordRepository: repository,
      auditPort: { writeEvent: vi.fn().mockResolvedValue(undefined) },
      currentUserEmail: 'test@test.com',
    });

    expect(outcome.status).toBe('success');
    expect(repository.updatePartial).toHaveBeenCalled();
    expect(outcome.data?.conflicts).toHaveLength(0);
  });

  it('harmonizes every day even when one audit write is refused', async () => {
    const repository = {
      getAvailableDates: vi.fn(),
      getForDate: vi.fn(),
      getAuthoritativeForDate: vi.fn().mockImplementation(async date => historicalDay(date)),
      updatePartial: vi.fn(confirmed),
    };
    const days = ['2026-03-05', '2026-03-06', '2026-03-07'];
    const writeEvent = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('No se pudo guardar el evento de auditoría.'))
      .mockResolvedValueOnce(undefined);

    const outcome = await executeResolvePatientConflict({
      analysis: {
        totalRecords: 3,
        uniquePatients: 1,
        validPatients: [],
        conflicts: [
          {
            rut: '11.111.111-1',
            description: 'Diferencia',
            options: ['Wrong Name', 'Correct Name'],
            records: days.map(date => ({ date, bedId: 'R1', name: 'Wrong Name' })),
          },
        ],
      },
      rut: '11.111.111-1',
      correctName: 'Correct Name',
      harmonizeHistory: true,
      dailyRecordRepository: repository,
      auditPort: { writeEvent },
      currentUserEmail: 'test@test.com',
    });

    expect(outcome.status).toBe('success');
    expect(writeEvent).toHaveBeenCalledTimes(3);
    expect(repository.updatePartial.mock.calls.map(([day]) => day)).toEqual(days);
  });

  it.each([
    ['Alfa', ['2026-03-06']],
    ['Beta', ['2026-03-05', '2026-03-07']],
  ] as const)(
    'corrects all and only differing days when choosing %s',
    async (correctName, expected) => {
      const dates = ['2026-03-05', '2026-03-06', '2026-03-07'];
      const days = new Map(
        dates.map(date => {
          const day = historicalDay(date);
          day.beds.R1.patientName = date === dates[1] ? 'Beta' : 'Alfa';
          return [date, day];
        })
      );
      const read = vi.fn().mockImplementation(async date => days.get(date));
      const updatePartial = vi.fn().mockImplementation(async (date, patch) => {
        days.get(date)!.beds.R1.patientName = patch['beds.R1.patientName'];
        return confirmed(date);
      });
      const dailyRecordRepository = {
        getAvailableDates: vi.fn().mockResolvedValue(dates),
        getForDate: read,
        getAuthoritativeForDate: read,
        updatePartial,
      };
      const writeEvent = vi.fn().mockResolvedValue(undefined);
      const { data: analysis } = await executeAnalyzePatients({ dailyRecordRepository });
      const outcome = await executeResolvePatientConflict({
        analysis,
        rut: '11.111.111-1',
        correctName,
        harmonizeHistory: true,
        dailyRecordRepository,
        auditPort: { writeEvent },
        currentUserEmail: 'test@example.org',
      });
      expect(outcome.status).toBe('success');
      expect(updatePartial.mock.calls.map(([date]) => date)).toEqual(expected);
      expect(writeEvent).toHaveBeenCalledTimes(expected.length);
      expect((await executeAnalyzePatients({ dailyRecordRepository })).data?.conflicts).toEqual([]);
    }
  );

  it.each([
    [1, 0, 'success'],
    [1, 1, 'partial'],
    [0, 1, 'failed'],
  ] as const)('reports %i synced and %i errors as %s', async (successes, errors, status) => {
    const outcome = await executeMigratePatients({
      analysis: {
        totalRecords: 1,
        uniquePatients: 1,
        validPatients: [
          {
            rut: '11.111.111-1',
            fullName: 'John Doe',
            hospitalizations: [],
            vitalStatus: 'Vivo',
            createdAt: 1,
            updatedAt: 1,
          },
        ] as MasterPatient[],
        conflicts: [],
      },
      patientMasterRepository: {
        bulkUpsertPatients: vi.fn().mockResolvedValue({ successes, errors }),
      },
    });

    expect(outcome.status).toBe(status);
    expect(outcome.data).toEqual({ successes, errors });
  });

  it('skips frozen historical dates (< cutoff) during conflict harmonization', async () => {
    vi.setSystemTime(new Date('2027-01-02T17:00:00.000Z'));
    const read = vi.fn().mockImplementation(async (date: string) => historicalDay(date));
    const updatePartial = vi.fn(confirmed);
    const writeEvent = vi.fn().mockResolvedValue(undefined);

    const outcome = await executeResolvePatientConflict({
      analysis: {
        totalRecords: 2,
        uniquePatients: 1,
        validPatients: [],
        conflicts: [
          {
            rut: '11.111.111-1',
            description: 'Nombre',
            options: ['Wrong Name', 'Correct Name'],
            records: [
              { date: '2026-11-14', bedId: 'R1', name: 'Wrong Name' },
              { date: '2026-11-15', bedId: 'R1', name: 'Wrong Name' },
            ],
          },
        ],
      },
      rut: '11.111.111-1',
      correctName: 'Correct Name',
      harmonizeHistory: true,
      dailyRecordRepository: {
        getAvailableDates: vi.fn(),
        getForDate: vi.fn(),
        getAuthoritativeForDate: read,
        updatePartial,
      },
      auditPort: { writeEvent },
      currentUserEmail: 'admin@example.invalid',
    });

    expect(outcome.status).toBe('success');
    expect(read.mock.calls.map(([date]) => date)).toEqual(['2026-11-15']);
    expect(updatePartial.mock.calls.map(([date]) => date)).toEqual(['2026-11-15']);
    expect(writeEvent).toHaveBeenCalledTimes(1);
  });
});
