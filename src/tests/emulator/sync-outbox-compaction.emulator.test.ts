import { setEmulatorFirebaseBinding } from '@/tests/emulator/emulatorFirebaseBinding';
import { captureAuthoringSession } from '@/services/session/authoringSession';
/* @flake-safe: The emulator write window requires today's synthetic census date and real write times. */
import 'fake-indexeddb/auto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { RulesTestEnvironment, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import { resolveFirestoreRulesEmulatorConfig } from '@/tests/security/firestoreRulesEmulatorConfig';
import { createEmulatorAuthorityBridge } from '@/tests/support/emulatorAuthorityBridge';

let activeDb: unknown;
setEmulatorFirebaseBinding({
  getDb: () => {
    return activeDb;
  },
});

import {
  saveDetailed,
  updatePartialDetailed,
} from '@/services/repositories/dailyRecordRepositoryWriteService';
import * as recordWrites from '@/services/storage/firestore/firestoreRecordWrites';
import { docToRecord } from '@/services/storage/firestore/firestoreShared';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import {
  getRecordForDateStrict,
  saveRecord,
} from '@/services/storage/indexeddb/indexedDbRecordService';
import { clearAllRecordsForTests } from '@/tests/support/indexedDbTestReset';
import { hospitalDB } from '@/services/storage/indexeddb/indexedDbCore';
import { processSyncQueue, queueDailyRecordSyncTaskWithLocalRecord } from '@/services/storage/sync';
import { getTodayISO } from '@/utils/dateCoreUtils';

const DATE = getTodayISO();
const RECORD_PATH = `hospitals/hanga_roa/dailyRecords/${DATE}`;

const baseRecord = (): DailyRecord => ({
  date: DATE,
  beds: {},
  discharges: [],
  transfers: [],
  cma: [],
  lastUpdated: `${DATE}T00:00:01.000Z`,
  nurses: [],
  nursesDayShift: ['SINTETICA BASE'],
  nursesNightShift: [],
  tensDayShift: ['SINTETICO BASE'],
  tensNightShift: [],
  activeExtraBeds: [],
  handoffNovedadesDayShift: 'BASE SINTETICA',
  dateTimestamp: Date.parse(`${DATE}T00:00:00.000Z`),
});
const localRecord = async (): Promise<DailyRecord> => {
  const record = await getRecordForDateStrict(DATE);
  if (!record) throw new Error('missing synthetic local record');
  return record;
};

describe('the outbox publishes compacted offline work through Firestore', () => {
  let testEnv: RulesTestEnvironment;
  const authority = createEmulatorAuthorityBridge('demo-hhr-sync-outbox-compaction', () => ({
    uid: 'synthetic_nurse',
    email: 'hospitalizados@hospitalhangaroa.cl',
    role: 'nurse_hospital',
  }));
  const seedRemote = (record: object) =>
    testEnv.withSecurityRulesDisabled(async context => {
      await context.firestore().doc(RECORD_PATH).set(record);
    });
  const readRemote = async (): Promise<Record<string, unknown> | undefined> => {
    let data: Record<string, unknown> | undefined;
    await testEnv.withSecurityRulesDisabled(async context => {
      data = (await context.firestore().doc(RECORD_PATH).get()).data();
    });
    return data;
  };
  /** Runs the real queue once the pre-outbox holds of the queued writes have expired. */
  const publishQueue = async () => {
    const later = Date.now() + 10_000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(later);
    try {
      await processSyncQueue();
    } finally {
      clock.mockRestore();
    }
  };

  beforeAll(async () => {
    authority.open();
    const emulatorConfig = resolveFirestoreRulesEmulatorConfig(process.env.FIRESTORE_EMULATOR_HOST);
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-hhr-sync-outbox-compaction',
      firestore: {
        rules: fs.readFileSync(path.resolve(__dirname, '../../../firestore.rules'), 'utf8'),
        host: emulatorConfig.host,
        port: emulatorConfig.port,
      },
    });
    activeDb = testEnv
      .authenticatedContext('synthetic_nurse', {
        email: 'hospitalizados@hospitalhangaroa.cl',
        role: 'nurse_hospital',
      })
      .firestore();
  }, 120_000);

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await authority.install();
    await clearAllRecordsForTests();
    await hospitalDB.syncQueue.clear();
    await seedRemote(baseRecord());
    await saveRecord(baseRecord());
  });
  afterEach(() => {
    setFirestoreEnabled(true);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    await testEnv.cleanup();
    await authority.close();
  });

  it('keeps a remote edit made between two offline edits of the same day', async () => {
    setFirestoreEnabled(false);
    await updatePartialDetailed(
      DATE,
      { nursesDayShift: ['SINTETICA A'] },
      { authoringSession: captureAuthoringSession(), baseRecord: baseRecord() }
    );
    const afterFirstEdit = await localRecord();
    await seedRemote({
      ...baseRecord(),
      lastUpdated: new Date(Date.parse(afterFirstEdit.lastUpdated) - 1).toISOString(),
      handoffNovedadesDayShift: 'EDICION REMOTA INDEPENDIENTE',
      meta: { lastChangedPaths: ['handoffNovedadesDayShift'] },
    });
    await updatePartialDetailed(
      DATE,
      { tensDayShift: ['SINTETICO B'] },
      { authoringSession: captureAuthoringSession(), baseRecord: afterFirstEdit }
    );

    setFirestoreEnabled(true);
    await publishQueue();

    expect(await readRemote()).toMatchObject({
      nursesDayShift: expect.arrayContaining(['SINTETICA A']),
      tensDayShift: expect.arrayContaining(['SINTETICO B']),
      handoffNovedadesDayShift: 'EDICION REMOTA INDEPENDIENTE',
    });
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('publishes offline A after the direct ACK and remote mutation marker of B', async () => {
    setFirestoreEnabled(false);
    await updatePartialDetailed(
      DATE,
      { nursesDayShift: ['SINTETICA SIN RED'] },
      { authoringSession: captureAuthoringSession(), baseRecord: baseRecord() }
    );
    setFirestoreEnabled(true);
    await updatePartialDetailed(
      DATE,
      { tensDayShift: ['SINTETICO DIRECTO'] },
      { authoringSession: captureAuthoringSession(), baseRecord: await localRecord() }
    );

    await publishQueue();

    expect(await readRemote()).toMatchObject({
      nursesDayShift: expect.arrayContaining(['SINTETICA SIN RED']),
      tensDayShift: expect.arrayContaining(['SINTETICO DIRECTO']),
    });
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it('keeps a same-path offline staffing edit in CONFLICT when another writer changed that shift remotely', async () => {
    setFirestoreEnabled(false);
    await updatePartialDetailed(
      DATE,
      { nursesDayShift: ['SINTETICA OFFLINE'] },
      { authoringSession: captureAuthoringSession(), baseRecord: baseRecord() }
    );
    await seedRemote({
      ...baseRecord(),
      lastUpdated: new Date(Date.now() + 1000).toISOString(),
      nursesDayShift: ['SINTETICA REMOTA'],
      meta: { lastChangedPaths: ['nursesDayShift'] },
    });

    setFirestoreEnabled(true);
    await publishQueue();

    expect(await readRemote()).toMatchObject({
      nursesDayShift: expect.arrayContaining(['SINTETICA REMOTA']),
    });
    const [task] = await hospitalDB.syncQueue.toArray();
    expect(task).toMatchObject({
      status: 'CONFLICT',
      lastErrorCategory: 'conflict',
    });
  });

  it('publishes a full save when its original remote base is still current', async () => {
    setFirestoreEnabled(false);
    await saveDetailed(
      { ...baseRecord(), nursesDayShift: ['SINTETICA SIN RED'] },
      baseRecord().lastUpdated,
      { authoringSession: captureAuthoringSession(), baseRecord: baseRecord() }
    );
    expect(await hospitalDB.syncQueue.count()).toBe(1);

    setFirestoreEnabled(true);
    await publishQueue();

    expect(await readRemote()).toMatchObject({
      nursesDayShift: expect.arrayContaining(['SINTETICA SIN RED']),
      handoffNovedadesDayShift: 'BASE SINTETICA',
    });
    expect(await hospitalDB.syncQueue.count()).toBe(0);
  });

  it.each(['newer', 'same', 'older'] as const)(
    'retains B through a full-save ACK and ambiguous replay with a %s timestamp',
    async clockOrder => {
      let remoteCommitted!: () => void;
      const committed = new Promise<void>(resolve => {
        remoteCommitted = resolve;
      });
      let releaseAck!: () => void;
      const holdAck = new Promise<void>(resolve => {
        releaseAck = resolve;
      });
      const saveRemote = recordWrites.saveRecordToFirestore;
      vi.spyOn(recordWrites, 'saveRecordToFirestore').mockImplementationOnce(async (...args) => {
        const receipt = await saveRemote(...args);
        remoteCommitted();
        await holdAck;
        return receipt;
      });
      const saving = saveDetailed(
        { ...baseRecord(), nursesDayShift: ['SINTETICA A'] },
        baseRecord().lastUpdated,
        {
          authoringSession: captureAuthoringSession(),
          baseRecord: baseRecord(),
          requireConfirmedRecord: true,
        }
      );
      try {
        await committed;
        const sent = await localRecord();
        const remoteBeforeReplay = await readRemote();
        if (!remoteBeforeReplay) throw new Error('missing synthetic remote record');
        const remoteTime = Date.parse(docToRecord(remoteBeforeReplay, DATE).lastUpdated);
        expect(Number.isFinite(remoteTime)).toBe(true);
        const clockOffset = clockOrder === 'same' ? 0 : clockOrder === 'newer' ? 1 : -1;
        const later = {
          ...sent,
          tensDayShift: ['SINTETICO B'],
          lastUpdated: new Date(remoteTime + clockOffset).toISOString(),
        };
        await queueDailyRecordSyncTaskWithLocalRecord(
          later,
          {
            syncContract: {
              mutationId: 'synthetic-later-b',
              changedPaths: ['tensDayShift'],
              expectedVersion: sent.lastUpdated,
            },
          },
          { authoringSession: captureAuthoringSession(), wholeRecordBase: sent }
        );
        expect(await readRemote()).toMatchObject({
          nursesDayShift: ['SINTETICA A'],
          tensDayShift: ['SINTETICO BASE'],
        });
      } finally {
        releaseAck();
      }
      const result = await saving;
      expect(result.confirmedRecord?.tensDayShift).toEqual(['SINTETICO BASE']);
      expect(result.localProjectionRecord?.tensDayShift).toEqual(['SINTETICO B']);
      expect((await localRecord()).tensDayShift).toEqual(['SINTETICO B']);
      expect(await hospitalDB.syncQueue.count()).toBe(1);
      const [pending] = await hospitalDB.syncQueue.toArray();
      const projection = await localRecord();
      const remote = await readRemote();

      await publishQueue();

      const retained = await hospitalDB.syncQueue.toArray();
      expect(retained).toMatchObject([
        {
          id: pending.id,
          status: 'CONFLICT',
          lastErrorCategory: 'conflict',
          payload: pending.payload,
          syncContract: pending.syncContract,
        },
      ]);
      expect(await readRemote()).toEqual(remote);
      expect(await localRecord()).toEqual(projection);

      hospitalDB.close();
      await hospitalDB.open();
      await publishQueue();
      expect(await hospitalDB.syncQueue.toArray()).toEqual(retained);
      expect(await localRecord()).toEqual(projection);
      expect(await readRemote()).toEqual(remote);
    }
  );
});
