import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPartialWriteOptions } from '@/services/storage/firestore/firestoreDailyRecordAuthorityRouting';
import * as localCachePersistence from '@/services/repositories/dailyRecordLocalCachePersistence';
import { Specialty } from '@/types/domain/patientClassification';
import { buildPatient } from './dailyRecordRepositoryWriteServiceFixtures';
import {
  storage,
  date,
  makeBase,
  makeIntent,
  targetPatient,
  patchFor,
  commit,
  receipt,
  save,
  resetSpecialtyStorage,
} from './dailyRecordSpecialtyRecoverySupport';
import { runExclusiveDailyRecordWrite } from '@/services/repositories/dailyRecordWriteCoordinator';
import { ConcurrencyError } from '@/services/storage/syncErrorCatalog';
import { normalizeDailyRecordAuthorityError } from '@/services/storage/firestore/dailyRecordAuthorityCallableClient';

let admitSpy: MockInstance<typeof localCachePersistence.admitRemoteDailyRecords>;

beforeEach(() => {
  resetSpecialtyStorage();
  admitSpy = vi
    .spyOn(localCachePersistence, 'admitRemoteDailyRecords')
    .mockImplementation(async candidates =>
      candidates.map(candidate => ({
        date: candidate.record.date,
        status: 'admitted' as const,
        record: candidate.record,
        remoteRecord: candidate.remoteRecord,
      }))
    );
});

afterEach(() => {
  admitSpy.mockRestore();
});

describe('manual specialty authority and recovery', () => {
  it('retries the local base before proposing a manual decision', async () => {
    const base = makeBase();
    storage.localRead.mockRejectedValueOnce(new Error('Synthetic IndexedDB read failure'));
    storage.write.mockResolvedValue(receipt(commit(base, makeIntent(), 'confirmed')));
    expect((await save(base)).state).toBe('confirmed');
    expect(storage.localRead).toHaveBeenCalledTimes(2);
    expect(storage.queue).not.toHaveBeenCalled();
  });

  it('reuses the locally adopted baseline after its date turn and preserves ten rapid bed edits', async () => {
    const base = makeBase();
    for (let i = 1; i <= 10; i++)
      base.beds[`R${i}`] = {
        ...buildPatient(`R${i}`, `Paciente sintético ${i}`),
        clinicalEpisodeId: `ep_${i}`,
      };
    let remote = structuredClone(base);
    let local: DailyRecord = structuredClone(base);
    storage.localRead.mockImplementation(async () => local);
    admitSpy.mockImplementation(async candidates => {
      const record = candidates[0].record;
      local = record;
      return [{ date: record.date, status: 'admitted' as const, record, remoteRecord: record }];
    });
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    const hold = runExclusiveDailyRecordWrite(date, async () => {
      entered();
      await new Promise<void>(resolve => {
        release = resolve;
      });
      remote.meta = { revision: 2 };
      remote.lastUpdated = `${date}T09:30:00.000Z`;
      remote.beds.R1.pathology = 'Actualización clínica sintética';
      local = structuredClone(remote);
    });
    await started;
    storage.read.mockImplementation(async () => structuredClone(remote));
    storage.write.mockImplementation(
      async (_date, _patch, expected, options: DailyRecordPartialWriteOptions) => {
        expect(expected).toBe(remote.lastUpdated);
        expect(options.syncContract?.baseRevision).toBe(remote.meta?.revision);
        remote = commit(remote, options.specialtyIntent!, options.syncContract!.mutationId!);
        return receipt(remote);
      }
    );
    const saves = Array.from({ length: 10 }, (_, index) =>
      save(base, {
        ...makeIntent(),
        bedId: `R${index + 1}`,
        episodeId: `ep_${index + 1}`,
      })
    );
    await Promise.resolve();
    expect(storage.read).not.toHaveBeenCalled();
    release();
    await hold;
    const results = await Promise.all(saves);
    expect(results.every(result => result.state === 'confirmed')).toBe(true);
    expect(storage.write).toHaveBeenCalledTimes(10);
    expect(storage.read).not.toHaveBeenCalled();
    expect(
      Object.values(remote.beds).every(patient => patient.specialty === Specialty.CIRUGIA)
    ).toBe(true);
    expect(remote.beds.R1.pathology).toBe('Actualización clínica sintética');
    expect(storage.queue).not.toHaveBeenCalled();
  });

  it.each(['bed', 'clinicalCrib'] as const)(
    'rebases one technical revision conflict with the same mutation ID for %s',
    async target => {
      const base = makeBase(target);
      const intent = makeIntent(target);
      const fresher = {
        ...structuredClone(base),
        meta: { revision: 3 },
        lastUpdated: `${date}T09:40:00.000Z`,
      };
      storage.read.mockResolvedValue(fresher);
      storage.write
        .mockRejectedValueOnce(new ConcurrencyError('revision changed', 'version_mismatch'))
        .mockImplementationOnce(
          async (_date, _patch, _expected, options: DailyRecordPartialWriteOptions) =>
            receipt(commit(fresher, intent, options.syncContract!.mutationId!))
        );
      const result = await save(base, intent);
      expect(result.state).toBe('confirmed');
      const firstOptions = storage.write.mock.calls[0][3];
      expect(storage.write.mock.calls[1][2]).toBe(fresher.lastUpdated);
      expect(storage.write.mock.calls[1][3].syncContract).toMatchObject({
        mutationId: firstOptions.syncContract.mutationId,
        baseRevision: 3,
      });
      expect(storage.queue).not.toHaveBeenCalled();
    }
  );

  it.each(['episode', 'decision', 'scalar', 'date', 'missing'] as const)(
    'does not rebase or persist a rejected write when the remote %s changed',
    async change => {
      const base = makeBase();
      const remote = structuredClone(base);
      if (change === 'episode') remote.beds.R1.clinicalEpisodeId = 'ep_replacement';
      if (change === 'decision')
        remote.beds.R1 = targetPatient(
          commit(base, { ...makeIntent(), value: Specialty.MEDICINA }, 'competitor'),
          makeIntent()
        );
      if (change === 'scalar') remote.beds.R1.specialty = Specialty.PEDIATRIA;
      if (change === 'date') remote.date = '2026-02-19';
      storage.read.mockResolvedValue(change === 'missing' ? null : remote);
      storage.write.mockRejectedValue(new ConcurrencyError('revision changed', 'version_mismatch'));
      await expect(save(base)).rejects.toThrow();
      expect(storage.write).toHaveBeenCalledTimes(1);
      expect(storage.localSave).not.toHaveBeenCalled();
      expect(admitSpy).not.toHaveBeenCalled();
      expect(storage.queue).not.toHaveBeenCalled();
    }
  );

  it.each(['decision changed', 'episode changed'])(
    'does not retry the semantic rejection %s',
    async reason => {
      const base = makeBase();
      storage.read.mockResolvedValue(base);
      const error = normalizeDailyRecordAuthorityError({
        code: 'functions/aborted',
        message: `Specialty ${reason}.`,
      });
      storage.write.mockRejectedValue(error);
      await expect(save(base)).rejects.toBe(error);
      expect(storage.write).toHaveBeenCalledTimes(1);
      expect(storage.queue).not.toHaveBeenCalled();
    }
  );

  it('stops after one technical retry and never queues a rejected decision', async () => {
    const base = makeBase();
    storage.read.mockResolvedValue(base);
    const error = new ConcurrencyError('revision changed again', 'version_mismatch');
    storage.write.mockRejectedValue(error);
    await expect(save(base)).rejects.toBe(error);
    expect(storage.write).toHaveBeenCalledTimes(2);
    expect(admitSpy).not.toHaveBeenCalled();
    expect(storage.queue).not.toHaveBeenCalled();
  });

  it.each(['bed', 'clinicalCrib'] as const)(
    'preserves a concurrent manual decision with the same scalar for %s',
    async target => {
      const base = makeBase(target);
      const intent = makeIntent(target);
      const competing = commit(base, { ...intent, value: Specialty.MEDICINA }, 'other-user');
      storage.read.mockResolvedValue(competing);
      const conflict = new ConcurrencyError('revision changed', 'version_mismatch');
      storage.write.mockRejectedValue(conflict);
      await expect(save(base, intent)).rejects.toBe(conflict);
      expect(storage.write).toHaveBeenCalledTimes(1);
      expect(storage.read).toHaveBeenCalledTimes(1);
      expect(admitSpy).not.toHaveBeenCalled();
      expect(storage.queue).not.toHaveBeenCalled();
    }
  );

  it.each(['bed', 'clinicalCrib'] as const)(
    'recovers a lost response only from the original decision receipt for %s',
    async target => {
      const base = makeBase(target);
      const intent = makeIntent(target);
      let remote = base;
      storage.read.mockImplementation(async () => remote);
      storage.write.mockImplementation(
        async (_date, _patch, _expected, options: DailyRecordPartialWriteOptions) => {
          remote = commit(base, intent, options.syncContract!.mutationId!);
          throw new Error('network response lost');
        }
      );
      const result = await save(base, intent);
      expect(result.state).toBe('confirmed');
      expect(result.confirmedRecord).toEqual(remote);
      expect(storage.write).toHaveBeenCalledTimes(1);
      expect(admitSpy).toHaveBeenCalledWith([
        expect.objectContaining({
          record: expect.objectContaining({
            date: remote.date,
            lastUpdated: remote.lastUpdated,
          }),
          serverConfirmed: true,
        }),
      ]);
      expect(storage.queue).not.toHaveBeenCalled();
    }
  );

  it('reads the server again when a version retry loses its response', async () => {
    const base = makeBase();
    const intent = makeIntent();
    let remote = {
      ...structuredClone(base),
      meta: { revision: 3 },
      lastUpdated: `${date}T09:40:00.000Z`,
    };
    storage.read.mockImplementation(async () => remote);
    storage.write
      .mockRejectedValueOnce(new ConcurrencyError('revision changed', 'version_mismatch'))
      .mockImplementationOnce(
        async (_date, _patch, _expected, options: DailyRecordPartialWriteOptions) => {
          remote = commit(remote, intent, options.syncContract!.mutationId!);
          throw new Error('network response lost');
        }
      );

    const result = await save(base, intent);

    expect(result.state).toBe('confirmed');
    expect(result.confirmedRecord).toEqual(remote);
    expect(storage.read).toHaveBeenCalledTimes(2);
    expect(storage.write).toHaveBeenCalledTimes(2);
    expect(admitSpy).toHaveBeenCalledWith([
      expect.objectContaining({
        record: expect.objectContaining({
          date: remote.date,
          lastUpdated: remote.lastUpdated,
        }),
        serverConfirmed: true,
      }),
    ]);
    expect(storage.queue).not.toHaveBeenCalled();
  });

  it.each(['decision', 'episode', 'date', 'source', 'scalar'] as const)(
    'does not claim a lost response succeeded with a different receipt %s',
    async change => {
      const base = makeBase();
      let remote = base;
      storage.read.mockImplementation(async () => remote);
      storage.write.mockImplementation(
        async (_date, _patch, _expected, options: DailyRecordPartialWriteOptions) => {
          remote = commit(base, makeIntent(), options.syncContract!.mutationId!);
          const metadata = remote.beds.R1.specialtyAssignment!;
          if (change === 'decision') metadata.decisionId = 'competing-same-value';
          if (change === 'episode') remote.beds.R1.clinicalEpisodeId = 'ep_replacement';
          if (change === 'date') metadata.recordDate = '2026-02-19';
          if (change === 'source') metadata.source = 'rule';
          if (change === 'scalar') remote.beds.R1.specialty = Specialty.PEDIATRIA;
          throw new Error('network response lost');
        }
      );
      await expect(save(base)).rejects.toThrow('network response lost');
      expect(storage.write).toHaveBeenCalledTimes(1);
      expect(admitSpy).not.toHaveBeenCalled();
      expect(storage.queue).not.toHaveBeenCalled();
    }
  );

  it('fails closed offline, then accepts an explicit new attempt after reconnecting', async () => {
    const base = makeBase();
    storage.write.mockRejectedValueOnce(new Error('offline'));
    storage.read.mockRejectedValueOnce(new Error('offline'));
    await expect(save(base)).rejects.toThrow('offline');
    expect(storage.write).toHaveBeenCalledTimes(1);
    storage.read.mockResolvedValue(base);
    storage.write.mockImplementation(
      async (_date, _patch, _expected, options: DailyRecordPartialWriteOptions) =>
        receipt(commit(base, makeIntent(), options.syncContract!.mutationId!))
    );
    expect((await save(base)).state).toBe('confirmed');
    expect(storage.queue).not.toHaveBeenCalled();
  });

  it.each([
    ['bed', false],
    ['bed', true],
    ['clinicalCrib', false],
    ['clinicalCrib', true],
  ] as const)(
    'adopts server-confirmed canonical %s classification with cleared dependent fields (lost response: %s)',
    async (target, lostResponse) => {
      const base = makeBase(target);
      const intent = makeIntent(target);
      const clearedFields = {
        secondarySpecialty: null,
        ginecobstetriciaType: null,
        deliveryRoute: null,
        deliveryDate: null,
        deliveryCesareanLabor: null,
      };
      let remote = base;
      storage.read.mockImplementation(async () => remote);
      storage.write.mockImplementation(
        async (_date, patch, _version, options: DailyRecordPartialWriteOptions) => {
          expect(patch).toEqual(patchFor(intent));
          remote = commit(base, intent, options.syncContract!.mutationId!);
          Object.assign(targetPatient(remote, intent), clearedFields);
          if (lostResponse) throw new Error('network response lost');
          return receipt(remote);
        }
      );

      const result = await save(base, intent);

      expect(result.state).toBe('confirmed');
      expect(result.savedHere).toBe(true);
      expect(result.confirmedRecord).toEqual(remote);
      expect(targetPatient(result.localProjectionRecord!, intent)).toMatchObject({
        ...clearedFields,
        specialty: Specialty.CIRUGIA,
        specialtyAssignment: targetPatient(remote, intent).specialtyAssignment,
      });
      expect(admitSpy).toHaveBeenCalledWith([
        expect.objectContaining({
          record: expect.objectContaining({
            date: remote.date,
            lastUpdated: remote.lastUpdated,
          }),
          serverConfirmed: true,
        }),
      ]);
      expect(storage.write).toHaveBeenCalledTimes(1);
    }
  );
});
