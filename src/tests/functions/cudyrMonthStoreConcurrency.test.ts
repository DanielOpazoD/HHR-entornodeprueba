import { createRequire } from 'node:module';
import { gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { supplementBytes, supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');
const {
  readIndicatorSummary,
  readRecoveryPlan,
  approveCudyrMonthV3InTx,
} = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const {
  readMonthIndicesForDatesInTx,
  applyDirtyMarksToMonthsInTx,
} = require('../../../functions/lib/cudyr/cudyrMonthInvalidation.js');
const { saveCudyrExclusion } = require('../../../functions/lib/cudyr/cudyrExclusionStore.js');
const {
  saveCudyrCensusApproval,
} = require('../../../functions/lib/cudyr/cudyrCensusApprovalStore.js');
const {
  readOfficialReport,
  sourceVersion,
} = require('../../../functions/lib/cudyr/cudyrOfficialReportStore.js');
const { saveCudyrSupplement } = require('../../../functions/lib/cudyr/cudyrSupplementStore.js');
const { saveDischargeCorrection } = require('../../../functions/lib/cudyr/cudyrDischargeStore.js');
const { dischargeKey } = require('../../../functions/lib/cudyr/cudyrDischargeContract.js');
const {
  createCudyrHistoryFunctions,
} = require('../../../functions/lib/cudyr/cudyrHistoryFunctions.js');
const { createHash } = require('node:crypto');

interface StoredDoc {
  data: Record<string, unknown>;
  updateTime: { seconds: number; nanoseconds: number };
}

/** Deterministic in-memory Firestore double with controllable mid-prepare hooks. */
function createControllableHospital() {
  const docs = new Map<string, StoredDoc>();
  let clock = 1000;
  let onBeforeTransaction: (() => Promise<void>) | null = null;

  const clone = <T>(v: T): T => {
    if (Buffer.isBuffer(v)) return Buffer.from(v) as unknown as T;
    if (v instanceof Uint8Array) return Buffer.from(v) as unknown as T;
    if (Array.isArray(v)) return v.map(clone) as unknown as T;
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, val]) => [k, clone(val)])) as T;
    }
    return v;
  };

  const makeSnap = (path: string) => {
    const entry = docs.get(path);
    return {
      id: path.split('/').pop() || '',
      ref: { path },
      exists: Boolean(entry),
      updateTime: entry?.updateTime,
      data: () => (entry ? clone(entry.data) : undefined),
    };
  };

  const put = (path: string, data: Record<string, unknown>) => {
    clock += 1;
    docs.set(path, {
      data: clone(data),
      updateTime: { seconds: clock, nanoseconds: 0 },
    });
  };

  const del = (path: string) => {
    docs.delete(path);
  };

  interface MockDocRef {
    path: string;
    id: string;
    get: () => Promise<ReturnType<typeof makeSnap>>;
    set: (data: Record<string, unknown>) => Promise<void>;
    delete: () => Promise<void>;
    collection: (sub: string) => ReturnType<typeof makeColRef>;
  }

  const makeDocRef = (path: string): MockDocRef => ({
    path,
    id: path.split('/').pop() || '',
    get: async () => makeSnap(path),
    set: async (data: Record<string, unknown>) => put(path, data),
    delete: async () => del(path),
    collection: (sub: string) => makeColRef(`${path}/${sub}`),
  });

  const evalFilter = (
    data: Record<string, unknown>,
    field: string,
    op: string,
    value: unknown
  ): boolean => {
    const val = field.split('.').reduce<unknown>((acc, part) => {
      if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[part];
      return undefined;
    }, data);
    if (op === '==') return val === value;
    if (op === '>=') return String(val ?? '') >= String(value ?? '');
    if (op === '<=') return String(val ?? '') <= String(value ?? '');
    if (op === 'in' && Array.isArray(value)) return value.includes(val);
    if (op === 'array-contains' && Array.isArray(val)) return val.includes(value);
    return false;
  };

  const makeQuery = (
    colPath: string,
    filters: Array<{ field: string; op: string; value: unknown }> = [],
    lim?: number
  ) => {
    const q = {
      where: (field: string, op: string, value: unknown) =>
        makeQuery(colPath, [...filters, { field, op, value }], lim),
      select: () => makeQuery(colPath, filters, lim),
      orderBy: () => makeQuery(colPath, filters, lim),
      limit: (n: number) => makeQuery(colPath, filters, n),
      startAfter: () => makeQuery(colPath, filters, lim),
      get: async () => {
        const prefix = `${colPath}/`;
        const matched = [...docs.keys()]
          .filter(path => {
            if (!path.startsWith(prefix)) return false;
            const rest = path.slice(prefix.length);
            if (rest.includes('/')) return false;
            const entry = docs.get(path)!;
            return filters.every(f => evalFilter(entry.data, f.field, f.op, f.value));
          })
          .sort()
          .slice(0, lim ?? Infinity)
          .map(path => makeSnap(path));
        return {
          empty: matched.length === 0,
          size: matched.length,
          docs: matched,
        };
      },
    };
    return q;
  };

  const makeColRef = (colPath: string) => ({
    doc: (id: string) => makeDocRef(`${colPath}/${id}`),
    ...makeQuery(colPath),
  });

  const firestore = {
    projectId: 'test-project',
    databaseId: '(default)',
    collection: (name: string) => makeColRef(name),
    getAll: async (...args: unknown[]) => {
      const last = args[args.length - 1];
      const refs =
        last && typeof last === 'object' && 'fieldMask' in last ? args.slice(0, -1) : args;
      return refs.map(ref => makeSnap((ref as { path: string }).path));
    },
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      if (onBeforeTransaction) {
        const hook = onBeforeTransaction;
        onBeforeTransaction = null;
        await hook();
      }
      const pendingOps: Array<() => void> = [];
      const tx = {
        get: async (refOrQuery: { path?: string; get?: () => Promise<unknown> }) => {
          if (refOrQuery.path) return makeSnap(refOrQuery.path);
          return refOrQuery.get?.();
        },
        getAll: async (...refs: Array<{ path: string }>) => refs.map(ref => makeSnap(ref.path)),
        set: (ref: { path: string }, data: Record<string, unknown>) => {
          pendingOps.push(() => put(ref.path, data));
        },
        update: (ref: { path: string }, patch: Record<string, unknown>) => {
          pendingOps.push(() => {
            const existing = docs.get(ref.path)?.data || {};
            put(ref.path, { ...existing, ...patch });
          });
        },
        create: (ref: { path: string }, data: Record<string, unknown>) => {
          if (docs.has(ref.path)) {
            const err = new Error(`ALREADY_EXISTS: ${ref.path}`) as Error & { code: number };
            err.code = 6;
            throw err;
          }
          pendingOps.push(() => put(ref.path, data));
        },
      };
      const result = await fn(tx);
      for (const op of pendingOps) op();
      return result;
    },
  };

  const hospital = {
    path: 'hospitals/hanga_roa',
    firestore,
    collection: (name: string) => makeColRef(`hospitals/hanga_roa/${name}`),
  };

  /** Creates a fresh hospital copy with identical clinical sources and zero materialized v3 indices. */
  const cloneCleanSources = () => {
    const clean = createControllableHospital();
    for (const [path, entry] of docs) {
      if (path.includes('/cudyrMonths/') || path.includes('/cudyrArchiveVersions/monthGuard_')) {
        continue;
      }
      clean.put(path, entry.data);
    }
    return clean;
  };

  return {
    hospital,
    docs,
    put,
    del,
    cloneCleanSources,
    setBeforeNextTx: (fn: (() => Promise<void>) | null) => {
      onBeforeTransaction = fn;
    },
  };
}

const seedDay = (
  env: ReturnType<typeof createControllableHospital>,
  date: string,
  episodeId: string,
  category = 'C2',
  observedAt = '2026-08-03T18:00:00.000Z'
) => {
  env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
    date,
    lastUpdated: `${date}T23:00:00.000Z`,
    beds: {
      R1: {
        bedId: 'R1',
        patientName: 'Paciente Concurrencia',
        rut: '11.111.111-1',
        documentType: 'RUT',
        clinicalEpisodeId: episodeId,
        bedMode: 'Cama',
        admissionDate: '2026-08-01',
        admissionTime: '08:00',
        pathology: 'Diagnóstico prueba',
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
  });
  const obsId = `obs-${date}`;
  env.put(`hospitals/hanga_roa/cudyrHistory/${obsId}`, {
    schemaVersion: 1,
    id: obsId,
    eventKey: `ev-${date}`,
    censusDate: date,
    attributionRule: 'hhr-night-v1',
    firstCapturedAt: `${date}T23:30:00.000Z`,
    lastVerifiedAt: `${date}T23:30:00.000Z`,
    firstCapturedBy: 'nurse@example.com',
    firstCaptureRunId: 'run-1',
    lastVerifiedRunId: 'run-1',
    captureCensusDate: date,
    captureContexts: [],
    evaluation: {
      clinicalEpisodeId: episodeId,
      source: 'gestion_camas',
      sourceEvaluationId: `src-${date}`,
      category,
      recordedAt: `${date}T23:15:00-06:00`,
      author: 'Enfermera Prueba',
      authorId: 'enf-1',
      authorRole: 'Enfermería',
    },
  });
  env.put(`hospitals/hanga_roa/cudyrCaptures/cap-${date}`, {
    schemaVersion: 1,
    id: `cap-${date}`,
    censusDate: date,
    observationIds: [obsId],
    receivedAt: observedAt,
    receivedBy: 'nurse@example.com',
    verifiedRunId: 'run-1',
    captureContexts: [],
    capture: {
      id: `cg-${date}`,
      clinicalEpisodeId: episodeId,
      sourceRunId: 'run-1',
      observedAt,
      status: 'observed',
      metadataStatus: 'complete',
      part: 0,
      totalParts: 1,
      totalEvaluations: 1,
    },
  });
};

describe('cudyrMonthStore concurrency guards, payload alignment, fail-closed integrity & indicator completeness', () => {
  it('prevents stale first materialization from overwriting an exclusion committed mid-prepare (P1-1)', async () => {
    const env = createControllableHospital();
    const date = '2026-08-01';
    seedDay(env, date, 'ep-race-1');

    // Pause Reader A right before its publish transaction; insert exclusion + let Reader B materialize first.
    env.setBeforeNextTx(async () => {
      env.put('hospitals/hanga_roa/cudyrDailyExclusions/excl-race-1', {
        id: 'excl-race-1',
        month: '2026-08',
        date,
        clinicalEpisodeId: 'ep-race-1',
        revision: 1,
        operationId: '00000000-0000-4000-8000-000000000001',
        reason: 'under_eight_hours',
        note: 'Menos de 8h',
        source: 'manual',
        updatedAt: '2026-09-05T19:00:00.000Z',
        updatedBy: { uid: 'u1', name: 'Nurse', email: 'n@example.com', role: 'nurse_hospital' },
      });
      await env.hospital.firestore.runTransaction(async (tx: unknown) => {
        const monthMap = await readMonthIndicesForDatesInTx(tx, env.hospital, [date]);
        applyDirtyMarksToMonthsInTx(tx, monthMap, {
          dates: [date],
          kind: 'daily-exclusion',
          operationId: 'op-1',
          onlyMutable: false,
        });
      });
      // Reader B materializes cleanly with 0 eligible before Reader A tries to commit its stale preparation!
      const bResult = await readMonthProjection(
        env.hospital,
        { month: '2026-08', detail: 'control' },
        new Date('2026-08-03T18:00:00.000Z')
      );
      expect(bResult.days[date].eligible).toBe(0);
      expect(bResult.days[date].revision).toBe(1);
    });

    // Reader A MUST detect conflict, retry from fresh state, and converge on 0 eligible (revision 1), NEVER 1 eligible!
    const aResult = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-03T18:00:00.000Z')
    );
    expect(aResult.days[date].eligible).toBe(0);
    expect(aResult.days[date].revision).toBe(1);

    const freshRead = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-03T18:00:00.000Z')
    );
    expect(freshRead.days[date].eligible).toBe(0);
    expect(freshRead.days[date].revision).toBe(1);
  });

  it('prevents stale frozen D1 rows from being returned under a newer D1 revision/fingerprint when B modifies D1 mid-request (P1-2)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-skew-1');
    // Materialize day 1 cleanly first (D1 = conforme, 1 eligible).
    const initial = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-02T19:00:00.000Z')
    );
    expect(initial.days['2026-08-01'].eligible).toBe(1);

    // Now open day 2 while D1 is frozen. Mid-prepare of D2, modify D1 via exclusion and materialize D1!
    seedDay(env, '2026-08-02', 'ep-skew-2');
    env.setBeforeNextTx(async () => {
      env.put('hospitals/hanga_roa/cudyrDailyExclusions/excl-d1', {
        id: 'excl-d1',
        month: '2026-08',
        date: '2026-08-01',
        clinicalEpisodeId: 'ep-skew-1',
        revision: 1,
        operationId: '00000000-0000-4000-8000-000000000002',
        reason: 'under_eight_hours',
        note: 'Exclusión concurrente D1',
        source: 'manual',
        updatedAt: '2026-08-04T19:00:00.000Z',
        updatedBy: { uid: 'u1', name: 'Nurse', email: 'n@example.com', role: 'nurse_hospital' },
      });
      await env.hospital.firestore.runTransaction(async (tx: unknown) => {
        const monthMap = await readMonthIndicesForDatesInTx(tx, env.hospital, ['2026-08-01']);
        applyDirtyMarksToMonthsInTx(tx, monthMap, {
          dates: ['2026-08-01'],
          kind: 'daily-exclusion',
          operationId: 'op-d1',
          onlyMutable: false,
        });
      });
      await readMonthProjection(
        env.hospital,
        { month: '2026-08', detail: 'control' },
        new Date('2026-08-04T19:00:00.000Z')
      );
    });

    const aRes = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:00:00.000Z')
    );
    const d1Payload = aRes.changedDays.find((d: { date: string }) => d.date === '2026-08-01');
    expect(d1Payload).toBeDefined();
    expect(d1Payload.revision).toBe(aRes.days['2026-08-01'].revision);
    expect(d1Payload.fingerprint).toBe(aRes.days['2026-08-01'].fingerprint);
    expect(d1Payload.rows[0].eligibility).toBe('no_elegible');
  });

  it('fails closed on missing conforme revision docs, recreates missing mutable revision docs, and surfaces missing audit evidence (P2-3, P2-8)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-int-1');
    // Day 2 has no capture -> mutable pending.
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Mutable',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-int-2',
          bedMode: 'Cama',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });

    const first = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:00:00.000Z')
    );
    expect(first.days['2026-08-01'].state).toBe('conforme');
    expect(first.days['2026-08-02'].state).toBe('pending');

    // Delete mutable day 2's revision doc -> MUST rebuild and write a new revision doc even with same fingerprint.
    env.del('hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-02_r1');
    const repaired = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:00:00.000Z')
    );
    expect(repaired.days['2026-08-02'].revision).toBe(2);
    expect(env.docs.has('hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-02_r2')).toBe(true);

    // Delete an observation referenced by full audit -> detail: 'full' MUST mark readIncomplete: true!
    env.del('hospitals/hanga_roa/cudyrHistory/obs-2026-08-01');
    const fullWithMissing = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'full' },
      new Date('2026-08-04T19:00:00.000Z')
    );
    expect(fullWithMissing.readIncomplete).toBe(true);
    expect(fullWithMissing.monthIssues.some((msg: string) => msg.includes('Evidencia'))).toBe(true);

    // Delete conforme day 1's immutable revision doc -> MUST fail closed with data-loss!
    env.del('hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-01_r1');
    await expect(
      readMonthProjection(
        env.hospital,
        { month: '2026-08', detail: 'control' },
        new Date('2026-08-04T19:00:00.000Z')
      )
    ).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('refuses unchanged shortcut on truncated knownDays and updates mutable recordVersion without minting a duplicate revision (P1-9, P2-7)', async () => {
    const env = createControllableHospital();
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T10:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Mutable',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-ver-1',
          bedMode: 'Cama',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    seedDay(env, '2026-08-02', 'ep-ver-2');

    const first = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-02T19:00:00.000Z')
    );

    // Truncated knownDays (missing day 2) with matching knownRevision MUST NOT return unchanged!
    const partialReply = await readMonthProjection(
      env.hospital,
      {
        month: '2026-08',
        detail: 'control',
        knownRevision: first.revision,
        knownDays: { '2026-08-01': first.days['2026-08-01'].revision },
      },
      new Date('2026-08-02T19:00:00.000Z')
    );
    expect(partialReply.state).toBe('ready');
    expect(partialReply.changedDays.map((d: { date: string }) => d.date)).toEqual(['2026-08-02']);

    // Mutate only lastUpdated on mutable day 1 -> updates recordVersion cleanly without minting r2!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      ...env.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data,
      lastUpdated: '2026-08-05T14:00:00.000Z',
    });
    const afterStamp = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-02T19:00:00.000Z')
    );
    expect(afterStamp.days['2026-08-01'].revision).toBe(1);
    expect(afterStamp.days['2026-08-01'].recordVersion).toContain('2026-08-05T14:00:00.000Z');
  });

  it('marks incomplete prior months as missing in indicator-summary instead of accepting partial ready subtotals (P1-11)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-ind-1');
    // Materialize 2026-08 on August 16 (only days 01..16 exist in index).
    await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-16T18:00:00.000Z')
    );

    // Query indicator-summary from October -> August only has days 01..16 so it MUST be `missing`!
    const summary = await readIndicatorSummary(
      env.hospital,
      { throughMonth: '2026-09' },
      new Date('2026-10-05T18:00:00.000Z')
    );
    expect(summary.months['2026-08'].state).toBe('missing');
  });

  it('bumps monthGuard when writing an exclusion for an unmaterialized date inside an existing month index (P1-A)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-a-1');
    // Materialize month index with day 1 ONLY.
    const day1Only = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-01T18:00:00.000Z')
    );
    expect(Object.keys(day1Only.days)).toEqual(['2026-08-01']);

    // Now seed day 2 and pause Reader A right before committing day 2 while a real exclusion commits for day 2!
    seedDay(env, '2026-08-02', 'ep-a-2');
    env.setBeforeNextTx(async () => {
      await saveCudyrExclusion({
        hospital: env.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env.hospital.firestore.runTransaction(fn),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        data: {
          kind: 'save-daily-exclusion',
          schemaVersion: 1,
          confirmed: true,
          date: '2026-08-02',
          clinicalEpisodeId: 'ep-a-2',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000000a02',
          reason: 'under_eight_hours',
          note: 'Exclusión concurrente día no materializado',
        },
      });
    });

    const res = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:00:00.000Z')
    );
    expect(res.days['2026-08-02'].eligible).toBe(0);
    expect(res.days['2026-08-02'].state).toBe('conforme');
  });

  it('tracks D+1 neighbor discharge changes (sequential, concurrent, and across month boundary) (P1-B1, B2, B3)', async () => {
    const env = createControllableHospital();
    // Day 1 mutable pending (no capture yet), day 2 open initially.
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Vecino',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-b-1',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T10:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });

    const initial = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-02T19:00:00.000Z')
    );
    expect(initial.days['2026-08-01'].eligible).toBe(1);
    expect(initial.days['2026-08-01'].state).toBe('pending');

    // B1: Add 00:30 discharge exclusively to D+1 (2026-08-02) -> next read MUST recalculate D!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T20:00:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-b1',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente Vecino',
          rut: '11.111.111-1',
          time: '00:30',
          movementDate: '2026-08-02',
          clinicalEpisodeId: 'ep-b-1',
        },
      ],
      transfers: [],
      cma: [],
    });
    const afterB1 = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-02T19:00:00.000Z')
    );
    expect(afterB1.days['2026-08-01'].eligible).toBe(0);
    expect(afterB1.days['2026-08-01'].state).toBe('conforme');

    // B2: Concurrent 00:30 discharge added to open D+1 mid-prepare of D (2026-08-10)!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-10', {
      date: '2026-08-10',
      lastUpdated: '2026-08-10T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente B2',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-b-2',
          bedMode: 'Cama',
          admissionDate: '2026-08-08',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-11', {
      date: '2026-08-11',
      lastUpdated: '2026-08-11T10:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/cudyrCaptures/cap-b2', {
      schemaVersion: 1,
      id: 'cap-b2',
      censusDate: '2026-08-11',
      observationIds: [],
      receivedAt: '2026-08-11T19:00:00.000Z',
      receivedBy: 'nurse@example.com',
      verifiedRunId: 'run-1',
      captureContexts: [],
      capture: {
        id: 'cap-b2-group-0001',
        clinicalEpisodeId: 'ep-b-2',
        sourceRunId: 'run-1',
        observedAt: '2026-08-11T19:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 0,
      },
    });
    env.setBeforeNextTx(async () => {
      env.put('hospitals/hanga_roa/dailyRecords/2026-08-11', {
        date: '2026-08-11',
        lastUpdated: '2026-08-11T19:05:00.000Z',
        beds: {},
        discharges: [
          {
            id: 'dis-b2',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente B2',
            rut: '22.222.222-2',
            time: '00:30',
            movementDate: '2026-08-11',
            clinicalEpisodeId: 'ep-b-2',
          },
        ],
        transfers: [],
        cma: [],
      });
    });
    const afterB2 = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-11T19:10:00.000Z')
    );
    expect(afterB2.days['2026-08-10'].eligible).toBe(0);
    expect(afterB2.days['2026-08-10'].state).toBe('conforme');

    // B3: Month boundary 00:30 discharge on 2026-09-01 reconciles 2026-08-31!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-08-31T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Frontera',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-b-3',
          bedMode: 'Cama',
          admissionDate: '2026-08-29',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-01T19:00:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-b3',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente Frontera',
          rut: '33.333.333-3',
          time: '00:30',
          movementDate: '2026-09-01',
          clinicalEpisodeId: 'ep-b-3',
        },
      ],
      transfers: [],
      cma: [],
    });
    const afterB3 = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-09-02T19:00:00.000Z')
    );
    expect(afterB3.days['2026-08-31'].eligible).toBe(0);
    expect(afterB3.days['2026-08-31'].state).toBe('conforme');
  });

  it('hardens approval against mutable census changes, tampered/missing day revisions, and active v2 official coexistence (P1-C, P1-D, P1-J, P2-D)', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      const date = `2026-09-${String(d).padStart(2, '0')}`;
      seedDay(env, date, 'ep-app-1', 'C2', '2026-10-05T18:00:00.000Z');
    }
    const base = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: base.days[date].revision,
        fingerprint: base.days[date].fingerprint,
      };
    });

    // P1-C: Mark day 30 mutable (`state: 'pending'`, `approvable: true`) and mutate its dailyRecord -> approval MUST abort!
    const idxSnap = env.docs.get('hospitals/hanga_roa/cudyrMonths/2026-09')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idxSnap.days['2026-09-30'].state = 'pending';
    idxSnap.days['2026-09-30'].reason = 'census_missing';
    env.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      ...(env.docs.get('hospitals/hanga_roa/dailyRecords/2026-09-30')!.data as Record<
        string,
        unknown
      >),
      lastUpdated: '2026-10-05T20:00:00.000Z',
    });
    await expect(
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: base.revision,
            reason: 'Cierre oficial prueba con censo cambiado.',
            operationId: 'op-p1c-000000000001',
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc('a'.repeat(64)),
          requestHash: 'b'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:05:00.000Z',
        })
      )
    ).rejects.toMatchObject({ code: 'aborted' });

    // Restore day 30 as conforme; now tamper the inner gzip payload of day 1 while keeping its metadata fingerprint (P2-D + P1-D)!
    idxSnap.days['2026-09-30'].state = 'conforme';
    delete idxSnap.days['2026-09-30'].reason;
    const rev1Path = 'hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r1';
    const origRev1 = env.docs.get(rev1Path)!.data;
    env.put(rev1Path, {
      ...origRev1,
      payload: gzipSync(
        Buffer.from(
          JSON.stringify({
            rows: [],
            coverage: { date: '2026-09-01', state: 'disponible', lastSyncedAt: '', runId: '' },
            archive: { date: '2026-09-01', state: 'complete', reason: 'OK' },
            exclusions: [],
            issues: [],
            evidence: {},
            context: { neonatalContexts: {} },
          }),
          'utf8'
        )
      ),
    });
    // Both clean read AND approval MUST fail closed with `data-loss`!
    await expect(
      readMonthProjection(
        env.hospital,
        { month: '2026-09', detail: 'control' },
        new Date('2026-10-05T19:00:00.000Z')
      )
    ).rejects.toMatchObject({ code: 'data-loss' });
    await expect(
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: base.revision,
            reason: 'Cierre oficial prueba con payload alterado.',
            operationId: 'op-p2d-000000000001',
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc('c'.repeat(64)),
          requestHash: 'd'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:05:00.000Z',
        })
      )
    ).rejects.toMatchObject({ code: 'data-loss' });

    // Restore valid rev1; now simulate a valid Policy v2 official report existing concurrently (P1-J)!
    env.put(rev1Path, origRev1);
    const v2SourceVersion = await sourceVersion(env.hospital, '2026-09', []);
    env.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-09',
      sourceVersion: v2SourceVersion,
      version: 'e'.repeat(64),
      savedAt: '2026-10-05T19:30:00.000Z',
      episodes: [],
      encoding: 'gzip-base64',
      report: gzipSync(Buffer.from(JSON.stringify({ rows: [], coverage: [] }), 'utf8')).toString(
        'base64'
      ),
    });
    await expect(
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: base.revision,
            reason: 'Cierre v3 no debe desplazar a un oficial v2 vigente.',
            operationId: 'op-p1j-000000000001',
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc('f'.repeat(64)),
          requestHash: '1'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:05:00.000Z',
        })
      )
    ).rejects.toMatchObject({ code: 'failed-precondition' });
  });

  it('isolates day-scoped reconciliation issues, checks mutable stamps in indicator-summary, and uses a fresh clock on retry (P1-H, P1-I, P2-A)', async () => {
    const env = createControllableHospital();
    // P1-H: Day 1 has valid observation & capture; day 2 has a documentary review referencing a missing supplement!
    seedDay(env, '2026-08-01', 'ep-h-1');
    seedDay(env, '2026-08-02', 'ep-h-2');
    env.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
      schemaVersion: 1,
      month: '2026-08',
      revision: 1,
      verification: 'reviewed_documentary_context',
      updatedAt: '2026-08-04T10:00:00.000Z',
      reviewedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      files: [],
      reconstructedDays: [],
      entries: [
        {
          date: '2026-08-02',
          reportId: '9'.repeat(64), // missing supplement -> emits day-scoped issue ONLY for 2026-08-02!
          sourceRow: 10,
          clinicalEpisodeId: 'ep-h-2',
          admissionAt: '2026-08-01T10:00:00-06:00',
          dischargeAt: '2026-08-04T10:00:00-06:00',
          modality: 'hospitalizacion',
          group: 'intermedia',
          bedId: 'R1',
          bedName: 'R1',
          document: '11111111-1',
          documentType: 'RUT',
          basis: 'reviewed_documentary_context',
          reason: 'Prueba de aislamiento de incidencia localizada.',
          evidenceHashes: ['a'.repeat(64)],
        },
      ],
    });

    const withIssue = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:00:00.000Z')
    );
    // Day 2 is pending with its localized issue; day 1 MUST remain unaffected & `conforme`!
    expect(withIssue.days['2026-08-01'].state).toBe('conforme');
    expect(withIssue.days['2026-08-02'].state).toBe('pending');
    expect(
      withIssue.changedDays
        .find((d: { date: string }) => d.date === '2026-08-02')
        ?.issues.some((i: string) => i.includes('2026-08-02'))
    ).toBe(true);
    expect(
      withIssue.changedDays.find((d: { date: string }) => d.date === '2026-08-01')?.issues
    ).toEqual([]);

    // P1-I: Seed full August (days 1..31, with day 31 mutable pending), materialize, then edit day 31 dailyRecord directly!
    for (let d = 3; d <= 31; d += 1) {
      const date = `2026-08-${String(d).padStart(2, '0')}`;
      if (d < 31) {
        seedDay(env, date, 'ep-h-1');
      } else {
        env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
          date,
          lastUpdated: `${date}T23:00:00.000Z`,
          beds: {
            R1: {
              bedId: 'R1',
              patientName: 'Paciente Mutable 31',
              rut: '44.444.444-4',
              documentType: 'RUT',
              clinicalEpisodeId: 'ep-mut-31',
              bedMode: 'Cama',
              admissionDate: '2026-08-29',
              admissionTime: '08:00',
            },
          },
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
    }
    await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-09-05T19:00:00.000Z')
    );
    // Mutate day 31 dailyRecord WITHOUT touching cudyrMonths/2026-08 -> indicator MUST NOT accept stale ready!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-09-06T12:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const indicatorAfterMutate = await readIndicatorSummary(
      env.hospital,
      { throughMonth: '2026-09' },
      new Date('2026-09-06T19:00:00.000Z')
    );
    expect(indicatorAfterMutate.months['2026-08'].state).toBe('missing');

    // P2-A: Fresh clock on retry — capture arrives 1s after attempt 0 started!
    const envClock = createControllableHospital();
    envClock.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Reloj',
          rut: '55.555.555-5',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-clock-1',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    let currentMs = Date.parse('2026-08-03T18:00:00.000Z');
    envClock.setBeforeNextTx(async () => {
      // 1 second after attempt 0 started, an empty complete capture is archived & bumps monthGuard.
      const receivedAt = new Date(currentMs + 1000).toISOString();
      currentMs += 2000;
      envClock.put('hospitals/hanga_roa/cudyrCaptures/cap-clock-1', {
        schemaVersion: 1,
        id: 'cap-clock-1',
        censusDate: '2026-08-02',
        observationIds: [],
        receivedAt,
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-clock',
        captureContexts: [],
        capture: {
          id: 'cap-clock-group-01',
          clinicalEpisodeId: 'ep-clock-1',
          sourceRunId: 'run-clock',
          observedAt: receivedAt,
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 0,
        },
      });
      await envClock.hospital.firestore.runTransaction(async (tx: unknown) => {
        const monthMap = await readMonthIndicesForDatesInTx(tx, envClock.hospital, ['2026-08-01']);
        applyDirtyMarksToMonthsInTx(tx, monthMap, {
          dates: ['2026-08-01'],
          kind: 'archive-cudyr',
          operationId: 'run-clock',
          onlyMutable: true,
        });
      });
    });
    const clockResult = await readMonthProjection(
      envClock.hospital,
      { month: '2026-08', detail: 'control' },
      () => new Date(currentMs)
    );
    expect(clockResult.days['2026-08-01'].state).toBe('conforme');
  });

  it('uses live movements of an edited conforme D+1 neighbor matching a clean rebuild while keeping D+1 frozen (R3-01)', async () => {
    const env = createControllableHospital();
    // D01 mutable/pending (no capture yet); D02 already conforme!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente D1',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r301',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    seedDay(env, '2026-08-02', 'ep-other-d2', 'C2', '2026-08-04T18:00:00.000Z');
    const now = new Date('2026-08-04T19:00:00.000Z');
    const initial = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    expect(initial.days['2026-08-01'].state).toBe('pending');
    expect(initial.days['2026-08-01'].eligible).toBe(1);
    expect(initial.days['2026-08-02'].state).toBe('conforme');
    const d2RevBefore = initial.days['2026-08-02'].revision;
    const d2FpBefore = initial.days['2026-08-02'].fingerprint;

    // Now add a 00:30 discharge for ep-r301 into D02's dailyRecord AND complete D01 capture!
    const d2Orig = env.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-02')!.data;
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      ...d2Orig,
      lastUpdated: '2026-08-04T20:00:00.000Z',
      discharges: [
        {
          id: 'dis-r301',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente D1',
          rut: '11.111.111-1',
          time: '00:30',
          movementDate: '2026-08-02',
          clinicalEpisodeId: 'ep-r301',
        },
      ],
    });
    env.put('hospitals/hanga_roa/cudyrCaptures/cap-r301', {
      schemaVersion: 1,
      id: 'cap-r301',
      censusDate: '2026-08-02',
      observationIds: [],
      receivedAt: '2026-08-04T20:01:00.000Z',
      receivedBy: 'nurse@example.com',
      verifiedRunId: 'run-r301',
      captureContexts: [],
      capture: {
        id: 'cap-r301-group',
        clinicalEpisodeId: 'ep-r301',
        sourceRunId: 'run-r301',
        observedAt: '2026-08-04T20:01:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 0,
      },
    });

    const incremental = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T20:10:00.000Z')
    );
    const clean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T20:10:00.000Z')
    );
    expect(incremental.days['2026-08-01'].eligible).toBe(0);
    expect(clean.days['2026-08-01'].eligible).toBe(0);
    expect(incremental.days['2026-08-01'].state).toBe('conforme');
    // D02 stays strictly frozen at its original conforme revision & fingerprint!
    expect(incremental.days['2026-08-02'].revision).toBe(d2RevBefore);
    expect(incremental.days['2026-08-02'].fingerprint).toBe(d2FpBefore);
  });

  it('invalidates continuity-reconstructed D02 when anchor D01 is excluded, matching clean rebuild (R3-03)', async () => {
    const env = createControllableHospital();
    const ep = 'ep-r303-cont';
    const makeAnchor = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        H1C1: {
          bedId: 'H1C1',
          patientName: 'Paciente Continuidad',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-01', makeAnchor('2026-08-01'));
    // D02 intentionally missing (`sin_censo`), reconstructed via documentary context + continuity!
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-03', makeAnchor('2026-08-03'));
    env.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
      schemaVersion: 1,
      month: '2026-08',
      revision: 1,
      verification: 'reviewed_documentary_context',
      updatedAt: '2026-08-05T10:00:00.000Z',
      reviewedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      files: [],
      entries: [],
      reconstructedDays: [
        {
          date: '2026-08-02',
          reason: 'Reconstrucción documental de prueba para día intermedio.',
          evidenceHashes: ['a'.repeat(64)],
        },
      ],
    });
    const now = new Date('2026-08-05T19:00:00.000Z');
    const before = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    expect(before.days['2026-08-02'].eligible).toBe(1);

    // Exclude anchor D01 (`not_hospitalized`) -> MUST invalidate continuity-dependent D02!
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-08-01',
        clinicalEpisodeId: ep,
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000000303',
        reason: 'not_hospitalized',
        note: 'Paciente no hospitalizado el 01-08',
      },
    });

    const afterIncremental = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    const afterClean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    expect(afterIncremental.days['2026-08-02'].eligible).toBe(0);
    expect(afterClean.days['2026-08-02'].eligible).toBe(0);
  });

  it('aborts and retries when an annulment arrives mid-prepare on a conforme+dirty day (R3-04)', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-r304', 'C2', '2026-08-03T18:00:00.000Z');
    const now = new Date('2026-08-04T19:00:00.000Z');
    const initial = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      now
    );
    expect(initial.days['2026-08-01'].state).toBe('conforme');
    expect(initial.days['2026-08-01'].categorized).toBe(1);

    // Exclude then undo exclusion so 2026-08-01 enters the `conforme + dirty` state!
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-08-01',
        clinicalEpisodeId: 'ep-r304',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000030401',
        reason: 'under_eight_hours',
        note: 'Exclusión temporal',
      },
    });
    await readMonthProjection(env.hospital, { month: '2026-08', detail: 'control' }, now);
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-08-01',
        clinicalEpisodeId: 'ep-r304',
        expectedRevision: 1,
        operationId: '00000000-0000-4000-8000-000000030402',
        reason: null,
        note: 'Deshacer exclusión',
      },
    });

    // Pause right before publish tx and inject an `onlyMutable: true` annulment for the same day!
    env.setBeforeNextTx(async () => {
      env.put('hospitals/hanga_roa/cudyrHistory/obs-2026-08-01-del', {
        schemaVersion: 1,
        id: 'obs-2026-08-01-del',
        eventKey: 'ev-2026-08-01',
        censusDate: '2026-08-01',
        attributionRule: 'hhr-night-v1',
        firstCapturedAt: '2026-08-04T19:01:00.000Z',
        firstCapturedBy: 'nurse@example.com',
        lastVerifiedAt: '2026-08-04T19:01:00.000Z',
        firstCaptureRunId: 'run-annul',
        lastVerifiedRunId: 'run-annul',
        captureCensusDate: '2026-08-01',
        captureContexts: [],
        evaluation: {
          clinicalEpisodeId: 'ep-r304',
          sourceEvaluationId: 'src-2026-08-01',
          source: 'gestion_camas',
          recordedAt: '2026-08-01T23:15:00-06:00',
          category: 'C2',
          author: 'Enfermera Prueba',
          isDeleted: true,
        },
      });
      await env.hospital.firestore.runTransaction(async (tx: unknown) => {
        const monthMap = await readMonthIndicesForDatesInTx(tx, env.hospital, ['2026-08-01']);
        applyDirtyMarksToMonthsInTx(tx, monthMap, {
          dates: ['2026-08-01'],
          kind: 'archive-cudyr',
          operationId: 'run-annul',
          onlyMutable: true,
          now: '2026-08-04T19:01:00.000Z',
        });
      });
    });

    const afterRace = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:05:00.000Z')
    );
    const clean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:05:00.000Z')
    );
    expect(afterRace.days['2026-08-01'].categorized).toBe(0);
    expect(clean.days['2026-08-01'].categorized).toBe(0);
  });

  it('detects tampered context.dailyMovements (R3-05) and missing/contradictory evidence across all collections on full read and approval (R3-06)', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      const date = `2026-09-${String(d).padStart(2, '0')}`;
      seedDay(env, date, 'ep-r305', 'C2', '2026-10-05T18:00:00.000Z');
    }
    const octSup = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000030601',
      capture: {
        source: 'extension_monthly_report' as const,
        observedAt: '2026-10-05T18:00:00Z',
      },
    };
    const savedSup = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: octSup,
    });

    const base = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(base.readIncomplete).toBe(false);
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: base.days[date].revision,
        fingerprint: base.days[date].fingerprint,
      };
    });
    const tryApprove = (opId: string) =>
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: base.revision,
            reason: 'Prueba de integridad completa de contexto y evidencia.',
            operationId: opId,
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc(opId.padEnd(64, '0').slice(0, 64)),
          requestHash: '2'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:00:00.000Z',
        })
      );

    // R3-05: Alter ONLY `context.dailyMovements` inside compressed revision doc of 2026-09-02!
    const rev2Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-02_r${base.days['2026-09-02'].revision}`;
    const origRev2 = env.docs.get(rev2Path)!.data;
    const decoded2 = JSON.parse(gunzipSync(origRev2.payload as Buffer).toString('utf8'));
    decoded2.context = {
      ...(decoded2.context || {}),
      dailyMovements: [
        {
          id: 'tampered-dis',
          section: 'discharges',
          censusDate: '2026-09-02',
          movementDate: '2026-09-02',
          time: '00:30',
          bedId: 'R1',
          clinicalEpisodeId: 'ep-r305',
        },
      ],
    };
    env.put(rev2Path, {
      ...origRev2,
      payload: gzipSync(Buffer.from(JSON.stringify(decoded2), 'utf8')),
    });
    await expect(
      readMonthProjection(
        env.hospital,
        { month: '2026-09', detail: 'full' },
        new Date('2026-10-05T19:00:00.000Z')
      )
    ).rejects.toMatchObject({ code: 'data-loss' });
    await expect(tryApprove('op-r305-tamper-ctx')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(rev2Path, origRev2);

    // R3-06 Variant A: Delete referenced supplement -> full read marks incomplete AND approval fails closed!
    const supPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup.id}`;
    const origSup = env.docs.get(supPath)!.data;
    env.del(supPath);
    const fullMissingSup = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingSup.readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-missing-sup')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(supPath, origSup);

    // R3-06 Variant B: Delete referenced observation -> full read marks incomplete AND approval fails closed!
    const obsPath = 'hospitals/hanga_roa/cudyrHistory/obs-2026-09-01';
    const origObs = env.docs.get(obsPath)!.data;
    env.del(obsPath);
    const fullMissingObs = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingObs.readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-missing-obs')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(obsPath, origObs);

    // R3-06 Variant C: Mutate observation category C2 -> A1 keeping same ID -> full read incomplete AND approval fails closed!
    env.put(obsPath, {
      ...origObs,
      evaluation: {
        ...(origObs.evaluation as Record<string, unknown>),
        category: 'A1',
      },
    });
    const fullMutatedObs = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMutatedObs.readIncomplete).toBe(true);
    await expect(tryApprove('op-r306-mutated-obs')).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('prevents v3 approval from displacing a v2 official report active via unchangedFollowingMorning (R3-09) and passes fresh clock through indicator refresh (extra P2-A)', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      seedDay(
        env,
        `2026-09-${String(d).padStart(2, '0')}`,
        'ep-r309',
        'C2',
        '2026-10-05T18:00:00.000Z'
      );
    }
    const base = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: base.days[date].revision,
        fingerprint: base.days[date].fingerprint,
      };
    });

    // Persist first October supplement BEFORE saving v2 official report.
    const sup1 = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000030901',
      capture: {
        source: 'extension_monthly_report' as const,
        observedAt: '2026-10-05T17:00:00Z',
      },
    };
    const savedSup1 = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: sup1,
    });
    const sup1Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup1.id}`;
    env.put(sup1Path, {
      ...env.docs.get(sup1Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const v2SourceVersion = await sourceVersion(env.hospital, '2026-09', []);
    env.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-09',
      sourceVersion: v2SourceVersion,
      version: 'a'.repeat(64),
      savedAt: '2026-10-06T00:00:00.000Z',
      episodes: [],
      encoding: 'gzip-base64',
      report: gzipSync(Buffer.from(JSON.stringify({ rows: [], coverage: [] }), 'utf8')).toString(
        'base64'
      ),
    });

    // Add a second October supplement AFTER savedAt with identical Oct 01 morning column!
    const sup2Base = supplementRequest();
    const sup2Report = {
      ...sup2Base.report,
      patients: [
        ...sup2Base.report.patients,
        {
          ...sup2Base.report.patients[0]!,
          sourceRow: 6,
          ordinal: 2,
          patientName: 'Paciente Nuevo Oct',
          document: 'ID-TEST-2',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 4 ? 'B1' : '',
            category: i === 4 ? 'B1' : null,
            state: i === 4 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const sup2 = {
      ...sup2Base,
      operationId: '00000000-0000-4000-8000-000000030902',
      file: { name: 'synthetic-v2.xls', base64: supplementBytes(sup2Report) },
      report: sup2Report,
      capture: {
        source: 'extension_monthly_report' as const,
        observedAt: '2026-10-07T17:00:00Z',
      },
    };
    const savedSup2 = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: sup2,
    });
    const sup2Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup2.id}`;
    env.put(sup2Path, {
      ...env.docs.get(sup2Path)!.data,
      importedAt: '2026-10-07T18:00:00.000Z',
    });

    // readOfficialReport recognizes v2 as active via unchangedFollowingMorning -> v3 approval MUST reject!
    const v2Read = await readOfficialReport(env.hospital, { month: '2026-09' });
    expect(v2Read.state).toBe('ready');
    const latestIndex = env.docs.get('hospitals/hanga_roa/cudyrMonths/2026-09')!.data as {
      revision: number;
    };
    await expect(
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: latestIndex.revision,
            reason: 'No debe desplazar v2 vigente por primera mañana sin cambios.',
            operationId: 'op-r309-block-v3-001',
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc('9'.repeat(64)),
          requestHash: '8'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-08T19:00:00.000Z',
        })
      )
    ).rejects.toMatchObject({ code: 'failed-precondition' });

    // Extra P2-A: Indicator refresh retries with a fresh clock when capture arrives during conflict!
    const envInd = createControllableHospital();
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Indicador',
          rut: '66.666.666-6',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-ind-clock',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    let indMs = Date.parse('2026-08-03T18:00:00.000Z');
    envInd.setBeforeNextTx(async () => {
      const receivedAt = new Date(indMs + 1000).toISOString();
      indMs += 2000;
      envInd.put('hospitals/hanga_roa/cudyrCaptures/cap-ind-clock', {
        schemaVersion: 1,
        id: 'cap-ind-clock',
        censusDate: '2026-08-02',
        observationIds: [],
        receivedAt,
        receivedBy: 'nurse@example.com',
        verifiedRunId: 'run-ind-clock',
        captureContexts: [],
        capture: {
          id: 'cap-ind-clock-grp',
          clinicalEpisodeId: 'ep-ind-clock',
          sourceRunId: 'run-ind-clock',
          observedAt: receivedAt,
          status: 'observed',
          metadataStatus: 'complete',
          part: 0,
          totalParts: 1,
          totalEvaluations: 0,
        },
      });
      await envInd.hospital.firestore.runTransaction(async (tx: unknown) => {
        const monthMap = await readMonthIndicesForDatesInTx(tx, envInd.hospital, ['2026-08-01']);
        applyDirtyMarksToMonthsInTx(tx, monthMap, {
          dates: ['2026-08-01'],
          kind: 'archive-cudyr',
          operationId: 'run-ind-clock',
          onlyMutable: true,
        });
      });
    });
    const indSummary = await readIndicatorSummary(
      envInd.hospital,
      { throughMonth: '2026-08' },
      () => new Date(indMs)
    );
    expect(indSummary.months['2026-08'].state).toBe('ready');
    expect(indSummary.months['2026-08'].pendingDays).toBe(0);
  });

  it('invalidates first-night recovery when D+1 anchor is excluded (R4-01) and flags cross-month documentary conflict after prior month conforme (R4-02 Half B)', async () => {
    // R4-01: First night 2026-10-01 recovered from census 2026-10-02 + Oct XLS cell 2026-10-02!
    const env = createControllableHospital();
    const ep = 'ep-r401-first-night';
    env.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Primera Noche',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-10-01',
          admissionTime: '10:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const supBase = supplementRequest();
    const supReport = {
      ...supBase.report,
      patients: [
        {
          ...supBase.report.patients[0]!,
          patientName: 'Paciente Primera Noche',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 1 ? 'C2' : '',
            category: i === 1 ? 'C2' : null,
            state: i === 1 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedR401Sup = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...supBase,
        operationId: '00000000-0000-4000-8000-000000040101',
        file: { name: 'r401.xls', base64: supplementBytes(supReport) },
        report: supReport,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-05T18:00:00Z' },
      },
    });
    const r401SupPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedR401Sup.id}`;
    env.put(r401SupPath, {
      ...env.docs.get(r401SupPath)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const now = new Date('2026-10-05T19:00:00.000Z');
    const before = await readMonthProjection(
      env.hospital,
      { month: '2026-10', detail: 'control' },
      now
    );
    expect(before.days['2026-10-01'].eligible).toBe(1);
    expect(before.days['2026-10-01'].categorized).toBe(1);
    expect(before.days['2026-10-01'].state).toBe('conforme');

    // Exclude anchor 2026-10-02 (`not_hospitalized`) -> 2026-10-01 MUST recalculate to match clean rebuild!
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-10-02',
        clinicalEpisodeId: ep,
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000040102',
        reason: 'not_hospitalized',
        note: 'Exclusión de ancla de primera noche',
      },
    });
    const afterInc = await readMonthProjection(
      env.hospital,
      { month: '2026-10', detail: 'control' },
      now
    );
    const afterClean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      now
    );
    expect(afterInc.days['2026-10-01'].eligible).toBe(0);
    expect(afterClean.days['2026-10-01'].eligible).toBe(0);
    expect(afterInc.days['2026-10-01'].state).toBe(afterClean.days['2026-10-01'].state);

    // R4-02 Half B: Sep 30 materialized `conforme` via Oct 01 XLS (no time), THEN Oct 01 20:15 arrives!
    const envCross = createControllableHospital();
    const epCross = 'ep-r402-cross';
    const mkCrossRecord = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Frontera Conflicto',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epCross,
          bedMode: 'Cama',
          admissionDate: '2026-09-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envCross.put('hospitals/hanga_roa/dailyRecords/2026-09-30', mkCrossRecord('2026-09-30'));
    envCross.put('hospitals/hanga_roa/dailyRecords/2026-10-01', mkCrossRecord('2026-10-01'));
    const octSupBase = supplementRequest();
    const octSupReport = {
      ...octSupBase.report,
      patients: [
        {
          ...octSupBase.report.patients[0]!,
          patientName: 'Paciente Frontera Conflicto',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 0 ? 'C2' : '',
            category: i === 0 ? 'C2' : null,
            state: i === 0 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedR402Sup = await saveCudyrSupplement({
      hospital: envCross.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        envCross.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...octSupBase,
        operationId: '00000000-0000-4000-8000-000000040201',
        file: { name: 'r402-oct.xls', base64: supplementBytes(octSupReport) },
        report: octSupReport,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-05T18:00:00Z' },
      },
    });
    const r402SupPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedR402Sup.id}`;
    envCross.put(r402SupPath, {
      ...envCross.docs.get(r402SupPath)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    // 1. Materialize September FIRST -> 2026-09-30 becomes `conforme` with C2 from Oct 01 XLS!
    const sep = await readMonthProjection(
      envCross.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(sep.days['2026-09-30'].state).toBe('conforme');
    expect(sep.days['2026-09-30'].categorized).toBe(1);
    const sep30Rev = sep.days['2026-09-30'].revision;

    // 2. Now Oct 01 20:15 evening observation arrives AFTER Sep 30 is already conforme!
    envCross.put('hospitals/hanga_roa/cudyrHistory/obs-oct01-late-eve', {
      schemaVersion: 1,
      id: 'obs-oct01-late-eve',
      eventKey: 'ev-oct01-late-eve',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-06T10:00:00.000Z',
      lastVerifiedAt: '2026-10-06T10:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-late',
      lastVerifiedRunId: 'run-late',
      captureCensusDate: '2026-10-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: epCross,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-oct01-late',
        category: 'C2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf Turno',
      },
    });
    const oct = await readMonthProjection(
      envCross.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-06T19:00:00.000Z')
    );
    // Sep 30 stays immutable, while Oct 01 flags cross-month conflict (`pending / identity_conflict`, `categorized: 0`, `approvable: false`)!
    expect(
      (
        envCross.docs.get('hospitals/hanga_roa/cudyrMonths/2026-09')!.data as {
          days: Record<string, { revision: number }>;
        }
      ).days['2026-09-30'].revision
    ).toBe(sep30Rev);
    expect(oct.days['2026-10-01'].categorized).toBe(0);
    expect(oct.days['2026-10-01'].state).toBe('pending');
    expect(oct.days['2026-10-01'].reason).toBe('identity_conflict');
    expect(oct.days['2026-10-01'].approvable).toBe(false);
  });

  it('rejects altered capture metadataStatus, stripped observation fields (R4-03), and deleted nextDayObservations (R4-04) on full read and approval', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      seedDay(
        env,
        `2026-09-${String(d).padStart(2, '0')}`,
        'ep-r403',
        'C2',
        '2026-10-05T18:00:00.000Z'
      );
    }
    // Add an Oct 01 nextDayObservation referenced by Sep 30 (R4-04)!
    env.put('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01-next', {
      schemaVersion: 1,
      id: 'obs-2026-10-01-next',
      eventKey: 'ev-2026-10-01-next',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-02T10:00:00.000Z',
      lastVerifiedAt: '2026-10-02T10:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-next',
      lastVerifiedRunId: 'run-next',
      captureCensusDate: '2026-10-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: 'ep-r403',
        source: 'gestion_camas',
        sourceEvaluationId: 'src-next-oct1',
        category: 'C2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf',
      },
    });
    const base = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(base.readIncomplete).toBe(false);
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: base.days[date].revision,
        fingerprint: base.days[date].fingerprint,
      };
    });
    const tryApprove = (opId: string) =>
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: base.revision,
            reason: 'Prueba de digest de evidencia R4-03 y R4-04.',
            operationId: opId,
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc(opId.padEnd(64, '0').slice(0, 64)),
          requestHash: '3'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:00:00.000Z',
        })
      );

    // R4-03 Variant 1: Mutate capture `metadataStatus` complete -> partial!
    const capPath = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-09-01';
    const origCap = env.docs.get(capPath)!.data;
    env.put(capPath, {
      ...origCap,
      capture: { ...(origCap.capture as Record<string, unknown>), metadataStatus: 'partial' },
    });
    const fullCapMut = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullCapMut.readIncomplete).toBe(true);
    await expect(tryApprove('op-r403-cap-partial')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(capPath, origCap);

    // R4-03 Variant 2: Strip `recordedAt` and `sourceEvaluationId` from persisted observation!
    const obsPath = 'hospitals/hanga_roa/cudyrHistory/obs-2026-09-01';
    const origObs = env.docs.get(obsPath)!.data;
    const strippedEval = { ...(origObs.evaluation as Record<string, unknown>) };
    delete strippedEval.recordedAt;
    delete strippedEval.sourceEvaluationId;
    env.put(obsPath, { ...origObs, evaluation: strippedEval });
    const fullObsStrip = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullObsStrip.readIncomplete).toBe(true);
    await expect(tryApprove('op-r403-obs-strip')).rejects.toMatchObject({ code: 'data-loss' });
    env.put(obsPath, origObs);

    // R4-04: Delete nextDayObservation (`2026-10-01`) referenced by Sep 30!
    const nextObsPath = 'hospitals/hanga_roa/cudyrHistory/obs-2026-10-01-next';
    env.del(nextObsPath);
    const fullMissingNext = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingNext.readIncomplete).toBe(true);
    await expect(tryApprove('op-r404-missing-next')).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('invalidates prior month via capture sourcePlacements during first materialization (R4-05) and propagates earlier discharges to sibling mutable days (R4-06)', async () => {
    // R4-05: First materialization of August paused mid-prepare while a Sept 02 capture with 0
    // evaluations and a CMA sourcePlacement covering Aug 30 commits via real archive handler!
    const env = createControllableHospital();
    const ep = 'ep-r405-cma';
    const policy = {
      schemaVersion: 2,
      mode: 'preview',
      clinicalBatchMode: 'enforced',
      revision: 1,
    };
    env.put('hospitals/hanga_roa/settings/rayenImportPolicy', policy);
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente CMA Retro',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-08-29',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
      date: '2026-09-02',
      lastUpdated: '2026-09-02T19:00:00.000Z',
      rayenSync: { runId: 'run-r405', at: '2026-09-02T19:00:00.000Z', status: 'applied' },
      rayenSyncHistory: [{ id: 'run-r405', sourceDate: '2026-09-02', status: 'applied', policy }],
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente CMA Retro',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-08-29',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const fns = createCudyrHistoryFunctions({
      firestore: env.hospital.firestore,
      resolveRoleForEmail: async () => 'nurse_hospital',
      hasCallableClinicalAccess: async () => true,
    });
    env.setBeforeNextTx(async () => {
      await fns.archiveCudyrHistorySantiago.run({
        data: {
          schemaVersion: 1,
          authorityDate: '2026-09-02',
          runId: 'run-r405',
          evaluations: [],
          capture: {
            id: 'cap-r405-group-0001',
            clinicalEpisodeId: ep,
            sourceRunId: 'run-r405',
            observedAt: '2026-09-02T19:00:00.000Z',
            status: 'not_observed',
            metadataStatus: 'complete',
            part: 0,
            totalParts: 1,
            totalEvaluations: 0,
            sourcePlacements: [
              {
                clinicalEpisodeId: ep,
                sourceMappingId: 'map-cma-1',
                sourceBedId: 'CMA1',
                sourceBedLabel: 'CMA 1',
                sourceDepartmentId: 'dep-cma',
                sourceDepartmentLabel: 'CMA',
                sourceVersion: 'v1',
                sourceStartAt: '2026-08-30T15:00:00-06:00',
                sourceEndAt: '2026-08-31T08:00:00-06:00',
                currentAssignment: false,
                isDeleted: false,
                bedId: 'CMA1',
                modality: 'cma',
              },
            ],
          },
        },
        auth: { uid: 'u1', token: { email: 'n@example.com', name: 'Nurse' } },
      });
    });
    const augResult = await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-09-03T19:00:00.000Z')
    );
    const augClean = await readMonthProjection(
      env.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-09-03T19:00:00.000Z')
    );
    expect(augResult.days['2026-08-30'].eligible).toBe(0);
    expect(augClean.days['2026-08-30'].eligible).toBe(0);

    // R4-06: Two pending days share an episode; adding a 17:15 discharge on D01 MUST invalidate D02!
    const envDis = createControllableHospital();
    const epDis = 'ep-r406-dis';
    const mkPendingRec = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Alta D1',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: epDis,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envDis.put('hospitals/hanga_roa/dailyRecords/2026-08-01', mkPendingRec('2026-08-01'));
    envDis.put('hospitals/hanga_roa/dailyRecords/2026-08-02', mkPendingRec('2026-08-02'));
    const nowDis = new Date('2026-08-04T19:00:00.000Z');
    const initDis = await readMonthProjection(
      envDis.hospital,
      { month: '2026-08', detail: 'control' },
      nowDis
    );
    expect(initDis.days['2026-08-01'].eligible).toBe(1);
    expect(initDis.days['2026-08-02'].eligible).toBe(1);

    // Add 17:15 discharge to D01 ONLY (D02 dailyRecord untouched!)
    envDis.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      ...mkPendingRec('2026-08-01'),
      lastUpdated: '2026-08-04T20:00:00.000Z',
      discharges: [
        {
          id: 'dis-d1-1715',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente Alta D1',
          rut: '22.222.222-2',
          time: '17:15',
          movementDate: '2026-08-01',
          clinicalEpisodeId: epDis,
        },
      ],
    });
    const afterDis = await readMonthProjection(
      envDis.hospital,
      { month: '2026-08', detail: 'control' },
      nowDis
    );
    const cleanDis = await readMonthProjection(
      envDis.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowDis
    );
    expect(afterDis.days['2026-08-02'].eligible).toBe(0);
    expect(cleanDis.days['2026-08-02'].eligible).toBe(0);
    expect(afterDis.days['2026-08-02'].state).toBe('conforme');
  });

  it('clears per-day v3 approvals on subsequent v2 approval (R4-10), checks mutable continuity anchors in indicator (R4-11), and guards frozen anchor TOCTOU (R4-12)', async () => {
    // R4-10: Approve September under v3, then commit a valid v2 approval -> 0 days retain v3 `approved`!
    const envV2 = createControllableHospital();
    for (let d = 1; d <= 30; d += 1) {
      seedDay(
        envV2,
        `2026-09-${String(d).padStart(2, '0')}`,
        'ep-r410',
        'C2',
        '2026-10-05T18:00:00.000Z'
      );
    }
    const baseV3 = await readMonthProjection(
      envV2.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    const v3Days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: baseV3.days[date].revision,
        fingerprint: baseV3.days[date].fingerprint,
      };
    });
    await envV2.hospital.firestore.runTransaction((tx: unknown) =>
      approveCudyrMonthV3InTx({
        tx,
        hospital: envV2.hospital,
        input: {
          month: '2026-09',
          days: v3Days,
          policyVersion: 3,
          expectedRevision: 0,
          expectedMonthRevision: baseV3.revision,
          reason: 'Cierre v3 inicial para probar transición coherente.',
          operationId: 'op-r410-v3-initial-01',
        },
        reviewRef: envV2.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
        auditRef: envV2.hospital
          .collection('cudyrVerifiedContexts')
          .doc('2026-09')
          .collection('revisions')
          .doc('7'.repeat(64)),
        requestHash: '6'.repeat(64),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        now: '2026-10-05T20:00:00.000Z',
      })
    );
    await saveCudyrCensusApproval({
      hospital: envV2.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        envV2.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        schemaVersion: 1,
        action: 'approve_census',
        confirmed: true,
        policyVersion: 2,
        month: '2026-09',
        expectedRevision: 1,
        operationId: 'op-r410-v2-subsequent1',
        reason: 'Aprobación v2 posterior que debe limpiar marcas v3.',
        days: Array.from({ length: 30 }, (_, i) => ({
          date: `2026-09-${String(i + 1).padStart(2, '0')}`,
          fingerprint: 'f'.repeat(64),
        })),
      },
    });
    const afterV2 = await readMonthProjection(
      envV2.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T21:00:00.000Z')
    );
    expect(afterV2.official).toBeUndefined();
    expect(
      Object.values(afterV2.days as Record<string, { approved?: unknown }>).every(d => !d.approved)
    ).toBe(true);

    // R4-11: Continuity D01..D04 where D04 is today (open/mutable); mutating D04 invalidates indicator!
    const envInd = createControllableHospital();
    const epInd = 'ep-r411-cont';
    const mkAnchorRec = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        H1C1: {
          bedId: 'H1C1',
          patientName: 'Paciente Ancla D4',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epInd,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-01', mkAnchorRec('2026-08-01'));
    // D02 & D03 missing -> reconstructed by continuity between D01 & D04!
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-04', mkAnchorRec('2026-08-04'));
    const nowR411 = new Date('2026-08-04T19:00:00.000Z'); // today = 08-04, yesterday = 08-03
    const initR411 = await readMonthProjection(
      envInd.hospital,
      { month: '2026-08', detail: 'control' },
      nowR411
    );
    expect(initR411.days['2026-08-02'].eligible).toBe(1);
    expect(initR411.days['2026-08-03'].eligible).toBe(1);
    // Remove patient from D04 (today!) directly in Firestore -> indicator MUST refresh and return 1 eligible (D01 only)!
    envInd.put('hospitals/hanga_roa/dailyRecords/2026-08-04', {
      date: '2026-08-04',
      lastUpdated: '2026-08-04T19:30:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const indR411 = await readIndicatorSummary(
      envInd.hospital,
      { throughMonth: '2026-08' },
      nowR411
    );
    const cleanInd = await readIndicatorSummary(
      envInd.cloneCleanSources().hospital,
      { throughMonth: '2026-08' },
      nowR411
    );
    expect(indR411.months['2026-08'].eligible).toBe(cleanInd.months['2026-08'].eligible);
    expect(indR411.months['2026-08'].eligible).toBe(1);

    // R4-12: Mutating mutable anchor D01 between initial stamp check and publish tx of D02 aborts & retries!
    const envToctou = createControllableHospital();
    const epToctou = 'ep-r412-toctou';
    const mkT = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        H1C1: {
          bedId: 'H1C1',
          patientName: 'Paciente TOCTOU',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epToctou,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    envToctou.put('hospitals/hanga_roa/dailyRecords/2026-08-01', mkT('2026-08-01'));
    envToctou.put('hospitals/hanga_roa/dailyRecords/2026-08-03', mkT('2026-08-03'));
    const nowT = new Date('2026-08-05T19:00:00.000Z');
    await readMonthProjection(envToctou.hospital, { month: '2026-08', detail: 'control' }, nowT);
    // Mark ONLY D02 dirty so D01 stays frozen on initial check; then mutate D01 right before publish tx!
    const tIdx = envToctou.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    tIdx.days['2026-08-02'].dirty = { kind: 'manual', operationId: 'op-t', at: nowT.toISOString() };
    envToctou.setBeforeNextTx(async () => {
      envToctou.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
        date: '2026-08-01',
        lastUpdated: '2026-08-05T19:10:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    });
    const afterT = await readMonthProjection(
      envToctou.hospital,
      { month: '2026-08', detail: 'control' },
      nowT
    );
    const cleanT = await readMonthProjection(
      envToctou.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowT
    );
    expect(afterT.days['2026-08-02'].eligible).toBe(0);
    expect(cleanT.days['2026-08-02'].eligible).toBe(0);
  });

  it('catches discordant-category cross-month conflicts (R5-01), intra-month conflicts (R5-02), and clears conflict when predecessor is revised (R5-12)', async () => {
    // R5-01 & R5-12: Sep 30 conforme with Oct 01 XLS C2, then Oct 01 receives 20:15 observation B2!
    const env = createControllableHospital();
    const ep = 'ep-r501-discord';
    const mkRec = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Discordante',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep,
          bedMode: 'Cama',
          admissionDate: '2026-09-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env.put('hospitals/hanga_roa/dailyRecords/2026-09-30', mkRec('2026-09-30'));
    env.put('hospitals/hanga_roa/dailyRecords/2026-10-01', mkRec('2026-10-01'));
    const octSupBase = supplementRequest();
    const octSupReport = {
      ...octSupBase.report,
      patients: [
        {
          ...octSupBase.report.patients[0]!,
          patientName: 'Paciente Discordante',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 0 ? 'C2' : '',
            category: i === 0 ? 'C2' : null,
            state: i === 0 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedSup = await saveCudyrSupplement({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...octSupBase,
        operationId: '00000000-0000-4000-8000-000000050101',
        file: { name: 'r501-oct.xls', base64: supplementBytes(octSupReport) },
        report: octSupReport,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-05T18:00:00Z' },
      },
    });
    const supPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup.id}`;
    env.put(supPath, { ...env.docs.get(supPath)!.data, importedAt: '2026-10-05T18:00:00.000Z' });

    const sep = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(sep.days['2026-09-30'].state).toBe('conforme');
    expect(sep.days['2026-09-30'].categorized).toBe(1);

    // Oct 01 receives 20:15 evening observation with DISCORDANT category B2 (XLS has C2 -> monthly replacement clears recordedAt!)
    env.put('hospitals/hanga_roa/cudyrHistory/obs-oct01-b2', {
      schemaVersion: 1,
      id: 'obs-oct01-b2',
      eventKey: 'ev-oct01-b2',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-06T10:00:00.000Z',
      lastVerifiedAt: '2026-10-06T10:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-b2',
      lastVerifiedRunId: 'run-b2',
      captureCensusDate: '2026-10-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-oct01-b2',
        category: 'B2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf',
      },
    });
    const octConflict = await readMonthProjection(
      env.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-06T19:00:00.000Z')
    );
    expect(octConflict.days['2026-10-01'].categorized).toBe(0);
    expect(octConflict.days['2026-10-01'].state).toBe('pending');
    expect(octConflict.days['2026-10-01'].reason).toBe('identity_conflict');

    // R5-12: Resolve Sep 30 via exclusion -> re-reading Sep & Oct MUST automatically clear Oct 01 conflict!
    await saveCudyrExclusion({
      hospital: env.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-09-30',
        clinicalEpisodeId: ep,
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000051201',
        reason: 'not_hospitalized',
        note: 'Resolver atribución previa del 30-09',
      },
    });
    await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-06T19:00:00.000Z')
    );
    const octResolved = await readMonthProjection(
      env.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-06T19:00:00.000Z')
    );
    expect(octResolved.days['2026-10-01'].state).toBe('conforme');
    expect(octResolved.days['2026-10-01'].categorized).toBe(1);
    expect(octResolved.days['2026-10-01'].approvable).toBe(true);

    // R5-02: Intra-month consecutive nights (01/10 conforme via 02/10 XLS while 02/10 open -> 02/10 gets 20:15 obs!)
    const envIntra = createControllableHospital();
    const epIntra = 'ep-r502-intra';
    envIntra.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      ...mkRec('2026-10-01'),
      beds: { R1: { ...mkRec('2026-10-01').beds.R1, clinicalEpisodeId: epIntra } },
    });
    envIntra.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      ...mkRec('2026-10-02'),
      beds: { R1: { ...mkRec('2026-10-02').beds.R1, clinicalEpisodeId: epIntra } },
    });
    const intraSupReport = {
      ...octSupBase.report,
      patients: [
        {
          ...octSupBase.report.patients[0]!,
          patientName: 'Paciente Discordante',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 1 ? 'C2' : '',
            category: i === 1 ? 'C2' : null,
            state: i === 1 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedIntra = await saveCudyrSupplement({
      hospital: envIntra.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        envIntra.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...octSupBase,
        operationId: '00000000-0000-4000-8000-000000050201',
        file: { name: 'r502-oct.xls', base64: supplementBytes(intraSupReport) },
        report: intraSupReport,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-02T19:00:00Z' },
      },
    });
    const intraSupPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedIntra.id}`;
    envIntra.put(intraSupPath, {
      ...envIntra.docs.get(intraSupPath)!.data,
      importedAt: '2026-10-02T19:00:00.000Z',
    });
    // At 2026-10-02T19:30Z: 01/10 is closed (conforme with C2 from 02/10 XLS), 02/10 is still open!
    const day1Settled = await readMonthProjection(
      envIntra.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-02T19:30:00.000Z')
    );
    expect(day1Settled.days['2026-10-01'].state).toBe('conforme');
    expect(day1Settled.days['2026-10-01'].categorized).toBe(1);
    expect(day1Settled.days['2026-10-02'].state).toBe('open');

    // Now 02/10 receives a 20:15 evening observation and closes -> 01/10 stays frozen, 02/10 flags conflict (total 1, NOT 2)!
    envIntra.put('hospitals/hanga_roa/cudyrHistory/obs-oct02-eve', {
      schemaVersion: 1,
      id: 'obs-oct02-eve',
      eventKey: 'ev-oct02-eve',
      censusDate: '2026-10-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-03T18:00:00.000Z',
      lastVerifiedAt: '2026-10-03T18:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-oct02',
      lastVerifiedRunId: 'run-oct02',
      captureCensusDate: '2026-10-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: epIntra,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-oct02-eve',
        category: 'C2',
        recordedAt: '2026-10-02T20:15:00-05:00',
        author: 'Enf',
      },
    });
    const afterDay2 = await readMonthProjection(
      envIntra.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-04T19:00:00.000Z')
    );
    expect(afterDay2.days['2026-10-01'].categorized).toBe(1);
    expect(afterDay2.days['2026-10-02'].categorized).toBe(0);
    expect(afterDay2.days['2026-10-02'].state).toBe('pending');
    expect(afterDay2.days['2026-10-02'].reason).toBe('identity_conflict');
  });

  it('catches altered capture receivedAt (R5-03), cross-day digest override (R5-04), and deleted foreign-episode nextDayObservation matched by RUT (R5-05)', async () => {
    const env = createControllableHospital();
    for (let d = 1; d <= 29; d += 1) {
      seedDay(
        env,
        `2026-09-${String(d).padStart(2, '0')}`,
        'ep-r503',
        'C2',
        '2026-10-05T18:00:00.000Z'
      );
    }
    // Day 30 starts pending (no capture yet) so we can test R5-04 rematerialization!
    env.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r503',
          bedMode: 'Cama',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    // R5-05: Foreign episode on Oct 01 with SAME RUT in captureContexts!
    env.put('hospitals/hanga_roa/cudyrHistory/obs-oct01-foreign-ep', {
      schemaVersion: 1,
      id: 'obs-oct01-foreign-ep',
      eventKey: 'ev-oct01-foreign-ep',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-02T10:00:00.000Z',
      lastVerifiedAt: '2026-10-02T10:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-f',
      lastVerifiedRunId: 'run-f',
      captureCensusDate: '2026-10-01',
      captureContexts: [
        {
          clinicalEpisodeId: 'ep-different-stay',
          section: 'census',
          bedId: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
        },
      ],
      evaluation: {
        clinicalEpisodeId: 'ep-different-stay',
        source: 'gestion_camas',
        sourceEvaluationId: 'src-foreign-ep',
        category: 'C2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf',
      },
    });

    await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );

    // R5-04: Tamper day 1 capture `metadataStatus` BEFORE day 30 completes and rematerializes!
    const cap1Path = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-09-01';
    const origCap1 = env.docs.get(cap1Path)!.data;
    env.put(cap1Path, {
      ...origCap1,
      capture: { ...(origCap1.capture as Record<string, unknown>), metadataStatus: 'partial' },
    });
    // Now complete day 30 so day 30 rematerializes and hashes the ALREADY-tampered cap-2026-09-01!
    seedDay(env, '2026-09-30', 'ep-r503', 'C2', '2026-10-05T18:00:00.000Z');
    const afterDay30 = await readMonthProjection(
      env.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(afterDay30.readIncomplete).toBe(true);
    const days = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: afterDay30.days[date].revision,
        fingerprint: afterDay30.days[date].fingerprint,
      };
    });
    const tryApprove = (opId: string) =>
      env.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env.hospital,
          input: {
            month: '2026-09',
            days,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: afterDay30.revision,
            reason: 'Prueba de integridad R5-03, R5-04 y R5-05.',
            operationId: opId,
          },
          reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc(opId.padEnd(64, '0').slice(0, 64)),
          requestHash: '4'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:00:00.000Z',
        })
      );
    // R5-04: Approval MUST fail closed with `data-loss` because day 1 & day 30 disagree on cap1 digest!
    await expect(tryApprove('op-r504-disagree')).rejects.toMatchObject({ code: 'data-loss' });

    // Clean fresh month to test R5-03 (receivedAt) and R5-05 (foreign-episode nextDayObs deletion)!
    const envClean = env.cloneCleanSources();
    envClean.put(cap1Path, origCap1);
    const cleanFull = await readMonthProjection(
      envClean.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(cleanFull.readIncomplete).toBe(false);
    const cleanDays = Array.from({ length: 30 }, (_, i) => {
      const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
      return {
        date,
        revision: cleanFull.days[date].revision,
        fingerprint: cleanFull.days[date].fingerprint,
      };
    });
    const tryApproveClean = (opId: string) =>
      envClean.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: envClean.hospital,
          input: {
            month: '2026-09',
            days: cleanDays,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: cleanFull.revision,
            reason: 'Prueba de integridad R5-03 y R5-05.',
            operationId: opId,
          },
          reviewRef: envClean.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: envClean.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc(opId.padEnd(64, '0').slice(0, 64)),
          requestHash: '5'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T20:00:00.000Z',
        })
      );

    // R5-03: Alter ONLY `receivedAt` on cap-2026-09-01 to before cutoff!
    envClean.put(cap1Path, { ...origCap1, receivedAt: '2026-09-02T10:00:00.000Z' });
    const afterRecvMut = await readMonthProjection(
      envClean.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(afterRecvMut.readIncomplete).toBe(true);
    await expect(tryApproveClean('op-r503-recv')).rejects.toMatchObject({ code: 'data-loss' });
    envClean.put(cap1Path, origCap1);

    // R5-05: Delete foreign-episode nextDayObservation matched only by RUT!
    envClean.del('hospitals/hanga_roa/cudyrHistory/obs-oct01-foreign-ep');
    const afterForeignDel = await readMonthProjection(
      envClean.hospital,
      { month: '2026-09', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(afterForeignDel.readIncomplete).toBe(true);
    await expect(tryApproveClean('op-r505-foreign')).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('reconciles conforme first-night dependsOnRevisions on benign anchor closure (R5-06), loads D+1 for Pass B promoted days (R5-07), propagates conforme D01 discharge to mutable D02 (R5-08), and closes mutable-anchor/D+1 TOCTOU (R5-13)', async () => {
    // R5-06: First night 2026-10-01 recovered conforme while 2026-10-02 is open -> then 02..31 close cleanly!
    const env06 = createControllableHospital();
    const ep06 = 'ep-r506-fn';
    env06.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env06.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R506',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep06,
          bedMode: 'Cama',
          admissionDate: '2026-10-01',
          admissionTime: '10:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const sup06Base = supplementRequest();
    const sup06Report = {
      ...sup06Base.report,
      patients: [
        {
          ...sup06Base.report.patients[0]!,
          patientName: 'Paciente R506',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 1 ? 'C2' : '',
            category: i === 1 ? 'C2' : null,
            state: i === 1 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedSup06 = await saveCudyrSupplement({
      hospital: env06.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...sup06Base,
        operationId: '00000000-0000-4000-8000-000000050601',
        file: { name: 'r506.xls', base64: supplementBytes(sup06Report) },
        report: sup06Report,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-02T19:00:00Z' },
      },
    });
    const sup06Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup06.id}`;
    env06.put(sup06Path, {
      ...env06.docs.get(sup06Path)!.data,
      importedAt: '2026-10-02T19:00:00.000Z',
    });
    // At 2026-10-02T19:30Z: 01/10 is conforme (rev 1), 02/10 is open (rev 1)!
    const step1 = await readMonthProjection(
      env06.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-02T19:30:00.000Z')
    );
    expect(step1.days['2026-10-01'].state).toBe('conforme');
    expect(step1.days['2026-10-01'].revision).toBe(1);
    expect(step1.days['2026-10-02'].state).toBe('open');

    // Now close 02/10 cleanly (complete capture/obs) and fill days 03..31 as empty conforme!
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-2026-10-02', {
      schemaVersion: 1,
      id: 'obs-2026-10-02',
      eventKey: 'ev-2026-10-02',
      censusDate: '2026-10-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-03T18:00:00.000Z',
      lastVerifiedAt: '2026-10-03T18:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-02',
      lastVerifiedRunId: 'run-02',
      captureCensusDate: '2026-10-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-02',
        category: 'C2',
        recordedAt: '2026-10-03T01:00:00-05:00',
        author: 'Enf',
      },
    });
    env06.put('hospitals/hanga_roa/cudyrCaptures/cap-2026-10-02', {
      schemaVersion: 1,
      id: 'cap-2026-10-02',
      censusDate: '2026-10-02',
      observationIds: ['obs-2026-10-02'],
      receivedAt: '2026-10-04T18:00:00.000Z',
      receivedBy: 'nurse@example.com',
      verifiedRunId: 'run-02',
      captureContexts: [],
      capture: {
        id: 'cap-2026-10-02-grp',
        clinicalEpisodeId: ep06,
        sourceRunId: 'run-02',
        observedAt: '2026-10-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    for (let d = 3; d <= 31; d += 1) {
      const date = `2026-10-${String(d).padStart(2, '0')}`;
      env06.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
        date,
        lastUpdated: `${date}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const fullOct = await readMonthProjection(
      env06.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-11-05T19:00:00.000Z')
    );
    // Day 1 stays clinically immutable at revision 1 while reconciling dependsOnRevisions!
    expect(fullOct.days['2026-10-01'].revision).toBe(1);
    expect(fullOct.days['2026-10-02'].state).toBe('conforme');
    const indNov = await readIndicatorSummary(
      env06.hospital,
      { throughMonth: '2026-11' },
      new Date('2026-11-05T19:00:00.000Z')
    );
    expect(indNov.months['2026-10'].state).toBe('ready');
    const octApproval = (await env06.hospital.firestore.runTransaction((tx: unknown) =>
      approveCudyrMonthV3InTx({
        tx,
        hospital: env06.hospital,
        input: {
          month: '2026-10',
          days: Array.from({ length: 31 }, (_, i) => {
            const date = `2026-10-${String(i + 1).padStart(2, '0')}`;
            return {
              date,
              revision: fullOct.days[date].revision,
              fingerprint: fullOct.days[date].fingerprint,
            };
          }),
          policyVersion: 3,
          expectedRevision: 0,
          expectedMonthRevision: fullOct.revision,
          reason: 'Cierre oficial octubre tras cierre benigno de ancla 02/10.',
          operationId: 'op-r506-approve-oct',
        },
        reviewRef: env06.hospital.collection('cudyrVerifiedContexts').doc('2026-10'),
        auditRef: env06.hospital
          .collection('cudyrVerifiedContexts')
          .doc('2026-10')
          .collection('revisions')
          .doc('1'.repeat(64)),
        requestHash: '2'.repeat(64),
        actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
        now: '2026-11-05T20:00:00.000Z',
      })
    )) as { persisted: boolean };
    expect(octApproval.persisted).toBe(true);

    // R5-07: Pass B promotes 2026-08-31 when mutable 2026-08-29 gains a discharge for ep; MUST still load 2026-09-01 neighbor!
    const env07 = createControllableHospital();
    const ep07 = 'ep-r507-prom';
    const otherBed29 = {
      R2: {
        bedId: 'R2',
        patientName: 'Paciente Otro 29',
        rut: '44.444.444-4',
        documentType: 'RUT',
        clinicalEpisodeId: 'ep-r507-other',
        bedMode: 'Cama',
        admissionDate: '2026-08-28',
        admissionTime: '08:00',
      },
    };
    env07.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-08-29T23:00:00.000Z',
      beds: otherBed29,
      discharges: [],
      transfers: [],
      cma: [],
    });
    env07.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-08-31T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R507',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: ep07,
          bedMode: 'Cama',
          admissionDate: '2026-08-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env07.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-01T19:00:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-sep1-1100',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R507',
          rut: '33.333.333-3',
          time: '11:00',
          movementDate: '2026-09-01',
          clinicalEpisodeId: ep07,
        },
      ],
      transfers: [],
      cma: [],
    });
    const now07 = new Date('2026-09-03T19:00:00.000Z');
    await readMonthProjection(env07.hospital, { month: '2026-08', detail: 'control' }, now07);
    // Now add a contradictory earlier discharge on 2026-08-29 (where ep07 wasn't previously in episodeKeys)!
    env07.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-09-03T20:00:00.000Z',
      beds: otherBed29,
      discharges: [
        {
          id: 'dis-aug29-1400',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R507',
          rut: '33.333.333-3',
          time: '14:00',
          movementDate: '2026-08-29',
          clinicalEpisodeId: ep07,
        },
      ],
      transfers: [],
      cma: [],
    });
    const inc07 = await readMonthProjection(
      env07.hospital,
      { month: '2026-08', detail: 'control' },
      now07
    );
    const clean07 = await readMonthProjection(
      env07.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now07
    );
    // Both discharges seen -> contradictory dates -> `review: 1`, `state: 'pending'` (exact parity with clean)!
    expect(inc07.days['2026-08-31'].review).toBe(1);
    expect(clean07.days['2026-08-31'].review).toBe(1);
    expect(inc07.days['2026-08-31'].state).toBe('pending');

    // R5-08: Conforme D01 edited to add 17:15 discharge reaches mutable D02 while D01 stays frozen!
    const env08 = createControllableHospital();
    seedDay(env08, '2026-08-01', 'ep-r508', 'C2', '2026-08-03T18:00:00.000Z');
    env08.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r508',
          bedMode: 'Cama',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const now08 = new Date('2026-08-04T19:00:00.000Z');
    const init08 = await readMonthProjection(
      env08.hospital,
      { month: '2026-08', detail: 'control' },
      now08
    );
    expect(init08.days['2026-08-01'].state).toBe('conforme');
    expect(init08.days['2026-08-02'].state).toBe('pending');
    expect(init08.days['2026-08-02'].eligible).toBe(1);
    const d1Rev08 = init08.days['2026-08-01'].revision;
    const d1Orig08 = env08.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data;
    env08.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      ...d1Orig08,
      lastUpdated: '2026-08-04T20:00:00.000Z',
      discharges: [
        {
          id: 'dis-r508-1715',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-08-01',
          clinicalEpisodeId: 'ep-r508',
        },
      ],
    });
    const inc08 = await readMonthProjection(
      env08.hospital,
      { month: '2026-08', detail: 'control' },
      now08
    );
    const clean08 = await readMonthProjection(
      env08.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now08
    );
    expect(inc08.days['2026-08-01'].revision).toBe(d1Rev08);
    expect(inc08.days['2026-08-02'].eligible).toBe(0);
    expect(clean08.days['2026-08-02'].eligible).toBe(0);
    expect(inc08.days['2026-08-02'].state).toBe('conforme');

    // R5-13: Mutable anchor D03 is ALSO D+1 of dirty continuity day D02 and changes mid-prepare!
    const env13 = createControllableHospital();
    const ep13 = 'ep-r513';
    const mkRec13 = (date: string) => ({
      date,
      lastUpdated: `${date}T23:00:00.000Z`,
      beds: {
        H1C1: {
          bedId: 'H1C1',
          patientName: 'Paciente R513',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep13,
          bedMode: 'Cama',
          admissionDate: '2026-07-28',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env13.put('hospitals/hanga_roa/dailyRecords/2026-08-01', mkRec13('2026-08-01'));
    env13.put('hospitals/hanga_roa/dailyRecords/2026-08-03', mkRec13('2026-08-03'));
    const now13 = new Date('2026-08-05T19:00:00.000Z');
    await readMonthProjection(env13.hospital, { month: '2026-08', detail: 'control' }, now13);
    const idx13 = env13.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx13.days['2026-08-02'].dirty = {
      kind: 'manual',
      operationId: 'op-13',
      at: now13.toISOString(),
    };
    // Intercept getAll on dailyRecords/2026-08-03 (after initial metadata read, before full read) to mutate D03!
    let mutated13 = false;
    const origGetAll = env13.hospital.firestore.getAll;
    env13.hospital.firestore.getAll = async (...args: unknown[]) => {
      const last = args[args.length - 1];
      const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
      if (
        !isFieldMask &&
        !mutated13 &&
        args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-08-03'))
      ) {
        mutated13 = true;
        env13.put('hospitals/hanga_roa/dailyRecords/2026-08-03', {
          date: '2026-08-03',
          lastUpdated: '2026-08-05T19:20:00.000Z',
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      return origGetAll(...args);
    };
    const inc13 = await readMonthProjection(
      env13.hospital,
      { month: '2026-08', detail: 'control' },
      now13
    );
    const clean13 = await readMonthProjection(
      env13.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now13
    );
    expect(inc13.days['2026-08-02'].eligible).toBe(0);
    expect(clean13.days['2026-08-02'].eligible).toBe(0);
  });

  it('prevents orphan tx.create on reconcile conflict (R6-01), purges stale Pass-A movements on Pass-B promotion (R6-02), loads newly discovered frozen siblings (R6-03), evaluates continuity anchors with live movements (R6-04), and validates episodeSourceStamps in approval tx (R6-05)', async () => {
    // R6-01: In R5-06 scenario, mutate D02 lastUpdated between metadata check and full read!
    const env01 = createControllableHospital();
    const ep01 = 'ep-r601-orphan';
    env01.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const d02Base = {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R601',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep01,
          bedMode: 'Cama',
          admissionDate: '2026-10-01',
          admissionTime: '10:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    };
    env01.put('hospitals/hanga_roa/dailyRecords/2026-10-02', d02Base);
    const sup01Base = supplementRequest();
    const sup01Report = {
      ...sup01Base.report,
      patients: [
        {
          ...sup01Base.report.patients[0]!,
          patientName: 'Paciente R601',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 1 ? 'C2' : '',
            category: i === 1 ? 'C2' : null,
            state: i === 1 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedSup01 = await saveCudyrSupplement({
      hospital: env01.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env01.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...sup01Base,
        operationId: '00000000-0000-4000-8000-000000060101',
        file: { name: 'r601.xls', base64: supplementBytes(sup01Report) },
        report: sup01Report,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-02T19:00:00Z' },
      },
    });
    const sup01Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup01.id}`;
    env01.put(sup01Path, {
      ...env01.docs.get(sup01Path)!.data,
      importedAt: '2026-10-02T19:00:00.000Z',
    });
    await readMonthProjection(
      env01.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-02T19:30:00.000Z')
    );
    // Close D02 cleanly and inject a mid-prepare lastUpdated bump on D02 right after metadata read!
    env01.put('hospitals/hanga_roa/cudyrHistory/obs-r601-02', {
      schemaVersion: 1,
      id: 'obs-r601-02',
      eventKey: 'ev-r601-02',
      censusDate: '2026-10-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-03T18:00:00.000Z',
      lastVerifiedAt: '2026-10-03T18:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-r601',
      lastVerifiedRunId: 'run-r601',
      captureCensusDate: '2026-10-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep01,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r601-02',
        category: 'C2',
        recordedAt: '2026-10-03T01:00:00-05:00',
        author: 'Enf',
      },
    });
    env01.put('hospitals/hanga_roa/cudyrCaptures/cap-r601-02', {
      schemaVersion: 1,
      id: 'cap-r601-02',
      censusDate: '2026-10-02',
      observationIds: ['obs-r601-02'],
      receivedAt: '2026-10-04T18:00:00.000Z',
      receivedBy: 'nurse@example.com',
      verifiedRunId: 'run-r601',
      captureContexts: [],
      capture: {
        id: 'cap-r601-02-grp1',
        clinicalEpisodeId: ep01,
        sourceRunId: 'run-r601',
        observedAt: '2026-10-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    let bumped01 = false;
    const origGetAll01 = env01.hospital.firestore.getAll;
    env01.hospital.firestore.getAll = async (...args: unknown[]) => {
      const last = args[args.length - 1];
      const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
      if (
        !isFieldMask &&
        !bumped01 &&
        args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-10-02'))
      ) {
        bumped01 = true;
        env01.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
          ...d02Base,
          lastUpdated: '2026-10-03T05:00:00.000Z',
        });
      }
      return origGetAll01(...args);
    };
    const res01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    // Retries cleanly with ZERO ALREADY_EXISTS orphan revision errors!
    expect(res01.days['2026-10-02'].state).toBe('conforme');
    expect(res01.days['2026-10-01'].state).toBe('conforme');

    // R6-02: Pass B TOCTOU — D30 loaded as D29 liveNeighbor then promoted; delete D30's discharge right before Pass B full read!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r602-passb';
    const otherBed02 = {
      R2: {
        bedId: 'R2',
        patientName: 'Otro R602',
        rut: '44.444.444-4',
        documentType: 'RUT',
        clinicalEpisodeId: 'ep-r602-other',
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    const d30Bed = {
      R1: {
        bedId: 'R1',
        patientName: 'Paciente R602',
        rut: '22.222.222-2',
        documentType: 'RUT',
        clinicalEpisodeId: ep02,
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    const otherBed30 = {
      R3: {
        bedId: 'R3',
        patientName: 'Otro R602 D30',
        rut: '55.555.555-5',
        documentType: 'RUT',
        clinicalEpisodeId: 'ep-r602-other-30',
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-08-29T23:00:00.000Z',
      beds: otherBed02,
      discharges: [],
      transfers: [],
      cma: [],
    });
    // D30 has its own independent pending bed (otherBed30) so D29 and D30 do NOT share episodes
    // initially — D30 loads as D29's liveNeighbor in Pass A, then gets promoted in Pass B!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: { ...d30Bed, ...otherBed30 },
      discharges: [
        {
          id: 'dis-r602-30',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R602',
          rut: '22.222.222-2',
          time: '15:00',
          movementDate: '2026-08-30',
          clinicalEpisodeId: ep02,
        },
      ],
      transfers: [],
      cma: [],
    });
    const now02 = new Date('2026-09-02T19:00:00.000Z');
    await readMonthProjection(env02.hospital, { month: '2026-08', detail: 'control' }, now02);
    // Add discharge on D29 for ep02 -> Pass A reads D29 + D30(liveNeighbor), then Pass B promotes D30!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-09-02T20:00:00.000Z',
      beds: otherBed02,
      discharges: [
        {
          id: 'dis-r602-29',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R602',
          rut: '22.222.222-2',
          time: '14:00',
          movementDate: '2026-08-29',
          clinicalEpisodeId: ep02,
        },
      ],
      transfers: [],
      cma: [],
    });
    let d30FullReads = 0;
    const origGetAll02 = env02.hospital.firestore.getAll;
    env02.hospital.firestore.getAll = async (...args: unknown[]) => {
      const last = args[args.length - 1];
      const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
      if (
        !isFieldMask &&
        args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-08-30'))
      ) {
        d30FullReads += 1;
        if (d30FullReads === 2) {
          // Delete D30's discharge right before Pass B reads D30 as promoted target!
          env02.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
            date: '2026-08-30',
            lastUpdated: '2026-09-02T20:05:00.000Z',
            beds: { ...d30Bed, ...otherBed30 },
            discharges: [],
            transfers: [],
            cma: [],
          });
        }
      }
      return origGetAll02(...args);
    };
    const inc02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-08', detail: 'control' },
      now02
    );
    const clean02 = await readMonthProjection(
      env02.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now02
    );
    // D30 MUST NOT retain the deleted Pass-A discharge -> 0 review (excluded by D29 discharge alone)!
    expect(inc02.days['2026-08-30'].review).toBe(0);
    expect(clean02.days['2026-08-30'].review).toBe(0);
    expect(inc02.days['2026-08-30'].excluded).toBe(clean02.days['2026-08-30'].excluded);

    // R6-03: D01 conforme + D02 sin_censo -> then D02 gets census with same ep + capture AND D01 gets 17:15 discharge!
    const env03 = createControllableHospital();
    const ep03 = 'ep-r603-newep';
    seedDay(env03, '2026-08-01', ep03, 'C2', '2026-08-04T18:00:00.000Z');
    const now03 = new Date('2026-08-05T19:00:00.000Z');
    await readMonthProjection(env03.hospital, { month: '2026-08', detail: 'control' }, now03);
    // Now add D02 with ep03 + complete capture/obs AND add 17:15 discharge on frozen conforme D01!
    seedDay(env03, '2026-08-02', ep03, 'C2', '2026-08-04T18:00:00.000Z');
    const d01Old03 = env03.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data;
    env03.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      ...d01Old03,
      lastUpdated: '2026-08-05T20:00:00.000Z',
      discharges: [
        {
          id: 'dis-r603-01',
          bedId: 'H1C1',
          bedName: 'H1C1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-08-01',
          clinicalEpisodeId: ep03,
        },
      ],
    });
    const inc03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      now03
    );
    const clean03 = await readMonthProjection(
      env03.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now03
    );
    expect(inc03.days['2026-08-01'].eligible).toBe(1); // frozen conforme D01 immutable
    expect(inc03.days['2026-08-02'].eligible).toBe(0); // D02 discovers D01 sibling & excludes!
    expect(inc03.days['2026-08-02'].excluded).toBe(1);
    expect(clean03.days['2026-08-02'].eligible).toBe(0);

    // R6-04 & R6-05: D01 & D03 conforme, D02 reconstructed via continuity -> add 17:15 discharge on D01!
    const env04 = createControllableHospital();
    const ep04 = 'ep-r604-cont';
    seedDay(env04, '2026-09-01', ep04, 'C2', '2026-09-05T18:00:00.000Z');
    seedDay(env04, '2026-09-03', ep04, 'C2', '2026-09-05T18:00:00.000Z');
    // Seed empty days 04..30 so the month is approvable once D02 is reconstructed!
    for (let d = 4; d <= 30; d += 1) {
      const date = `2026-09-${String(d).padStart(2, '0')}`;
      env04.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
        date,
        lastUpdated: `${date}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const ctxBytes04 = Buffer.from(JSON.stringify({ ok: true }));
    const ctxHash04 = createHash('sha256').update(ctxBytes04).digest('hex');
    env04.put(`hospitals/hanga_roa/cudyrContextEvidence/${ctxHash04}`, {
      name: 'ev.json',
      base64: ctxBytes04.toString('base64'),
      sha256: ctxHash04,
      byteLength: ctxBytes04.length,
    });
    env04.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-09', {
      schemaVersion: 1,
      month: '2026-09',
      revision: 1,
      verification: 'reviewed_documentary_context',
      updatedAt: '2026-10-05T10:00:00.000Z',
      reviewedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      files: [{ name: 'ev.json', sha256: ctxHash04, byteLength: ctxBytes04.length }],
      entries: [],
      reconstructedDays: [
        {
          date: '2026-09-02',
          reason: 'Reconstrucción documental de prueba entre D01 y D03.',
          evidenceHashes: [ctxHash04],
        },
      ],
    });
    // Also give D02 a valid observation & capture so D02 is approvable before D01 is mutated!
    env04.put('hospitals/hanga_roa/cudyrHistory/obs-r604-02', {
      schemaVersion: 1,
      id: 'obs-r604-02',
      eventKey: 'ev-r604-02',
      censusDate: '2026-09-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-09-04T18:00:00.000Z',
      lastVerifiedAt: '2026-09-04T18:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-r604',
      lastVerifiedRunId: 'run-r604',
      captureCensusDate: '2026-09-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep04,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r604-02',
        category: 'C2',
        recordedAt: '2026-09-03T01:00:00-05:00',
        author: 'Enf',
      },
    });
    env04.put('hospitals/hanga_roa/cudyrCaptures/cap-r604-02', {
      schemaVersion: 1,
      id: 'cap-r604-02',
      censusDate: '2026-09-02',
      observationIds: ['obs-r604-02'],
      receivedAt: '2026-09-04T18:00:00.000Z',
      receivedBy: 'nurse@example.com',
      verifiedRunId: 'run-r604',
      captureContexts: [],
      capture: {
        id: 'cap-r604-02-grp1',
        clinicalEpisodeId: ep04,
        sourceRunId: 'run-r604',
        observedAt: '2026-09-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const now04 = new Date('2026-10-05T19:00:00.000Z');
    const before04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-09', detail: 'control' },
      now04
    );
    expect(before04.days['2026-09-02'].eligible).toBe(1);
    expect(before04.days['2026-09-02'].approvable).toBe(true);

    // Mutate D01 to add a 17:15 discharge!
    const d01Old04 = env04.docs.get('hospitals/hanga_roa/dailyRecords/2026-09-01')!.data;
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      ...d01Old04,
      lastUpdated: '2026-10-05T19:10:00.000Z',
      discharges: [
        {
          id: 'dis-r604-01',
          bedId: 'H1C1',
          bedName: 'H1C1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-09-01',
          clinicalEpisodeId: ep04,
        },
      ],
    });
    // R6-05: Approving IMMEDIATELY without reloading MUST abort because D02's episodeSourceStamps[D01] drifted!
    await expect(
      env04.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env04.hospital,
          input: {
            month: '2026-09',
            days: Array.from({ length: 30 }, (_, i) => {
              const date = `2026-09-${String(i + 1).padStart(2, '0')}`;
              return {
                date,
                revision: before04.days[date].revision,
                fingerprint: before04.days[date].fingerprint,
              };
            }),
            policyVersion: 3,
            expectedRevision: 1,
            expectedMonthRevision: before04.revision,
            reason: 'Intento de cierre tras alta en D01 sin recargar.',
            operationId: 'op-r605-stale-approve',
          },
          reviewRef: env04.hospital.collection('cudyrVerifiedContexts').doc('2026-09'),
          auditRef: env04.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-09')
            .collection('revisions')
            .doc('3'.repeat(64)),
          requestHash: '4'.repeat(64),
          actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-10-05T19:15:00.000Z',
        })
      )
    ).rejects.toMatchObject({ code: 'aborted' });

    // R6-04: Reloading now evaluates continuity anchor D01 with live movements -> D02 drops to 0 eligible (exact match with clean)!
    const after04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-09', detail: 'control' },
      now04
    );
    const clean04 = await readMonthProjection(
      env04.cloneCleanSources().hospital,
      { month: '2026-09', detail: 'control' },
      now04
    );
    expect(after04.days['2026-09-02'].eligible).toBe(0);
    expect(clean04.days['2026-09-02'].eligible).toBe(0);
  });

  it('detects cross-month conflict against Policy v2 official & missing v3 rev (R6-06), verifies backing binary files (R6-07) and all exported audit fields (R6-08), checks cross-month conflict in indicator (R6-14), and aligns archiveState on conflict (R6-15)', async () => {
    // R6-06 (Policy v2 predecessor) + R6-15 (archiveState must be pending on identity_conflict)!
    const env06 = createControllableHospital();
    const ep06 = 'ep-r606-v2';
    const dOct01Rec = {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R606',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep06,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    };
    env06.put('hospitals/hanga_roa/dailyRecords/2026-10-01', dOct01Rec);
    // Seed a valid Policy v2 official report for 2026-09 claiming XLS col 2026-10-01 C2 on 2026-09-30!
    const v2PayloadObj = {
      schemaVersion: 1,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-02T18:00:00.000Z',
      rows: [
        {
          date: '2026-09-30',
          clinicalEpisodeId: ep06,
          rut: '11.111.111-1',
          monthlyEvidence: { sourceDate: '2026-10-01', state: 'found', category: 'C2' },
          evaluation: { category: 'C2', source: 'Eloísa · informe mensual' },
        },
      ],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    };
    const v2Packed = gzipSync(Buffer.from(JSON.stringify(v2PayloadObj), 'utf8')).toString('base64');
    const v2SrcVer = await sourceVersion(env06.hospital, '2026-09');
    const v2RealVer = createHash('sha256')
      .update(JSON.stringify([v2SrcVer, v2PayloadObj]))
      .digest('hex');
    env06.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-09',
      version: v2RealVer,
      sourceVersion: v2SrcVer,
      savedAt: '2026-10-02T18:00:00.000Z',
      encoding: 'gzip-json',
      report: v2Packed,
    });
    // Add discordant evening B2 observation at 20:15 on 2026-10-01 + XLS C2 on col 2026-10-01!
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r606-b2', {
      schemaVersion: 1,
      id: 'obs-r606-b2',
      eventKey: 'ev-r606-b2',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-03T18:00:00.000Z',
      lastVerifiedAt: '2026-10-03T18:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-r606',
      lastVerifiedRunId: 'run-r606',
      captureCensusDate: '2026-10-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r606-b2',
        category: 'B2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf',
      },
    });
    env06.put('hospitals/hanga_roa/cudyrCaptures/cap-r606', {
      schemaVersion: 1,
      id: 'cap-r606',
      censusDate: '2026-10-01',
      observationIds: ['obs-r606-b2'],
      receivedAt: '2026-10-03T18:00:00.000Z',
      receivedBy: 'nurse@example.com',
      verifiedRunId: 'run-r606',
      captureContexts: [],
      capture: {
        id: 'cap-r606-grp00001',
        clinicalEpisodeId: ep06,
        sourceRunId: 'run-r606',
        observedAt: '2026-10-03T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const octFromV2 = await readMonthProjection(
      env06.hospital,
      { month: '2026-10', detail: 'control' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    // R6-06 + R6-15: 2026-10-01 MUST be flagged identity_conflict AND archiveState='pending' (never 'complete')!
    expect(octFromV2.days['2026-10-01'].state).toBe('pending');
    expect(octFromV2.days['2026-10-01'].reason).toBe('identity_conflict');
    expect(octFromV2.days['2026-10-01'].archiveState).toBe('pending');

    // R6-06 (missing v3 predecessor rev) + R6-14 (cross-month indicator summary refresh)!
    const env06v3 = createControllableHospital();
    const ep06v3 = 'ep-r606-v3';
    env06v3.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R606V3',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep06v3,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env06v3.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R606V3',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep06v3,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const sup06Base = supplementRequest();
    const sup06Report = {
      ...sup06Base.report,
      patients: [
        {
          ...sup06Base.report.patients[0]!,
          patientName: 'Paciente R606V3',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 0 ? 'C2' : '',
            category: i === 0 ? 'C2' : null,
            state: i === 0 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedSup06v3 = await saveCudyrSupplement({
      hospital: env06v3.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06v3.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...sup06Base,
        operationId: '00000000-0000-4000-8000-000000060601',
        file: { name: 'r606.xls', base64: supplementBytes(sup06Report) },
        report: sup06Report,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-03T18:00:00Z' },
      },
    });
    const sup06v3Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup06v3.id}`;
    env06v3.put(sup06v3Path, {
      ...env06v3.docs.get(sup06v3Path)!.data,
      importedAt: '2026-10-03T18:00:00.000Z',
    });
    const now06v3 = new Date('2026-10-05T19:00:00.000Z');
    await readMonthProjection(env06v3.hospital, { month: '2026-09', detail: 'control' }, now06v3);
    // Add evening obs on 2026-10-01
    env06v3.put('hospitals/hanga_roa/cudyrHistory/obs-r606v3', {
      schemaVersion: 1,
      id: 'obs-r606v3',
      eventKey: 'ev-r606v3',
      censusDate: '2026-10-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-03T18:00:00.000Z',
      lastVerifiedAt: '2026-10-03T18:00:00.000Z',
      firstCapturedBy: 'nurse@example.com',
      firstCaptureRunId: 'run-r606v3',
      lastVerifiedRunId: 'run-r606v3',
      captureCensusDate: '2026-10-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06v3,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r606v3',
        category: 'C2',
        recordedAt: '2026-10-01T20:15:00-05:00',
        author: 'Enf',
      },
    });
    env06v3.put('hospitals/hanga_roa/cudyrCaptures/cap-r606v3', {
      schemaVersion: 1,
      id: 'cap-r606v3',
      censusDate: '2026-10-01',
      observationIds: ['obs-r606v3'],
      receivedAt: '2026-10-03T18:00:00.000Z',
      receivedBy: 'nurse@example.com',
      verifiedRunId: 'run-r606v3',
      captureContexts: [],
      capture: {
        id: 'cap-r606v3-grp0001',
        clinicalEpisodeId: ep06v3,
        sourceRunId: 'run-r606v3',
        observedAt: '2026-10-03T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    // First test deleting ONLY 2026-09-30_r1 while keeping 2026-09 index -> MUST fail closed with `data-loss`!
    const savedRevSep30 = env06v3.docs.get(
      'hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-30_r1'
    )!.data;
    env06v3.del('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-30_r1');
    await expect(
      readMonthProjection(env06v3.hospital, { month: '2026-10', detail: 'control' }, now06v3)
    ).rejects.toMatchObject({ code: 'data-loss' });
    // Restore 2026-09-30_r1 -> October detects conflict, then exclude 2026-09-30 & reload September -> indicator for October MUST immediately see 1/1 (R6-14)!
    env06v3.put('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-30_r1', savedRevSep30);
    const octConflicted = await readMonthProjection(
      env06v3.hospital,
      { month: '2026-10', detail: 'control' },
      now06v3
    );
    expect(octConflicted.days['2026-10-01'].reason).toBe('identity_conflict');
    expect(octConflicted.days['2026-10-01'].archiveState).toBe('pending');
    await saveCudyrExclusion({
      hospital: env06v3.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06v3.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'save-daily-exclusion',
        schemaVersion: 1,
        confirmed: true,
        date: '2026-09-30',
        clinicalEpisodeId: ep06v3,
        expectedRevision: 0,
        reason: 'not_hospitalized',
        note: 'Exclusión de prueba para resolver R6-14 en octubre.',
        operationId: '00000000-0000-4000-8000-000000061401',
      },
    });
    await readMonthProjection(env06v3.hospital, { month: '2026-09', detail: 'control' }, now06v3);
    const indOct14 = await readIndicatorSummary(
      env06v3.hospital,
      { throughMonth: '2026-10' },
      now06v3
    );
    expect(indOct14.months['2026-10'].state).toBe('ready');
    expect(indOct14.months['2026-10'].categorized).toBe(1);

    // R6-07 (missing cudyrSupplementFiles & cudyrContextEvidence) + R6-08 (tampered exported audit fields)!
    const env07 = createControllableHospital();
    const ep07 = 'ep-r607-aud';
    seedDay(env07, '2026-10-01', ep07, 'C2', '2026-10-04T18:00:00.000Z');
    const savedSup07 = await saveCudyrSupplement({
      hospital: env07.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env07.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...sup06Base,
        operationId: '00000000-0000-4000-8000-000000060701',
        file: { name: 'r607.xls', base64: supplementBytes(sup06Report) },
        report: sup06Report,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-03T18:00:00Z' },
      },
    });
    const sup07Doc = env07.docs.get(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup07.id}`)!
      .data as { file: { sha256: string } };
    env07.put(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup07.id}`, {
      ...sup07Doc,
      importedAt: '2026-10-03T18:00:00.000Z',
    });
    const ctxBytes07 = Buffer.from(JSON.stringify({ ctx: 'r607' }));
    const ctxHash07 = createHash('sha256').update(ctxBytes07).digest('hex');
    env07.put(`hospitals/hanga_roa/cudyrContextEvidence/${ctxHash07}`, {
      name: 'ev07.json',
      base64: ctxBytes07.toString('base64'),
      sha256: ctxHash07,
      byteLength: ctxBytes07.length,
    });
    env07.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-10', {
      schemaVersion: 1,
      month: '2026-10',
      revision: 1,
      verification: 'reviewed_documentary_context',
      updatedAt: '2026-10-04T10:00:00.000Z',
      reviewedBy: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      files: [{ name: 'ev07.json', sha256: ctxHash07, byteLength: ctxBytes07.length }],
      entries: [],
      reconstructedDays: [
        {
          date: '2026-10-02',
          reason: 'Reconstrucción documental de prueba para verificar cudyrContextEvidence.',
          evidenceHashes: [ctxHash07],
        },
      ],
    });
    // Also add a real discharge correction with previousDischarge so R6-08 covers it!
    await saveDischargeCorrection({
      hospital: env07.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env07.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep07,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Corrección de alta real para verificar digest de auditoría R6-08.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000060801',
      },
    });
    const now07 = new Date('2026-10-05T19:00:00.000Z');
    const cleanFull07 = await readMonthProjection(
      env07.hospital,
      { month: '2026-10', detail: 'full' },
      now07
    );
    expect(cleanFull07.readIncomplete).toBe(false);

    // R6-07a: Remove ONLY `cudyrSupplementFiles/{sha256}` -> `full` MUST report readIncomplete=true!
    const suppFilePath = `hospitals/hanga_roa/cudyrSupplementFiles/${sup07Doc.file.sha256}`;
    const savedSuppFile = env07.docs.get(suppFilePath)!.data;
    env07.del(suppFilePath);
    const missingSuppFile = await readMonthProjection(
      env07.hospital,
      { month: '2026-10', detail: 'full' },
      now07
    );
    expect(missingSuppFile.readIncomplete).toBe(true);
    env07.put(suppFilePath, savedSuppFile);

    // R6-07b: Remove ONLY `cudyrContextEvidence/{hash}` -> `full` MUST report readIncomplete=true!
    const ctxFilePath = `hospitals/hanga_roa/cudyrContextEvidence/${ctxHash07}`;
    const savedCtxFile = env07.docs.get(ctxFilePath)!.data;
    env07.del(ctxFilePath);
    const missingCtxFile = await readMonthProjection(
      env07.hospital,
      { month: '2026-10', detail: 'full' },
      now07
    );
    expect(missingCtxFile.readIncomplete).toBe(true);
    env07.put(ctxFilePath, savedCtxFile);

    // R6-08a: Mutate `firstCapturedBy` on observation -> `full` MUST report readIncomplete=true!
    const obsPath07 = 'hospitals/hanga_roa/cudyrHistory/obs-2026-10-01';
    const savedObs07 = env07.docs.get(obsPath07)!.data;
    env07.put(obsPath07, { ...savedObs07, firstCapturedBy: 'tampered@example.com' });
    expect(
      (await readMonthProjection(env07.hospital, { month: '2026-10', detail: 'full' }, now07))
        .readIncomplete
    ).toBe(true);
    env07.put(obsPath07, savedObs07);

    // R6-08b: Mutate `receivedBy` on capture -> `full` MUST report readIncomplete=true!
    const capPath07 = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-10-01';
    const savedCap07 = env07.docs.get(capPath07)!.data;
    env07.put(capPath07, { ...savedCap07, receivedBy: 'tampered@example.com' });
    expect(
      (await readMonthProjection(env07.hospital, { month: '2026-10', detail: 'full' }, now07))
        .readIncomplete
    ).toBe(true);
    env07.put(capPath07, savedCap07);

    // R6-08c: Mutate `previousDischarge` on discharge correction -> `full` MUST report readIncomplete=true!
    const corrKey07 = [...env07.docs.keys()].find(k => k.includes('/cudyrDischargeCorrections/'))!;
    const savedCorr07 = env07.docs.get(corrKey07)!.data;
    env07.put(corrKey07, {
      ...savedCorr07,
      previousDischarge: { date: '2026-10-01', time: '09:00' },
    });
    expect(
      (await readMonthProjection(env07.hospital, { month: '2026-10', detail: 'full' }, now07))
        .readIncomplete
    ).toBe(true);
  });

  it('restores continuity after removing anchor discharge (R7-01), reconciles first-night recovery with live D02 discharge (R7-02), discovers frozen siblings for captureContexts on empty census (R7-03), loads corrections for Pass-B episodes (R7-04), and handles corrupt gzip payloads cleanly (R7-15)', async () => {
    // R7-01: Extend R6-04 — exclude D02 via 17:15 discharge on D01, then REMOVE discharge on D01 -> D02 MUST recover 1 eligible!
    const env01 = createControllableHospital();
    const ep01 = 'ep-r701-cont';
    seedDay(env01, '2026-09-01', ep01, 'C2', '2026-09-05T18:00:00.000Z');
    seedDay(env01, '2026-09-03', ep01, 'C2', '2026-09-05T18:00:00.000Z');
    const now01 = new Date('2026-09-06T19:00:00.000Z');
    const r01Init = await readMonthProjection(
      env01.hospital,
      { month: '2026-09', detail: 'control' },
      now01
    );
    expect(r01Init.days['2026-09-02'].eligible).toBe(1);
    const d01Orig = env01.docs.get('hospitals/hanga_roa/dailyRecords/2026-09-01')!.data;
    env01.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      ...d01Orig,
      lastUpdated: '2026-09-06T19:10:00.000Z',
      discharges: [
        {
          id: 'dis-r701-01',
          bedId: 'H1C1',
          bedName: 'H1C1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-09-01',
          clinicalEpisodeId: ep01,
        },
      ],
    });
    const r01Excl = await readMonthProjection(
      env01.hospital,
      { month: '2026-09', detail: 'control' },
      now01
    );
    expect(r01Excl.days['2026-09-02'].eligible).toBe(0);
    // Now REMOVE the discharge from D01 -> D02 retained flanking episodeSourceStamps and MUST restore 1 eligible!
    env01.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      ...d01Orig,
      lastUpdated: '2026-09-06T19:20:00.000Z',
      discharges: [],
    });
    const r01Restored = await readMonthProjection(
      env01.hospital,
      { month: '2026-09', detail: 'control' },
      now01
    );
    const r01Clean = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-09', detail: 'control' },
      now01
    );
    expect(r01Restored.days['2026-09-02'].eligible).toBe(1);
    expect(r01Clean.days['2026-09-02'].eligible).toBe(1);

    // R7-02: First-night recovered D01 (mutable) + conforme D02 -> add 00:30 discharge on D02 -> D01 MUST drop to 0 eligible!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r702-fn';
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R702',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-10-01',
          admissionTime: '10:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/cudyrHistory/obs-r702-02', {
      schemaVersion: 1,
      id: 'obs-r702-02',
      eventKey: 'ev-r702-02',
      censusDate: '2026-10-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-03T18:00:00.000Z',
      lastVerifiedAt: '2026-10-03T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r702',
      lastVerifiedRunId: 'run-r702',
      captureCensusDate: '2026-10-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep02,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r702-02',
        category: 'C2',
        recordedAt: '2026-10-03T01:00:00-05:00',
        author: 'Enf',
      },
    });
    env02.put('hospitals/hanga_roa/cudyrCaptures/cap-r702-02', {
      schemaVersion: 1,
      id: 'cap-r702-02',
      censusDate: '2026-10-02',
      observationIds: ['obs-r702-02'],
      receivedAt: '2026-10-03T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r702',
      captureContexts: [],
      capture: {
        id: 'cap-r702-02-grp1',
        clinicalEpisodeId: ep02,
        sourceRunId: 'run-r702',
        observedAt: '2026-10-03T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const sup02Base = supplementRequest();
    const sup02Report = {
      ...sup02Base.report,
      patients: [
        {
          ...sup02Base.report.patients[0]!,
          patientName: 'Paciente R702',
          document: '11111111-1',
          days: Array.from({ length: 31 }, (_, i) => ({
            sourceDay: i + 1,
            sourceColumn: i + 12,
            sourceDate: `2026-10-${String(i + 1).padStart(2, '0')}`,
            originalValue: i === 1 ? 'C2' : '',
            category: i === 1 ? 'C2' : null,
            state: i === 1 ? ('category' as const) : ('blank' as const),
          })),
        },
      ],
    };
    const savedSup02 = await saveCudyrSupplement({
      hospital: env02.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env02.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...sup02Base,
        operationId: '00000000-0000-4000-8000-000000070201',
        file: { name: 'r702.xls', base64: supplementBytes(sup02Report) },
        report: sup02Report,
        capture: { source: 'extension_monthly_report', observedAt: '2026-10-03T18:00:00Z' },
      },
    });
    const sup02Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`;
    env02.put(sup02Path, {
      ...env02.docs.get(sup02Path)!.data,
      importedAt: '2026-10-03T18:00:00.000Z',
    });
    const now02 = new Date('2026-10-05T19:00:00.000Z');
    const r02Before = await readMonthProjection(
      env02.hospital,
      { month: '2026-10', detail: 'control' },
      now02
    );
    expect(r02Before.days['2026-10-01'].eligible).toBe(1);
    expect(r02Before.days['2026-10-02'].state).toBe('conforme');
    // Now add a 00:30 discharge on 2026-10-02 (before the 01:00 cutoff for 2026-10-01!)
    const d02Orig = env02.docs.get('hospitals/hanga_roa/dailyRecords/2026-10-02')!.data;
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      ...d02Orig,
      lastUpdated: '2026-10-05T19:10:00.000Z',
      discharges: [
        {
          id: 'dis-r702-02',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R702',
          rut: '11.111.111-1',
          time: '00:30',
          movementDate: '2026-10-02',
          clinicalEpisodeId: ep02,
        },
      ],
    });
    const r02After = await readMonthProjection(
      env02.hospital,
      { month: '2026-10', detail: 'control' },
      now02
    );
    const r02Clean = await readMonthProjection(
      env02.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      now02
    );
    expect(r02After.days['2026-10-01'].eligible).toBe(0);
    expect(r02Clean.days['2026-10-01'].eligible).toBe(0);

    // R7-03: Empty-census D02 gains episode ONLY via captureContexts while frozen conforme D01 has 17:15 discharge!
    const env03 = createControllableHospital();
    const ep03 = 'ep-r703-ctx';
    seedDay(env03, '2026-08-01', ep03, 'C2', '2026-08-04T18:00:00.000Z');
    env03.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const now03 = new Date('2026-08-05T19:00:00.000Z');
    await readMonthProjection(env03.hospital, { month: '2026-08', detail: 'control' }, now03);
    // Reopen D02 (dirty) + add captureContexts-only observation/capture for ep03 on D02 + add 17:15 discharge on D01!
    const idx03 = env03.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx03.days['2026-08-02'].dirty = {
      kind: 'capture',
      operationId: 'op-703',
      at: now03.toISOString(),
    };
    env03.put('hospitals/hanga_roa/cudyrHistory/obs-r703-02', {
      schemaVersion: 1,
      id: 'obs-r703-02',
      eventKey: 'ev-r703-02',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r703',
      lastVerifiedRunId: 'run-r703',
      captureCensusDate: '2026-08-02',
      captureContexts: [
        {
          clinicalEpisodeId: ep03,
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          bedId: 'H1C1',
          bedName: 'H1C1',
          modality: 'hospitalizacion',
          group: 'media',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      ],
      evaluation: {
        clinicalEpisodeId: ep03,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r703-02',
        category: 'C2',
        recordedAt: '2026-08-03T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env03.put('hospitals/hanga_roa/cudyrCaptures/cap-r703-02', {
      schemaVersion: 1,
      id: 'cap-r703-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r703-02'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r703',
      captureContexts: [
        {
          clinicalEpisodeId: ep03,
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          bedId: 'H1C1',
          bedName: 'H1C1',
          modality: 'hospitalizacion',
          group: 'media',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      ],
      capture: {
        id: 'cap-r703-02-grp1',
        clinicalEpisodeId: ep03,
        sourceRunId: 'run-r703',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const d01Old03 = env03.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data;
    env03.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      ...d01Old03,
      lastUpdated: '2026-08-05T19:30:00.000Z',
      discharges: [
        {
          id: 'dis-r703-01',
          bedId: 'H1C1',
          bedName: 'H1C1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-08-01',
          clinicalEpisodeId: ep03,
        },
      ],
    });
    const inc03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      now03
    );
    const clean03 = await readMonthProjection(
      env03.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now03
    );
    expect(inc03.days['2026-08-02'].eligible).toBe(0);
    expect(clean03.days['2026-08-02'].eligible).toBe(0);

    // R7-04: Pass B promoted D30 gains a new episode R4 with a pre-existing discharge correction to 31/08 -> MUST load R4's correction!
    const env04 = createControllableHospital();
    const ep04Shared = 'ep-r704-shared';
    const ep04New = 'ep-r704-new';
    const bedOther29 = {
      R2: {
        bedId: 'R2',
        patientName: 'Otro 29',
        rut: '44.444.444-4',
        documentType: 'RUT',
        clinicalEpisodeId: 'ep-r704-o29',
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    const bed30Init = {
      R1: {
        bedId: 'R1',
        patientName: 'Shared 30',
        rut: '22.222.222-2',
        documentType: 'RUT',
        clinicalEpisodeId: ep04Shared,
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    const bed30NewR4 = {
      R4: {
        bedId: 'R4',
        patientName: 'Nuevo R4',
        rut: '77.777.777-7',
        documentType: 'RUT',
        clinicalEpisodeId: ep04New,
        bedMode: 'Cama',
        admissionDate: '2026-08-25',
        admissionTime: '08:00',
      },
    };
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-08-29T23:00:00.000Z',
      beds: bedOther29,
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: bed30Init,
      discharges: [],
      transfers: [],
      cma: [],
    });
    const now04 = new Date('2026-09-02T19:00:00.000Z');
    // Pre-existing authority census on 2026-09-01 + correction for ep04New (actual discharge 2026-08-31 14:00)!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-01T23:00:00.000Z',
      beds: bed30NewR4,
      discharges: [],
      transfers: [],
      cma: [],
    });
    await saveDischargeCorrection({
      hospital: env04.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env04.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep04New,
        authorityDate: '2026-09-01',
        actualDischarge: { date: '2026-08-31', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Alta real del episodio R4 verificada el 31/08 a las 14:00.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000070401',
      },
    });
    await readMonthProjection(env04.hospital, { month: '2026-08', detail: 'control' }, now04);
    // Discharge ep04Shared on D29 -> Pass A reads D29 + D30(neighbor), Pass B promotes D30 where R4 appears!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-09-02T20:00:00.000Z',
      beds: bedOther29,
      discharges: [
        {
          id: 'dis-r704-29',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Shared 30',
          rut: '22.222.222-2',
          time: '14:00',
          movementDate: '2026-08-29',
          clinicalEpisodeId: ep04Shared,
        },
      ],
      transfers: [],
      cma: [],
    });
    let d30Reads04 = 0;
    const origGetAll04 = env04.hospital.firestore.getAll;
    env04.hospital.firestore.getAll = async (...args: unknown[]) => {
      const last = args[args.length - 1];
      const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
      if (
        !isFieldMask &&
        args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-08-30'))
      ) {
        d30Reads04 += 1;
        if (d30Reads04 === 2) {
          env04.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
            date: '2026-08-30',
            lastUpdated: '2026-09-02T20:05:00.000Z',
            beds: { ...bed30Init, ...bed30NewR4 },
            discharges: [
              {
                id: 'dis-r704-r4',
                bedId: 'R4',
                bedName: 'R4',
                patientName: 'Nuevo R4',
                rut: '77.777.777-7',
                time: '10:00',
                movementDate: '2026-08-30',
                clinicalEpisodeId: ep04New,
              },
            ],
            transfers: [],
            cma: [],
          });
        }
      }
      return origGetAll04(...args);
    };
    const inc04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'control' },
      now04
    );
    const clean04 = await readMonthProjection(
      env04.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now04
    );
    // R4's correction (31/08 14:00) overrides the 30/08 system discharge -> 1 eligible, pending!
    expect(inc04.days['2026-08-30'].eligible).toBe(1);
    expect(clean04.days['2026-08-30'].eligible).toBe(1);
    expect(inc04.days['2026-08-30'].state).toBe('pending');

    // R7-15: Corrupt gzip bytes on a mutable revision self-heals cleanly; corrupt gzip on conforme fails with `data-loss` (never Z_DATA_ERROR)!
    const revPathMutable = 'hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-30_r2';
    const curRevDoc = env04.docs.get(revPathMutable)?.data;
    if (curRevDoc) {
      env04.put(revPathMutable, { ...curRevDoc, payload: Buffer.from('bad-gzip') });
      const healed15 = await readMonthProjection(
        env04.hospital,
        { month: '2026-08', detail: 'control' },
        now04
      );
      expect(healed15.days['2026-08-30'].revision).toBeGreaterThan(2);
    }
    const revPathConforme = 'hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-01_r1';
    const confDoc = env03.docs.get(revPathConforme)!.data;
    env03.put(revPathConforme, { ...confDoc, payload: Buffer.from('bad-gzip') });
    await expect(
      readMonthProjection(env03.hospital, { month: '2026-08', detail: 'control' }, now03)
    ).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('catches evaluationScores evening attribution conflict (R7-05), guards concurrent v2 prevMonth publish (R7-06), verifies v2 report digest (R7-07), and rejects missing capture observations or correction audit from initial materialization (R7-08)', async () => {
    // R7-05 + R7-06 + R7-07: Cross-month Policy v2 official report checks!
    const env05 = createControllableHospital();
    const ep05 = 'ep-r705-evalscore';
    env05.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R705',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const v2Payload05 = {
      schemaVersion: 1,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-02T18:00:00.000Z',
      rows: [
        {
          date: '2026-09-30',
          clinicalEpisodeId: ep05,
          rut: '11.111.111-1',
          monthlyEvidence: { sourceDate: '2026-10-01', state: 'found', category: 'C2' },
          evaluation: { category: 'C2', source: 'Eloísa · informe mensual' },
        },
      ],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    };
    const v2SrcVer05 = await sourceVersion(env05.hospital, '2026-09');
    const v2Ver05 = createHash('sha256')
      .update(JSON.stringify([v2SrcVer05, v2Payload05]))
      .digest('hex');
    const v2Doc05 = {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-09',
      version: v2Ver05,
      sourceVersion: v2SrcVer05,
      savedAt: '2026-10-02T18:00:00.000Z',
      encoding: 'gzip-base64',
      report: gzipSync(Buffer.from(JSON.stringify(v2Payload05), 'utf8')).toString('base64'),
    };
    const now05 = new Date('2026-10-05T19:00:00.000Z');
    // R7-06: Publish v2 official report of September MID-MATERIALIZATION (right before October's publish tx)!
    env05.setBeforeNextTx(async () => {
      env05.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', v2Doc05);
    });
    const octR705 = await readMonthProjection(
      env05.hospital,
      { month: '2026-10', detail: 'control' },
      now05
    );
    // R7-05 & R7-06: Retried with newly published v2 predecessor AND caught evaluationScores.cudyr evening conflict!
    expect(octR705.days['2026-10-01'].state).toBe('pending');
    expect(octR705.days['2026-10-01'].reason).toBe('identity_conflict');

    // R7-07: Tamper ONLY `report` bytes on v2 official doc (rows: []) while keeping `version` & `sourceVersion`!
    const tamperedPayload07 = { ...v2Payload05, rows: [] };
    env05.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
      ...v2Doc05,
      report: gzipSync(Buffer.from(JSON.stringify(tamperedPayload07), 'utf8')).toString('base64'),
    });
    const indTampered07 = await readIndicatorSummary(
      env05.hospital,
      { throughMonth: '2026-09' },
      now05
    );
    // Indicator MUST NOT report 'Oficial' on tampered v2 bytes!
    expect(indTampered07.months['2026-09'].quality).not.toBe('Oficial');
    // And October re-materializing against tampered v2 predecessor MUST fail closed with `data-loss`!
    const idxOct05 = env05.docs.get('hospitals/hanga_roa/cudyrMonths/2026-10')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idxOct05.days['2026-10-01'].dirty = {
      kind: 'manual',
      operationId: 'op-707',
      at: now05.toISOString(),
    };
    await expect(
      readMonthProjection(env05.hospital, { month: '2026-10', detail: 'control' }, now05)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R7-08: Pre-materialization missing observation referenced by capture AND missing audit for correction rev 1!
    const env08 = createControllableHospital();
    const ep08 = 'ep-r708-orphans';
    seedDay(env08, '2026-10-01', ep08, 'C2', '2026-10-04T18:00:00.000Z');
    // Delete the observation BEFORE first materialization while capture still lists `observationIds: ['obs-2026-10-01']`!
    env08.del('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01');
    const fullMissingObs08 = await readMonthProjection(
      env08.hospital,
      { month: '2026-10', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingObs08.readIncomplete).toBe(true);

    // Subcase B: Restore observation, add discharge correction rev 1, then delete its audit doc BEFORE materialization!
    const env08b = createControllableHospital();
    const ep08b = 'ep-r708-corr';
    seedDay(env08b, '2026-10-01', ep08b, 'C2', '2026-10-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env08b.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env08b.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep08b,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Corrección de prueba para verificar auditoría faltante R7-08.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000070801',
      },
    });
    for (const k of [...env08b.docs.keys()]) {
      if (k.includes('/cudyrDischargeAudit/')) env08b.del(k);
    }
    const fullMissingAudit08 = await readMonthProjection(
      env08b.hospital,
      { month: '2026-10', detail: 'full' },
      new Date('2026-10-05T19:00:00.000Z')
    );
    expect(fullMissingAudit08.readIncomplete).toBe(true);
  });

  it('replaces mutable target movements on frozen anchors in continuity & first-night (R8-01) and propagates late discharges added to initially empty conforme days (R8-02)', async () => {
    // R8-01a: Continuity — D01 stays mutable (epPend), D01 initially discharges epA at 17:15, D03 freezes conforme with epA!
    // When D01 removes epA's discharge, D02 continuity MUST recover epA (eligible: 1), matching clean rebuild!
    const env01 = createControllableHospital();
    const epA = 'ep-r801-cont';
    const epPend = 'ep-r801-pend';
    const bedEpA = {
      bedId: 'R1',
      patientName: 'Paciente Concurrencia',
      rut: '11.111.111-1',
      documentType: 'RUT',
      clinicalEpisodeId: epA,
      bedMode: 'Cama',
      admissionDate: '2026-08-01',
      admissionTime: '08:00',
    };
    const bedPend = {
      bedId: 'R2',
      patientName: 'Pendiente R801',
      rut: '22.222.222-2',
      documentType: 'RUT',
      clinicalEpisodeId: epPend,
      bedMode: 'Cama',
      admissionDate: '2026-09-28',
      admissionTime: '08:00',
    };
    env01.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: { R1: bedEpA, R2: bedPend },
      discharges: [
        {
          id: 'dis-r801-01',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-10-01',
          clinicalEpisodeId: epA,
        },
      ],
      transfers: [],
      cma: [],
    });
    // D02 intentionally absent (`sin_censo`)
    seedDay(env01, '2026-10-03', epA, 'C2', '2026-10-05T18:00:00.000Z');
    const now01 = new Date('2026-10-06T19:00:00.000Z');
    const init01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    expect(init01.days['2026-10-01'].state).toBe('pending');
    expect(init01.days['2026-10-03'].state).toBe('conforme');
    expect(init01.days['2026-10-02'].eligible).toBe(0);

    // Remove epA's discharge from mutable D01 while D03 remains frozen conforme!
    env01.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:30:00.000Z',
      beds: { R1: bedEpA, R2: bedPend },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const inc01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    const clean01 = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    expect(inc01.days['2026-10-02'].eligible).toBe(1);
    expect(clean01.days['2026-10-02'].eligible).toBe(1);

    // R8-01b: First-night recovery — D01 stays mutable (epPend) & discharges epB (admitted D01 08:00) at 17:15;
    // D02 freezes conforme with epB; supplement has 2026-10-02 C2 (first night D01). Removing D01 discharge MUST match clean rebuild!
    const env01b = createControllableHospital();
    const epB = 'ep-r801-fn';
    const baseSup01b = supplementRequest();
    baseSup01b.report.patients[0] = {
      ...baseSup01b.report.patients[0],
      patientName: 'Paciente R801B',
      document: '33.333.333-3',
      days: baseSup01b.report.patients[0].days.map(d =>
        d.sourceDate === '2026-10-02'
          ? { ...d, originalValue: 'C2', category: 'C2', state: 'category' as const }
          : { ...d, originalValue: '', category: null, state: 'blank' as const }
      ),
    };
    baseSup01b.file.base64 = supplementBytes(baseSup01b.report);
    const savedSup01b = await saveCudyrSupplement({
      hospital: env01b.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env01b.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        ...baseSup01b,
        operationId: '00000000-0000-4000-8000-000000080199',
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      },
    });
    const sup01bPath = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup01b.id}`;
    env01b.put(sup01bPath, {
      ...env01b.docs.get(sup01bPath)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const bedEpB = {
      bedId: 'R1',
      patientName: 'Paciente R801B',
      rut: '33.333.333-3',
      documentType: 'RUT',
      clinicalEpisodeId: epB,
      bedMode: 'Cama',
      admissionDate: '2026-10-01',
      admissionTime: '08:00',
    };
    const bedPendReview = {
      ...bedPend,
      admissionDate: '',
      admissionTime: '',
    };
    env01b.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: { R2: bedPendReview },
      discharges: [
        {
          id: 'dis-r801b-01',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R801B',
          rut: '33.333.333-3',
          time: '17:15',
          movementDate: '2026-10-01',
          clinicalEpisodeId: epB,
        },
      ],
      transfers: [],
      cma: [],
    });
    env01b.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: { R1: bedEpB },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env01b.put('hospitals/hanga_roa/cudyrHistory/obs-r801b-02', {
      schemaVersion: 1,
      id: 'obs-r801b-02',
      eventKey: 'ev-r801b-02',
      censusDate: '2026-10-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-10-04T18:00:00.000Z',
      lastVerifiedAt: '2026-10-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r801b',
      lastVerifiedRunId: 'run-r801b',
      captureCensusDate: '2026-10-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: epB,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r801b-02',
        category: 'C2',
        recordedAt: '2026-10-03T01:00:00-05:00',
        author: 'Enf',
      },
    });
    env01b.put('hospitals/hanga_roa/cudyrCaptures/cap-r801b-02', {
      schemaVersion: 1,
      id: 'cap-r801b-02',
      censusDate: '2026-10-02',
      observationIds: ['obs-r801b-02'],
      receivedAt: '2026-10-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r801b',
      captureContexts: [],
      capture: {
        id: 'cg-r801b-02',
        clinicalEpisodeId: epB,
        sourceRunId: 'run-r801b',
        observedAt: '2026-10-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const init01b = await readMonthProjection(
      env01b.hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    expect(init01b.days['2026-10-01'].state).toBe('pending');
    expect(init01b.days['2026-10-02'].state).toBe('conforme');
    expect(init01b.days['2026-10-01'].eligible).toBe(0);
    // Remove epB's discharge from mutable D01!
    env01b.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:30:00.000Z',
      beds: { R2: bedPendReview },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const inc01b = await readMonthProjection(
      env01b.hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    const clean01b = await readMonthProjection(
      env01b.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      now01
    );
    expect(inc01b.days['2026-10-01'].eligible).toBe(clean01b.days['2026-10-01'].eligible);
    expect(inc01b.days['2026-10-01'].eligible).toBe(1);

    // R8-02: D01 starts EMPTY and freezes `conforme` (episodeKeys: []); D02 has pending ep02.
    // Adding 17:15 discharge for ep02 on D01 + completing D02 capture MUST yield 0/0 (matching clean rebuild)!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r802-late';
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R802',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const now02 = new Date('2026-08-05T19:00:00.000Z');
    const init02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-08', detail: 'control' },
      now02
    );
    expect(init02.days['2026-08-01'].state).toBe('conforme');
    expect(init02.days['2026-08-02'].state).toBe('pending');

    // Edit initially-empty conforme D01 to add a 17:15 discharge for ep02, AND complete capture on D02!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-05T19:30:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-r802-01',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R802',
          rut: '11.111.111-1',
          time: '17:15',
          movementDate: '2026-08-01',
          clinicalEpisodeId: ep02,
        },
      ],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/cudyrHistory/obs-r802-02', {
      schemaVersion: 1,
      id: 'obs-r802-02',
      eventKey: 'ev-r802-02',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r802',
      lastVerifiedRunId: 'run-r802',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep02,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r802-02',
        category: 'C2',
        recordedAt: '2026-08-03T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env02.put('hospitals/hanga_roa/cudyrCaptures/cap-r802-02', {
      schemaVersion: 1,
      id: 'cap-r802-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r802-02'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r802',
      captureContexts: [],
      capture: {
        id: 'cg-r802-02',
        clinicalEpisodeId: ep02,
        sourceRunId: 'run-r802',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const inc02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-08', detail: 'control' },
      now02
    );
    const clean02 = await readMonthProjection(
      env02.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      now02
    );
    expect(inc02.days['2026-08-02'].eligible).toBe(0);
    expect(inc02.days['2026-08-02'].categorized).toBe(0);
    expect(clean02.days['2026-08-02'].eligible).toBe(0);
    expect(clean02.days['2026-08-02'].categorized).toBe(0);
  });

  it('prevents order-dependent evening cell theft (R8-03), detects raw evaluationScores conflict before XLS replacement (R8-04), blocks missing-obs freeze (R8-05), verifies discharge audit chain & agreement (R8-06), checks v2 digest in recovery plan (R8-11), and validates payload shape (R8-12)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const nowOct = new Date('2026-10-06T19:00:00.000Z');
    const mkOctSupplement = (rut: string, name: string, cat: string, opSuffix: string) => {
      const base = supplementRequest();
      base.report.patients[0] = {
        ...base.report.patients[0],
        patientName: name,
        document: rut,
        days: base.report.patients[0].days.map(d =>
          d.sourceDate === '2026-10-01'
            ? { ...d, originalValue: cat, category: cat, state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      base.file.base64 = supplementBytes(base.report);
      return {
        ...base,
        operationId: `00000000-0000-4000-8000-00000008${opSuffix}`,
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      };
    };

    // R8-03: October materialized BEFORE September with `evaluationScores.cudyr` at 20:15 on 01/10 + XLS C2!
    const env03 = createControllableHospital();
    const ep03 = 'ep-r803-ord';
    env03.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R803',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep03,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env03.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R803',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep03,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const savedSup03 = await saveCudyrSupplement({
      hospital: env03.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env03.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSupplement('11.111.111-1', 'Paciente R803', 'C2', '0301'),
    });
    const sup03Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup03.id}`;
    env03.put(sup03Path, {
      ...env03.docs.get(sup03Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    // Materialize October FIRST, then September SECOND!
    const oct03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    const sep03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(oct03.days['2026-10-01'].categorized).toBe(1);
    // September MUST NOT steal 01/10's C2 cell!
    expect(sep03.days['2026-09-30'].categorized).toBe(0);

    // R8-04: September FIRST (claims 01/10 C2 before evaluationScores existed), then October has
    // `evaluationScores.cudyr` B1 at 20:15 + XLS C2 (XLS replacement clears recordedAt!) -> MUST flag identity_conflict!
    const env04 = createControllableHospital();
    const ep04 = 'ep-r804-b1c2';
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R804',
          rut: '12.121.212-2',
          documentType: 'RUT',
          clinicalEpisodeId: ep04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T22:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R804',
          rut: '12.121.212-2',
          documentType: 'RUT',
          clinicalEpisodeId: ep04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const savedSup04 = await saveCudyrSupplement({
      hospital: env04.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env04.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSupplement('12.121.212-2', 'Paciente R804', 'C2', '0401'),
    });
    const sup04Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup04.id}`;
    env04.put(sup04Path, {
      ...env04.docs.get(sup04Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const sep04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep04.days['2026-09-30'].state).toBe('conforme');
    expect(sep04.days['2026-09-30'].categorized).toBe(1);
    // Now add evening B1 (20:15) to 01/10 before materializing October!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:15:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R804',
          rut: '12.121.212-2',
          documentType: 'RUT',
          clinicalEpisodeId: ep04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'B1',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const oct04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(oct04.days['2026-10-01'].state).toBe('pending');
    expect(oct04.days['2026-10-01'].reason).toBe('identity_conflict');

    // R8-05: Capture received after close with missing observation before materialization MUST NOT freeze conforme;
    // restoring observation + `onlyMutable` invalidation MUST converge to 1 categorized and readIncomplete: false!
    const env05 = createControllableHospital();
    const ep05 = 'ep-r805-obs';
    seedDay(env05, '2026-10-01', ep05, 'C2', '2026-10-04T18:00:00.000Z');
    const savedObs05 = env05.docs.get('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01')!.data;
    env05.del('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01');
    const missing05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(missing05.days['2026-10-01'].state).not.toBe('conforme');
    // Restore observation and apply ordinary `onlyMutable: true` invalidation!
    env05.put('hospitals/hanga_roa/cudyrHistory/obs-2026-10-01', savedObs05);
    await env05.hospital.firestore.runTransaction(async (tx: unknown) => {
      const monthMap = await readMonthIndicesForDatesInTx(tx, env05.hospital, ['2026-10-01']);
      applyDirtyMarksToMonthsInTx(tx, monthMap, {
        dates: ['2026-10-01'],
        kind: 'cudyr-history',
        operationId: 'op-r805-restore',
        onlyMutable: true,
      });
    });
    const restored05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-10', detail: 'full' },
      nowOct
    );
    expect(restored05.readIncomplete).toBe(false);
    expect(restored05.days['2026-10-01'].categorized).toBe(1);
    expect(restored05.evidence.observations).toHaveLength(1);

    // R8-06a: Two consecutive discharge corrections with rev-1 audit deleted BEFORE materialization!
    const env06a = createControllableHospital();
    const ep06a = 'ep-r806-chain';
    seedDay(env06a, '2026-10-01', ep06a, 'C2', '2026-10-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env06a.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06a.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep06a,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Primera corrección rev 1 para cadena R8-06.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000080601',
      },
    });
    await saveDischargeCorrection({
      hospital: env06a.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06a.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep06a,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '16:00', timeZone: 'Pacific/Easter' },
        reason: 'Segunda corrección rev 2 para cadena R8-06.',
        expectedRevision: 1,
        operationId: '00000000-0000-4000-8000-000000080602',
      },
    });
    // Delete rev-1 audit BEFORE materialization!
    for (const [k, v] of [...env06a.docs.entries()]) {
      if (k.includes('/cudyrDischargeAudit/') && v.data.revision === 1) env06a.del(k);
    }
    const res06a = await readMonthProjection(
      env06a.hospital,
      { month: '2026-10', detail: 'full' },
      nowOct
    );
    expect(res06a.days['2026-10-01'].state).not.toBe('conforme');
    expect(res06a.readIncomplete).toBe(true);

    // R8-06b: Correction at 14:00 whose audit declares 16:00 BEFORE materialization MUST fail closed!
    const env06b = createControllableHospital();
    const ep06b = 'ep-r806-mismatch';
    seedDay(env06b, '2026-10-01', ep06b, 'C2', '2026-10-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env06b.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env06b.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep06b,
        authorityDate: '2026-10-01',
        actualDischarge: { date: '2026-10-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Corrección 14:00 para prueba de desacuerdo R8-06.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000080603',
      },
    });
    for (const [k, v] of [...env06b.docs.entries()]) {
      if (k.includes('/cudyrDischargeAudit/')) {
        env06b.put(k, {
          ...v.data,
          actualDischarge: { date: '2026-10-02', time: '16:00', timeZone: 'Pacific/Easter' },
        });
      }
    }
    const res06b = await readMonthProjection(
      env06b.hospital,
      { month: '2026-10', detail: 'full' },
      nowOct
    );
    expect(res06b.days['2026-10-01'].state).not.toBe('conforme');
    expect(res06b.readIncomplete).toBe(true);

    // R8-11: Tampered Policy v2 report bytes MUST NOT be marked `conforme / needsEloisa: false` by `readRecoveryPlan`!
    const env11 = createControllableHospital();
    const v2Payload11 = {
      schemaVersion: 1,
      from: '2026-09-01',
      to: '2026-09-30',
      generatedAt: '2026-10-02T18:00:00.000Z',
      rows: [],
      coverage: [],
      observations: [],
      captures: [],
      corrections: [],
      dischargeAudit: [],
      issues: [],
    };
    const sv11 = await sourceVersion(env11.hospital, '2026-09');
    const ver11 = createHash('sha256')
      .update(JSON.stringify([sv11, v2Payload11]))
      .digest('hex');
    env11.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-09',
      version: ver11,
      sourceVersion: sv11,
      savedAt: '2026-10-02T18:00:00.000Z',
      encoding: 'gzip-base64',
      // Tampered payload bytes while preserving version & sourceVersion!
      report: gzipSync(
        Buffer.from(JSON.stringify({ ...v2Payload11, issues: ['tampered'] }), 'utf8')
      ).toString('base64'),
    });
    const plan11 = await readRecoveryPlan(env11.hospital, { month: '2026-09' }, nowOct);
    expect(plan11.days['2026-09-01'].state).toBe('unmaterialized');
    expect(plan11.days['2026-09-01'].state).not.toBe('conforme');

    // R8-12: Valid gzip JSON with malformed `payload.rows: {}` self-heals mutable and fails `data-loss` on conforme!
    const badShapePacked = gzipSync(
      Buffer.from(JSON.stringify({ rows: {}, coverage: {}, archive: {} }), 'utf8')
    );
    // Mutable day (2026-10-01 in env04 is `pending` / identity_conflict!)
    const mutPath12 = `hospitals/hanga_roa/cudyrMonths/2026-10/days/2026-10-01_r${oct04.days['2026-10-01'].revision}`;
    const mutDoc12 = env04.docs.get(mutPath12)!.data;
    env04.put(mutPath12, { ...mutDoc12, payload: badShapePacked });
    const healed12 = await readMonthProjection(
      env04.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(healed12.days['2026-10-01'].revision).toBeGreaterThan(oct04.days['2026-10-01'].revision);

    // Conforme day (2026-09-30 in env04 is `conforme`!)
    const confPath12 = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-30_r${sep04.days['2026-09-30'].revision}`;
    const confDoc12 = env04.docs.get(confPath12)!.data;
    env04.put(confPath12, { ...confDoc12, payload: badShapePacked });
    await expect(
      readMonthProjection(env04.hospital, { month: '2026-09', detail: 'control' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('closes empty-conforme TOCTOU (R9-01), blocked-bed first-night (R9-02), captureContexts continuity (R9-03), Pass-B D+1 evals (R9-04), and frozen next-month XLS claims (R9-05)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const mkOctSup = (
      rut: string,
      name: string,
      sourceDate: string,
      cat: string,
      opSuffix: string
    ) => {
      const base = supplementRequest();
      base.report.patients[0] = {
        ...base.report.patients[0],
        patientName: name,
        document: rut,
        days: base.report.patients[0].days.map(d =>
          d.sourceDate === sourceDate
            ? { ...d, originalValue: cat, category: cat, state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      base.file.base64 = supplementBytes(base.report);
      return {
        ...base,
        operationId: `00000000-0000-4000-8000-00000009${opSuffix}`,
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      };
    };

    // R9-01: Empty conforme D01 edited mid-prepare via setBeforeNextTx to add 17:15 discharge!
    const env01 = createControllableHospital();
    const ep01 = 'ep-r901-toctou';
    env01.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env01.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R901',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep01,
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const nowAug = new Date('2026-09-05T19:00:00.000Z');
    const init01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(init01.days['2026-08-01'].state).toBe('conforme');
    expect(init01.days['2026-08-02'].state).toBe('pending');
    // Restore capture+obs on D02, and inject 17:15 discharge on empty-conforme D01 AFTER metadata poll!
    env01.put('hospitals/hanga_roa/cudyrHistory/obs-r901-02', {
      schemaVersion: 1,
      id: 'obs-r901-02',
      eventKey: 'ev-r901-02',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r901',
      lastVerifiedRunId: 'run-r901',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep01,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r901-02',
        category: 'C2',
        recordedAt: '2026-08-03T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env01.put('hospitals/hanga_roa/cudyrCaptures/cap-r901-02', {
      schemaVersion: 1,
      id: 'cap-r901-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r901-02'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r901',
      captureContexts: [],
      capture: {
        id: 'cg-r901-02',
        clinicalEpisodeId: ep01,
        sourceRunId: 'run-r901',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    await env01.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env01.hospital, ['2026-08-02']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-02'],
        kind: 'cudyr-history',
        operationId: 'op-r901',
        onlyMutable: true,
      });
    });
    env01.setBeforeNextTx(async () => {
      env01.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
        date: '2026-08-01',
        lastUpdated: '2026-09-05T19:30:00.000Z',
        beds: {},
        discharges: [
          {
            id: 'dis-r901-01',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R901',
            rut: '11.111.111-1',
            time: '17:15',
            movementDate: '2026-08-01',
            clinicalEpisodeId: ep01,
          },
        ],
        transfers: [],
        cma: [],
      });
    });
    const inc01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    const clean01 = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(inc01.days['2026-08-02'].eligible).toBe(0);
    expect(inc01.days['2026-08-02'].categorized).toBe(0);
    expect(clean01.days['2026-08-02'].eligible).toBe(0);

    // R9-02: First-night recovery MUST NOT turn a blocked-bed `por_revisar` anchor into `elegible`!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r902-blocked';
    const nowOct = new Date('2026-10-06T19:00:00.000Z');
    const savedSup02 = await saveCudyrSupplement({
      hospital: env02.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env02.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSup('33.333.333-3', 'Paciente R902', '2026-10-02', 'C2', '0201'),
    });
    const sup02Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`;
    env02.put(sup02Path, {
      ...env02.docs.get(sup02Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-02', {
      date: '2026-10-02',
      lastUpdated: '2026-10-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R902',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          isBlocked: true,
          admissionDate: '2026-10-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    await readMonthProjection(env02.hospital, { month: '2026-10', detail: 'control' }, nowOct);
    // Touch ONLY lastUpdated of 2026-10-01!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:20:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const inc02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    const clean02 = await readMonthProjection(
      env02.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(inc02.days['2026-10-01'].eligible).toBe(clean02.days['2026-10-01'].eligible);
    expect(inc02.days['2026-10-01'].eligible).toBe(0);
    expect(inc02.days['2026-10-01'].state).toBe('pending');

    // R9-03: Historical discharge recorded ONLY in `captureContexts` MUST NOT vanish on dirty D02!
    const env03 = createControllableHospital();
    const ep03 = 'ep-r903-archmove';
    seedDay(env03, '2026-08-01', ep03, 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env03, '2026-08-03', ep03, 'C2', '2026-08-05T18:00:00.000Z');
    // Inject 17:15 discharge ONLY inside captureContexts of 2026-08-01's capture!
    const cap03Path = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-08-01';
    env03.put(cap03Path, {
      ...env03.docs.get(cap03Path)!.data,
      captureContexts: [
        {
          clinicalEpisodeId: ep03,
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          bedId: 'R1',
          bedName: 'R1',
          section: 'discharges',
          movementId: 'dis-ctx-r903',
          movementDate: '2026-08-01',
          movementTime: '17:15',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      ],
    });
    const init03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(init03.days['2026-08-02'].eligible).toBe(0);
    // Mark D02 dirty and re-materialize!
    const idx03 = env03.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx03.days['2026-08-02'].dirty = {
      kind: 'manual',
      operationId: 'op-r903',
      at: nowAug.toISOString(),
    };
    const inc03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    const clean03 = await readMonthProjection(
      env03.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(inc03.days['2026-08-02'].eligible).toBe(0);
    expect(clean03.days['2026-08-02'].eligible).toBe(0);

    // R9-04: Pass B promoting 30/09 MUST project timed official `evaluationScores.cudyr` from 01/10!
    const env04 = createControllableHospital();
    const epA04 = 'ep-r904-a';
    const epB04 = 'ep-r904-b';
    const epC04 = 'ep-r904-c';
    const savedSup04 = await saveCudyrSupplement({
      hospital: env04.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env04.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSup('11.111.111-1', 'Paciente R904A', '2026-10-01', 'C2', '0401'),
    });
    const sup04Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup04.id}`;
    env04.put(sup04Path, {
      ...env04.docs.get(sup04Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-28', {
      date: '2026-09-28',
      lastUpdated: '2026-09-28T23:00:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Paciente R904C',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: epC04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R904A',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epA04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
        R2: {
          bedId: 'R2',
          patientName: 'Paciente R904B',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: epB04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R904A',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epA04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    await readMonthProjection(env04.hospital, { month: '2026-09', detail: 'control' }, nowOct);
    // Add discharge of epB04 on 28/09 -> Pass B promotes 30/09 (mutable) and reads 01/10!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-28', {
      date: '2026-09-28',
      lastUpdated: '2026-10-06T19:10:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Paciente R904C',
          rut: '33.333.333-3',
          documentType: 'RUT',
          clinicalEpisodeId: epC04,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [
        {
          id: 'dis-r904-b',
          bedId: 'R2',
          bedName: 'R2',
          patientName: 'Paciente R904B',
          rut: '22.222.222-2',
          time: '17:15',
          movementDate: '2026-09-28',
          clinicalEpisodeId: epB04,
        },
      ],
      transfers: [],
      cma: [],
    });
    const inc04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const clean04 = await readMonthProjection(
      env04.cloneCleanSources().hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(inc04.days['2026-09-30'].categorized).toBe(0);
    expect(clean04.days['2026-09-30'].categorized).toBe(0);

    // R9-05: Materialize Oct FIRST (2026-10-01 freezes conforme claiming XLS C2), delete evaluationScores
    // from live dailyRecords/2026-10-01, then materialize Sep -> Sep MUST NOT double-claim XLS C2!
    const env05 = createControllableHospital();
    const ep05 = 'ep-r905-claim';
    const savedSup05 = await saveCudyrSupplement({
      hospital: env05.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env05.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSup('14.141.414-4', 'Paciente R905', '2026-10-01', 'C2', '0501'),
    });
    const sup05Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup05.id}`;
    env05.put(sup05Path, {
      ...env05.docs.get(sup05Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env05.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R905',
          rut: '14.141.414-4',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env05.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R905',
          rut: '14.141.414-4',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const oct05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-10', detail: 'control' },
      nowOct
    );
    expect(oct05.days['2026-10-01'].state).toBe('conforme');
    expect(oct05.days['2026-10-01'].categorized).toBe(1);
    // Delete evaluationScores from live dailyRecords/2026-10-01!
    env05.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:15:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R905',
          rut: '14.141.414-4',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const sep05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep05.days['2026-09-30'].categorized).toBe(0);
  });

  it('allows legitimate cross-day 01:00 captures (R9-06), blocks missing D+1 capture obs (R9-07) & foreign-episode obs (R9-08), catches discharge rollback (R9-09), recomputes approval counts (R9-10), verifies approval audit doc (R9-14), and rejects null rows in gzip (R9-16)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const nowSep = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-05T19:00:00.000Z');

    // R9-06 + R9-07: Capture on 01/09 containing BOTH 01:00 (owned by 31/08) and 23:00 (owned by 01/09)!
    const env06 = createControllableHospital();
    const ep06 = 'ep-r906-midnight';
    for (const d of ['2026-08-31', '2026-09-01']) {
      env06.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {
          R1: {
            bedId: 'R1',
            patientName: 'Paciente R906',
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: ep06,
            bedMode: 'Cama',
            admissionDate: '2026-08-25',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const obsAug31 = {
      schemaVersion: 1,
      id: 'obs-r906-aug31',
      eventKey: 'ev-r906-aug31',
      censusDate: '2026-08-31',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-09-03T18:00:00.000Z',
      lastVerifiedAt: '2026-09-03T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r906',
      lastVerifiedRunId: 'run-r906',
      captureCensusDate: '2026-09-01',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r906-aug31',
        category: 'C2',
        recordedAt: '2026-09-01T01:00:00-06:00',
        author: 'Enf',
      },
    };
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r906-aug31', obsAug31);
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r906-sep01', {
      ...obsAug31,
      id: 'obs-r906-sep01',
      eventKey: 'ev-r906-sep01',
      censusDate: '2026-09-01',
      evaluation: {
        ...obsAug31.evaluation,
        sourceEvaluationId: 'src-r906-sep01',
        recordedAt: '2026-09-01T23:00:00-06:00',
      },
    });
    env06.put('hospitals/hanga_roa/cudyrCaptures/cap-r906-sep01', {
      schemaVersion: 1,
      id: 'cap-r906-sep01',
      censusDate: '2026-09-01',
      observationIds: ['obs-r906-aug31', 'obs-r906-sep01'],
      receivedAt: '2026-09-03T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r906',
      captureContexts: [],
      capture: {
        id: 'cg-r906-sep01',
        clinicalEpisodeId: ep06,
        sourceRunId: 'run-r906',
        observedAt: '2026-09-03T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 2,
      },
    });
    // R9-06: Legitimate cross-month capture MUST allow 2026-09-01 to close conforme 1/1!
    const sep06 = await readMonthProjection(
      env06.hospital,
      { month: '2026-09', detail: 'full' },
      nowSep
    );
    expect(sep06.days['2026-09-01'].state).toBe('conforme');
    expect(sep06.days['2026-09-01'].categorized).toBe(1);
    expect(sep06.readIncomplete).toBe(false);

    // R9-07: Delete obs-r906-aug31 BEFORE materializing August -> 31/08 MUST NOT freeze conforme!
    env06.del('hospitals/hanga_roa/cudyrHistory/obs-r906-aug31');
    const aug07Missing = await readMonthProjection(
      env06.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(aug07Missing.days['2026-08-31'].state).not.toBe('conforme');
    // Restore obs-r906-aug31 + `onlyMutable: true` -> MUST recover to 1/1 conforme!
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r906-aug31', obsAug31);
    await env06.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env06.hospital, ['2026-08-31']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-31'],
        kind: 'cudyr-history',
        operationId: 'op-r907-restore',
        onlyMutable: true,
      });
    });
    const aug07Restored = await readMonthProjection(
      env06.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(aug07Restored.days['2026-08-31'].state).toBe('conforme');
    expect(aug07Restored.days['2026-08-31'].categorized).toBe(1);
    expect(aug07Restored.readIncomplete).toBe(false);

    // R9-08: Capture referencing observation of ANOTHER episode MUST block conforme & full audit!
    const env08 = createControllableHospital();
    seedDay(env08, '2026-08-01', 'ep-r908-a', 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env08, '2026-08-02', 'ep-r908-b', 'C2', '2026-08-04T18:00:00.000Z');
    env08.del('hospitals/hanga_roa/cudyrHistory/obs-2026-08-01');
    const cap08aPath = 'hospitals/hanga_roa/cudyrCaptures/cap-2026-08-01';
    env08.put(cap08aPath, {
      ...env08.docs.get(cap08aPath)!.data,
      observationIds: ['obs-2026-08-02'],
    });
    const res08 = await readMonthProjection(
      env08.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(res08.days['2026-08-01'].state).not.toBe('conforme');
    expect(res08.readIncomplete).toBe(true);

    // R9-09: Silent rollback of discharge correction from rev 2 back to rev 1 while rev 2 audit exists!
    const env09 = createControllableHospital();
    const ep09 = 'ep-r909-rollback';
    seedDay(env09, '2026-08-01', ep09, 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env09, '2026-08-02', ep09, 'C2', '2026-08-04T18:00:00.000Z');
    const r909c1 = await saveDischargeCorrection({
      hospital: env09.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env09.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep09,
        authorityDate: '2026-08-01',
        actualDischarge: { date: '2026-08-03', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Primera corrección rev 1 R9-09.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000090901',
      },
    });
    await saveDischargeCorrection({
      hospital: env09.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env09.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep09,
        authorityDate: '2026-08-01',
        actualDischarge: { date: '2026-08-01', time: '17:15', timeZone: 'Pacific/Easter' },
        reason: 'Segunda corrección rev 2 R9-09.',
        expectedRevision: 1,
        operationId: '00000000-0000-4000-8000-000000090902',
      },
    });
    // Roll back ONLY the correction doc to rev 1 while keeping BOTH audit docs!
    const corrKey09 = [...env09.docs.keys()].find(k => k.includes('/cudyrDischargeCorrections/'))!;
    env09.put(corrKey09, r909c1.correction as Record<string, unknown>);
    const res09 = await readMonthProjection(
      env09.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(res09.days['2026-08-02'].state).not.toBe('conforme');
    expect(res09.readIncomplete).toBe(true);

    // R9-10: Tampering `index.days[date].approvable=true` and `categorized=8` MUST be rejected at approval!
    const env10 = createControllableHospital();
    seedDay(env10, '2026-08-01', 'ep-r910-idx', 'C2', '2026-08-04T18:00:00.000Z');
    for (let day = 2; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      env10.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    env10.del('hospitals/hanga_roa/cudyrCaptures/cap-2026-08-01');
    env10.del('hospitals/hanga_roa/cudyrHistory/obs-2026-08-01');
    const init10 = await readMonthProjection(
      env10.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init10.days['2026-08-01'].approvable).toBe(false);
    expect(init10.days['2026-08-02'].approvable).toBe(true);
    // Tamper ONLY index metadata on 2026-08-01!
    const idx10Path = 'hospitals/hanga_roa/cudyrMonths/2026-08';
    const idx10 = env10.docs.get(idx10Path)!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx10.days['2026-08-01'].approvable = true;
    idx10.days['2026-08-01'].categorized = 8;
    env10.put(idx10Path, idx10 as unknown as Record<string, unknown>);
    const approvalDays10 = Object.values(
      init10.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    await expect(
      saveCudyrCensusApproval({
        hospital: env10.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env10.hospital.firestore.runTransaction(fn),
        actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-08',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000091001',
          reason: 'Intento de aprobación con índice manipulado R9-10.',
          days: approvalDays10,
        },
      })
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R9-14: Deleting `cudyrVerifiedContexts/{month}/revisions/{approvalId}` MUST fail full read AND remove Oficial from indicator!
    const env14 = createControllableHospital();
    seedDay(env14, '2026-09-01', 'ep-r914-audit', 'C2', '2026-09-04T18:00:00.000Z');
    for (let day = 2; day <= 30; day += 1) {
      const d = `2026-09-${String(day).padStart(2, '0')}`;
      env14.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const init14 = await readMonthProjection(
      env14.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const approvalDays14 = Object.values(
      init14.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    // Also verify R9-10 subcase B: tampering `categorized=8` on an already-approvable day fails `data-loss`!
    const idx14Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
    const idx14Orig = env14.docs.get(idx14Path)!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    env14.put(idx14Path, {
      ...idx14Orig,
      days: {
        ...idx14Orig.days,
        '2026-09-01': { ...idx14Orig.days['2026-09-01'], categorized: 8 },
      },
    });
    await expect(
      saveCudyrCensusApproval({
        hospital: env14.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env14.hospital.firestore.runTransaction(fn),
        actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-09',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000091002',
          reason: 'Intento de aprobación con conteo inflado R9-10.',
          days: approvalDays14,
        },
      })
    ).rejects.toMatchObject({ code: 'data-loss' });
    env14.put(idx14Path, idx14Orig as unknown as Record<string, unknown>);
    // Now run genuine valid approval for R9-14!
    await saveCudyrCensusApproval({
      hospital: env14.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env14.hospital.firestore.runTransaction(fn),
      actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
      data: {
        schemaVersion: 1,
        action: 'approve_census',
        confirmed: true,
        policyVersion: 3,
        month: '2026-09',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000091401',
        reason: 'Cierre oficial válido para prueba R9-14.',
        days: approvalDays14,
      },
    });
    const revAuditKey14 = [...env14.docs.keys()].find(k =>
      k.includes('/cudyrVerifiedContexts/2026-09/revisions/')
    )!;
    expect(revAuditKey14).toBeTruthy();
    env14.del(revAuditKey14);
    const full14 = await readMonthProjection(
      env14.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full14.readIncomplete).toBe(true);
    const ind14 = await readIndicatorSummary(env14.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind14.months['2026-09'].quality).not.toBe('Oficial');

    // R9-16: `[null]` inside valid gzip `payload.rows` self-heals mutable and fails `data-loss` on conforme!
    const nullRowsPacked = gzipSync(
      Buffer.from(JSON.stringify({ rows: [null], coverage: {}, archive: {} }), 'utf8')
    );
    const mutPath16 = `hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-01_r${init10.days['2026-08-01'].revision}`;
    env10.put(mutPath16, { ...env10.docs.get(mutPath16)!.data, payload: nullRowsPacked });
    const healed16 = await readMonthProjection(
      env10.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(healed16.days['2026-08-01'].revision).toBeGreaterThan(
      init10.days['2026-08-01'].revision
    );

    const confPath16 = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init14.days['2026-09-01'].revision}`;
    env14.put(confPath16, { ...env14.docs.get(confPath16)!.data, payload: nullRowsPacked });
    await expect(
      readMonthProjection(env14.hospital, { month: '2026-09', detail: 'control' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('guards all window dates in tx (R10-01), falls through stale v2 to v3 (R10-02), blocks reviewed_documentary double claim (R10-03), loads monthTo+1 live (R10-04), and projects nextDayObs captureContexts movements (R10-05)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const nowAug = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-06T19:00:00.000Z');
    const mkOctSup = (
      rut: string,
      name: string,
      sourceDate: string,
      cat: string,
      opSuffix: string
    ) => {
      const base = supplementRequest();
      base.report.patients[0] = {
        ...base.report.patients[0],
        patientName: name,
        document: rut,
        days: base.report.patients[0].days.map(d =>
          d.sourceDate === sourceDate
            ? { ...d, originalValue: cat, category: cat, state: 'category' as const }
            : { ...d, originalValue: '', category: null, state: 'blank' as const }
        ),
      };
      base.file.base64 = supplementBytes(base.report);
      return {
        ...base,
        operationId: `00000000-0000-4000-8000-00000010${opSuffix}`,
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      };
    };

    // R10-01: D01 pending with epB, D02 pending with epA; inject 17:15 discharge of epA on D01 via setBeforeNextTx while materializing D02+D03!
    const env01 = createControllableHospital();
    const epA01 = 'ep-r1001-a';
    const epB01 = 'ep-r1001-b';
    env01.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Paciente R1001B',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: epB01,
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env01.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1001A',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: epA01,
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    await readMonthProjection(env01.hospital, { month: '2026-08', detail: 'control' }, nowAug);
    // Give D02 capture+obs & mark D02 dirty; inject epA discharge on pending D01 via setBeforeNextTx!
    env01.put('hospitals/hanga_roa/cudyrHistory/obs-r1001-02', {
      schemaVersion: 1,
      id: 'obs-r1001-02',
      eventKey: 'ev-r1001-02',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1001',
      lastVerifiedRunId: 'run-r1001',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: epA01,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1001-02',
        category: 'C2',
        recordedAt: '2026-08-03T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env01.put('hospitals/hanga_roa/cudyrCaptures/cap-r1001-02', {
      schemaVersion: 1,
      id: 'cap-r1001-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r1001-02'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r1001',
      captureContexts: [],
      capture: {
        id: 'cg-r1001-02',
        clinicalEpisodeId: epA01,
        sourceRunId: 'run-r1001',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    await env01.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env01.hospital, ['2026-08-02']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-02'],
        kind: 'cudyr-history',
        operationId: 'op-r1001',
        onlyMutable: true,
      });
    });
    env01.setBeforeNextTx(async () => {
      const d01Cur = env01.docs.get('hospitals/hanga_roa/dailyRecords/2026-08-01')!.data;
      env01.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
        ...d01Cur,
        lastUpdated: '2026-09-05T19:30:00.000Z',
        discharges: [
          {
            id: 'dis-r1001-a',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Paciente R1001A',
            rut: '11.111.111-1',
            time: '17:15',
            movementDate: '2026-08-01',
            clinicalEpisodeId: epA01,
          },
        ],
      });
    });
    const inc01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    const clean01 = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(inc01.days['2026-08-02'].eligible).toBe(0);
    expect(clean01.days['2026-08-02'].eligible).toBe(0);

    // R10-02 + R10-03: Frozen Oct 01 v3 with XLS C2 + expired stale v2 doc + reviewed_documentary_context on Sep 30!
    const env02 = createControllableHospital();
    const ep02 = 'ep-r1002-xls';
    const savedSup02 = await saveCudyrSupplement({
      hospital: env02.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env02.hospital.firestore.runTransaction(fn),
      actor,
      data: mkOctSup('15.151.515-5', 'Paciente R1002', '2026-10-01', 'C2', '0201'),
    });
    const sup02Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`;
    env02.put(sup02Path, {
      ...env02.docs.get(sup02Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1002',
          rut: '15.151.515-5',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1002',
          rut: '15.151.515-5',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    await readMonthProjection(env02.hospital, { month: '2026-10', detail: 'control' }, nowOct);
    // Remove evaluationScores from live 01/10 AND leave an expired stale Policy v2 doc on 2026-10!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-06T19:10:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1002',
          rut: '15.151.515-5',
          documentType: 'RUT',
          clinicalEpisodeId: ep02,
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/cudyrOfficialReports/2026-10', {
      schemaVersion: 1,
      policyVersion: 2,
      month: '2026-10',
      version: 'stale-v2-ver',
      sourceVersion: 'expired-source-version',
      savedAt: '2026-10-02T18:00:00.000Z',
      encoding: 'gzip-base64',
      report: gzipSync(Buffer.from(JSON.stringify({ rows: [] }), 'utf8')).toString('base64'),
    });
    const sep02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep02.days['2026-09-30'].categorized).toBe(0);

    // R10-03: Now add `reviewed_documentary_context` for 30/09 pointing to same reportId & sourceRow=5!
    env02.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-09', {
      schemaVersion: 1,
      month: '2026-09',
      revision: 1,
      verification: 'reviewed_documentary_context',
      entries: [
        {
          id: 'rev-r1003',
          date: '2026-09-30',
          clinicalEpisodeId: ep02,
          document: '15.151.515-5',
          documentType: 'RUT',
          patientName: 'Paciente R1002',
          bedId: 'R1',
          bedName: 'R1',
          modality: 'hospitalizacion',
          group: 'media',
          admissionAt: '2026-09-25T08:00:00-05:00',
          basis: 'reviewed_report_cell',
          reportId: savedSup02.id,
          sourceRow: 5,
          evidenceHashes: [],
          reason: 'Intento de doble adjudicación R10-03',
        },
      ],
      reconstructedDays: [],
      files: [],
      reviewedBy: actor,
      updatedAt: '2026-10-06T19:20:00.000Z',
    });
    await env02.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env02.hospital, ['2026-09-30']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-09-30'],
        kind: 'verified-context',
        operationId: 'op-r1003',
        onlyMutable: false,
      });
    });
    const sep03 = await readMonthProjection(
      env02.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep03.days['2026-09-30'].state).toBe('pending');
    expect(sep03.days['2026-09-30'].categorized).toBe(0);

    // R10-04: A on 30/08 & 31/08, B pending on 30/08; dailyRecords/2026-09-01 discharges A dated 31/08 00:30!
    // Touching ONLY lastUpdated of 30/08 MUST preserve the 01/09 cross-month discharge!
    const env04 = createControllableHospital();
    const epA04 = 'ep-r1004-a';
    const epB04 = 'ep-r1004-b';
    const bedA04 = {
      bedId: 'R1',
      patientName: 'Paciente R1004A',
      rut: '11.111.111-1',
      documentType: 'RUT',
      clinicalEpisodeId: epA04,
      bedMode: 'Cama',
      admissionDate: '2026-08-25',
      admissionTime: '08:00',
    };
    const bedB04 = {
      bedId: 'R2',
      patientName: 'Paciente R1004B',
      rut: '22.222.222-2',
      documentType: 'RUT',
      clinicalEpisodeId: epB04,
      bedMode: 'Cama',
      admissionDate: '2026-08-25',
      admissionTime: '08:00',
    };
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: { R1: bedA04, R2: bedB04 },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-08-31T23:00:00.000Z',
      beds: { R1: bedA04 },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env04.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-01T23:00:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-r1004-sep01',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R1004A',
          rut: '11.111.111-1',
          time: '00:30',
          movementDate: '2026-08-31',
          clinicalEpisodeId: epA04,
        },
      ],
      transfers: [],
      cma: [],
    });
    const init04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(init04.days['2026-08-30'].eligible).toBe(1);
    expect(init04.days['2026-08-31'].state).toBe('conforme');
    // Touch ONLY lastUpdated of 30/08!
    env04.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-09-05T19:15:00.000Z',
      beds: { R1: bedA04, R2: bedB04 },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const inc04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    const clean04 = await readMonthProjection(
      env04.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(inc04.days['2026-08-30'].eligible).toBe(1);
    expect(clean04.days['2026-08-30'].eligible).toBe(1);

    // R10-05: Discharge 01/09 00:30 recorded ONLY in `obs-sep01.captureContexts` MUST exclude 31/08!
    const env05 = createControllableHospital();
    const ep05 = 'ep-r1005-obsctx';
    env05.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-08-31T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1005',
          rut: '16.161.616-6',
          documentType: 'RUT',
          clinicalEpisodeId: ep05,
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env05.put('hospitals/hanga_roa/cudyrHistory/obs-r1005-sep01', {
      schemaVersion: 1,
      id: 'obs-r1005-sep01',
      eventKey: 'ev-r1005-sep01',
      censusDate: '2026-09-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-09-03T18:00:00.000Z',
      lastVerifiedAt: '2026-09-03T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1005',
      lastVerifiedRunId: 'run-r1005',
      captureCensusDate: '2026-09-01',
      captureContexts: [
        {
          clinicalEpisodeId: ep05,
          patientName: 'Paciente R1005',
          rut: '16.161.616-6',
          bedId: 'R1',
          bedName: 'R1',
          section: 'discharges',
          movementId: 'dis-r1005-obs',
          movementDate: '2026-09-01',
          movementTime: '00:30',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      ],
      evaluation: {
        clinicalEpisodeId: ep05,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1005-sep01',
        category: 'C2',
        recordedAt: '2026-09-01T23:00:00-06:00',
        author: 'Enf',
      },
    });
    const aug05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-08', detail: 'control' },
      nowAug
    );
    expect(aug05.days['2026-08-31'].eligible).toBe(0);
  });

  it('keeps D01 conforme when D02 adds 01:00 obs (R10-06), validates D+2 captures (R10-07), catches deleted correction & duplicate audit rev (R10-08), enforces date binding (R10-09), validates approval audit payload (R10-10), and detects/repairs dirty corrupt gzip on Read 1 (R10-16)', async () => {
    const actor = { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' };
    const nowSep = new Date('2026-09-05T19:00:00.000Z');
    const nowOct = new Date('2026-10-05T19:00:00.000Z');

    // R10-06: D01 conforme with 23:15 obs, D02 pending; D02 gains capture with BOTH new 01:00 obs (for D01) & 23:15 obs (for D02)!
    const env06 = createControllableHospital();
    const ep06 = 'ep-r1006-d02cap';
    seedDay(env06, '2026-08-01', ep06, 'C2', '2026-08-03T18:00:00.000Z');
    env06.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Concurrencia',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep06,
          bedMode: 'Cama',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    for (let day = 3; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      env06.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const init06 = await readMonthProjection(
      env06.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init06.days['2026-08-01'].state).toBe('conforme');
    expect(init06.days['2026-08-02'].state).toBe('pending');
    // Now add D02 capture containing a brand-new 01:00 obs owned by D01 AND a 23:15 obs owned by D02!
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r1006-0100', {
      schemaVersion: 1,
      id: 'obs-r1006-0100',
      eventKey: 'ev-r1006-0100',
      censusDate: '2026-08-01',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1006',
      lastVerifiedRunId: 'run-r1006',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1006-0100',
        category: 'C2',
        recordedAt: '2026-08-02T01:00:00-06:00',
        author: 'Enf',
      },
    });
    env06.put('hospitals/hanga_roa/cudyrHistory/obs-r1006-2315', {
      schemaVersion: 1,
      id: 'obs-r1006-2315',
      eventKey: 'ev-r1006-2315',
      censusDate: '2026-08-02',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-08-04T18:00:00.000Z',
      lastVerifiedAt: '2026-08-04T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1006',
      lastVerifiedRunId: 'run-r1006',
      captureCensusDate: '2026-08-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep06,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1006-2315',
        category: 'C2',
        recordedAt: '2026-08-02T23:15:00-06:00',
        author: 'Enf',
      },
    });
    env06.put('hospitals/hanga_roa/cudyrCaptures/cap-r1006-02', {
      schemaVersion: 1,
      id: 'cap-r1006-02',
      censusDate: '2026-08-02',
      observationIds: ['obs-r1006-0100', 'obs-r1006-2315'],
      receivedAt: '2026-08-04T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r1006',
      captureContexts: [],
      capture: {
        id: 'cg-r1006-02',
        clinicalEpisodeId: ep06,
        sourceRunId: 'run-r1006',
        observedAt: '2026-08-04T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 2,
      },
    });
    await env06.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env06.hospital, [
        '2026-08-01',
        '2026-08-02',
      ]);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-01', '2026-08-02'],
        kind: 'cudyr-history',
        operationId: 'op-r1006',
        onlyMutable: true,
      });
    });
    const full06 = await readMonthProjection(
      env06.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(full06.days['2026-08-01'].state).toBe('conforme');
    expect(full06.days['2026-08-02'].state).toBe('conforme');
    expect(full06.readIncomplete).toBe(false);

    // R10-07: Only capture for 31/08 is a D+2 (`02/09`) capture with one missing obs -> MUST NOT freeze conforme!
    const env07 = createControllableHospital();
    const ep07 = 'ep-r1007-dplus2';
    env07.put('hospitals/hanga_roa/dailyRecords/2026-08-31', {
      date: '2026-08-31',
      lastUpdated: '2026-08-31T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1007',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: ep07,
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env07.put('hospitals/hanga_roa/cudyrHistory/obs-r1007-valid', {
      schemaVersion: 1,
      id: 'obs-r1007-valid',
      eventKey: 'ev-r1007-valid',
      censusDate: '2026-08-31',
      attributionRule: 'hhr-night-v1',
      firstCapturedAt: '2026-09-03T18:00:00.000Z',
      lastVerifiedAt: '2026-09-03T18:00:00.000Z',
      firstCapturedBy: 'n@example.com',
      firstCaptureRunId: 'run-r1007',
      lastVerifiedRunId: 'run-r1007',
      captureCensusDate: '2026-09-02',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: ep07,
        source: 'gestion_camas',
        sourceEvaluationId: 'src-r1007',
        category: 'C2',
        recordedAt: '2026-08-31T23:15:00-06:00',
        author: 'Enf',
      },
    });
    env07.put('hospitals/hanga_roa/cudyrCaptures/cap-r1007-d2', {
      schemaVersion: 1,
      id: 'cap-r1007-d2',
      censusDate: '2026-09-02',
      observationIds: ['obs-r1007-valid', 'obs-r1007-missing'],
      receivedAt: '2026-09-03T18:00:00.000Z',
      receivedBy: 'n@example.com',
      verifiedRunId: 'run-r1007',
      captureContexts: [],
      capture: {
        id: 'cg-r1007-d2',
        clinicalEpisodeId: ep07,
        sourceRunId: 'run-r1007',
        observedAt: '2026-09-03T18:00:00.000Z',
        status: 'observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: 2,
      },
    });
    const aug07 = await readMonthProjection(
      env07.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(aug07.days['2026-08-31'].state).not.toBe('conforme');

    // R10-08a: Delete ONLY `cudyrDischargeCorrections/{ep}` while audits & marker exist before materialization!
    const env08 = createControllableHospital();
    const ep08 = 'ep-r1008-delcorr';
    seedDay(env08, '2026-08-01', ep08, 'C2', '2026-08-04T18:00:00.000Z');
    seedDay(env08, '2026-08-02', ep08, 'C2', '2026-08-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env08.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env08.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: ep08,
        authorityDate: '2026-08-01',
        actualDischarge: { date: '2026-08-01', time: '17:15', timeZone: 'Pacific/Easter' },
        reason: 'Corrección rev 1 para prueba R10-08.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000100801',
      },
    });
    const corrKey08 = [...env08.docs.keys()].find(k => k.includes('/cudyrDischargeCorrections/'))!;
    const savedCorr08 = env08.docs.get(corrKey08)!.data;
    env08.del(corrKey08);
    const res08a = await readMonthProjection(
      env08.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(res08a.days['2026-08-02'].state).not.toBe('conforme');
    expect(res08a.readIncomplete).toBe(true);

    // R10-08b: Restore correction, add a contradictory duplicate audit with revision 1 -> MUST fail closed!
    env08.put(corrKey08, savedCorr08);
    const origAuditKey08 = [...env08.docs.keys()].find(k => k.includes('/cudyrDischargeAudit/'))!;
    const origAudit08 = env08.docs.get(origAuditKey08)!.data;
    env08.put(`${origAuditKey08}-dup`, {
      ...origAudit08,
      id: `${origAudit08.id}-dup`,
      actualDischarge: { date: '2026-08-03', time: '14:00', timeZone: 'Pacific/Easter' },
    });
    const res08b = await readMonthProjection(
      env08.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(res08b.days['2026-08-02'].state).not.toBe('conforme');
    expect(res08b.readIncomplete).toBe(true);

    // R10-09 & R10-10 & R10-16: Clean approved month 2026-09!
    const env09 = createControllableHospital();
    seedDay(env09, '2026-09-01', 'ep-r1009-copy', 'C2', '2026-09-04T18:00:00.000Z');
    for (let day = 2; day <= 30; day += 1) {
      const d = `2026-09-${String(day).padStart(2, '0')}`;
      env09.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const init09 = await readMonthProjection(
      env09.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const approvalDays09 = Object.values(
      init09.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    await saveCudyrCensusApproval({
      hospital: env09.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env09.hospital.firestore.runTransaction(fn),
      actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
      data: {
        schemaVersion: 1,
        action: 'approve_census',
        confirmed: true,
        policyVersion: 3,
        month: '2026-09',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000101001',
        reason: 'Cierre válido para pruebas R10-09/10/16.',
        days: approvalDays09,
      },
    });

    // R10-10a: Replacing `revisions/{approvalId}` with `{}` MUST fail full read AND remove Oficial!
    const revAuditKey10 = [...env09.docs.keys()].find(k =>
      k.includes('/cudyrVerifiedContexts/2026-09/revisions/')
    )!;
    const savedAudit10 = env09.docs.get(revAuditKey10)!.data;
    env09.put(revAuditKey10, {});
    const full10a = await readMonthProjection(
      env09.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full10a.readIncomplete).toBe(true);
    const ind10a = await readIndicatorSummary(env09.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind10a.months['2026-09'].quality).not.toBe('Oficial');

    // R10-10b: Deleting audit doc AND removing `official.approvalId` while keeping `official` MUST fail too!
    env09.del(revAuditKey10);
    const idx09Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
    const savedIdx09 = env09.docs.get(idx09Path)!.data as Record<string, unknown>;
    const strippedOfficial = { ...(savedIdx09.official as Record<string, unknown>) };
    delete strippedOfficial.approvalId;
    env09.put(idx09Path, { ...savedIdx09, official: strippedOfficial });
    const full10b = await readMonthProjection(
      env09.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full10b.readIncomplete).toBe(true);
    const ind10b = await readIndicatorSummary(env09.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind10b.months['2026-09'].quality).not.toBe('Oficial');
    // Restore valid official audit & index for R10-09 & R10-16!
    env09.put(revAuditKey10, savedAudit10);
    env09.put(idx09Path, savedIdx09);

    // R10-09: Copying 01/09 index entry & revision doc onto 02/09 MUST fail closed with `data-loss`!
    const env09Copy = env09.cloneCleanSources();
    const init09c = await readMonthProjection(
      env09Copy.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const rev1Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init09c.days['2026-09-01'].revision}`;
    const rev2Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-02_r${init09c.days['2026-09-01'].revision}`;
    env09Copy.put(rev2Path, env09Copy.docs.get(rev1Path)!.data);
    const idx09c = env09Copy.docs.get(idx09Path)!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx09c.days['2026-09-02'] = { ...idx09c.days['2026-09-01'] };
    env09Copy.put(idx09Path, idx09c as unknown as Record<string, unknown>);
    await expect(
      readMonthProjection(env09Copy.hospital, { month: '2026-09', detail: 'full' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R10-16: Corrupt `rows:[null]` on a `conforme` day marked dirty (`onlyMutable:false`) without
    // source changes MUST fail `data-loss` immediately on the VERY FIRST read!
    const env16c = createControllableHospital();
    seedDay(env16c, '2026-09-01', 'ep-r1016-c', 'C2', '2026-09-04T18:00:00.000Z');
    const init16c = await readMonthProjection(
      env16c.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(init16c.days['2026-09-01'].state).toBe('conforme');
    const nullPacked16 = gzipSync(
      Buffer.from(JSON.stringify({ rows: [null], coverage: {}, archive: {} }), 'utf8')
    );
    const rev16cPath = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init16c.days['2026-09-01'].revision}`;
    env16c.put(rev16cPath, { ...env16c.docs.get(rev16cPath)!.data, payload: nullPacked16 });
    await env16c.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env16c.hospital, ['2026-09-01']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-09-01'],
        kind: 'manual',
        operationId: 'op-r1016-conf',
        onlyMutable: false,
      });
    });
    await expect(
      readMonthProjection(env16c.hospital, { month: '2026-09', detail: 'full' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R10-16b: On a `mutable` day marked dirty without source changes, Read 1 MUST immediately repair & bump revision!
    const env16m = createControllableHospital();
    env16m.put('hospitals/hanga_roa/dailyRecords/2026-08-01', {
      date: '2026-08-01',
      lastUpdated: '2026-08-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1016M',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r1016-m',
          bedMode: 'Cama',
          admissionDate: '2026-07-30',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const init16m = await readMonthProjection(
      env16m.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init16m.days['2026-08-01'].state).toBe('pending');
    const rev16mPath = `hospitals/hanga_roa/cudyrMonths/2026-08/days/2026-08-01_r${init16m.days['2026-08-01'].revision}`;
    env16m.put(rev16mPath, { ...env16m.docs.get(rev16mPath)!.data, payload: nullPacked16 });
    await env16m.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env16m.hospital, ['2026-08-01']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-08-01'],
        kind: 'manual',
        operationId: 'op-r1016-mut',
        onlyMutable: false,
      });
    });
    const firstRead16m = await readMonthProjection(
      env16m.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(firstRead16m.days['2026-08-01'].revision).toBeGreaterThan(
      init16m.days['2026-08-01'].revision
    );
    expect(firstRead16m.readIncomplete).toBe(false);
  });

  it('closes all Round 11 server & engine invariants (R11-01..R11-08, R11-12..R11-15, R11-19)', async () => {
    const nowOct = new Date('2026-10-05T18:00:00.000Z');
    const nowSep = new Date('2026-09-05T18:00:00.000Z');
    const nowNov = new Date('2026-11-05T18:00:00.000Z');
    const engine = require('../../../functions/lib/generated/cudyrProjectionEngine.cjs');

    const seedDay = (
      env: ReturnType<typeof createControllableHospital>,
      date: string,
      epId: string,
      category: string,
      observedAt: string,
      recordedAt?: string
    ) => {
      const obsId = `obs-${epId}-${date}`;
      const capId = `cap-${epId}-${date}`;
      env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
        date,
        lastUpdated: `${date}T23:00:00.000Z`,
        beds: {
          R1: {
            bedId: 'R1',
            patientName: `Paciente ${epId}`,
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: epId,
            bedMode: 'Cama',
            admissionDate: '2026-07-01',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env.put(`hospitals/hanga_roa/cudyrHistory/${obsId}`, {
        id: obsId,
        censusDate: date,
        captureCensusDate: date,
        eventKey: `ev-${obsId}`,
        captureContexts: [
          {
            clinicalEpisodeId: epId,
            rut: '11.111.111-1',
            patientName: `Paciente ${epId}`,
            section: 'census',
            bedId: 'R1',
            bedName: 'R1',
          },
        ],
        evaluation: {
          clinicalEpisodeId: epId,
          source: 'Eloísa · Gestión de Camas',
          category,
          recordedAt: recordedAt || `${date}T22:00:00-05:00`,
          author: 'Enf',
          isDeleted: false,
        },
      });
      env.put(`hospitals/hanga_roa/cudyrCaptures/${capId}`, {
        id: capId,
        censusDate: date,
        receivedAt: observedAt,
        observationIds: [obsId],
        captureContexts: [],
        capture: {
          id: `run-${capId}`,
          clinicalEpisodeId: epId,
          status: 'observed',
          metadataStatus: 'complete',
          observedAt,
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
    };

    // R11-01: Intra-month 01-02/10 `reviewed_documentary_context` linking 01/10 to XLS cell 02/10
    // (row 5, C2) while 02/10 has timed 20:15 evening score (fresh OR already frozen!) MUST block 01/10!
    const env01 = createControllableHospital();
    const actor01 = { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' };
    const supReq01 = supplementRequest();
    supReq01.report.patients[0] = {
      ...supReq01.report.patients[0],
      patientName: 'Paciente R1101',
      document: '11.111.111-1',
      days: supReq01.report.patients[0].days.map(d =>
        d.sourceDate === '2026-10-02'
          ? { ...d, originalValue: 'C2', category: 'C2', state: 'category' as const }
          : { ...d, originalValue: '', category: null, state: 'blank' as const }
      ),
    };
    supReq01.file.base64 = supplementBytes(supReq01.report);
    const suppSaved01 = await saveCudyrSupplement({
      hospital: env01.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env01.hospital.firestore.runTransaction(fn),
      actor: actor01,
      data: {
        ...supReq01,
        operationId: '00000000-0000-4000-8000-000000110101',
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      },
    });
    const sup01Path = `hospitals/hanga_roa/cudyrMonthlySupplements/${suppSaved01.id}`;
    env01.put(sup01Path, {
      ...env01.docs.get(sup01Path)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    const evHash01 = createHash('sha256').update('ev-r1101').digest('hex');
    env01.put(`hospitals/hanga_roa/cudyrContextEvidence/${evHash01}`, {
      sha256: evHash01,
      base64: Buffer.from('ev-r1101').toString('base64'),
    });
    // Freeze 02/10 FIRST with 20:15 timed evening score!
    seedDay(
      env01,
      '2026-10-02',
      'ep-r1101',
      'C2',
      '2026-10-04T18:00:00.000Z',
      '2026-10-02T20:15:00-05:00'
    );
    const pre01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-10', detail: 'control' },
      nowNov
    );
    expect(pre01.days['2026-10-02'].state).toBe('conforme');
    // Now add reviewed_documentary_context on 01/10 pointing to the exact same 02/10 XLS cell!
    env01.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-10', {
      schemaVersion: 1,
      month: '2026-10',
      revision: 1,
      verification: 'reviewed_documentary_context',
      entries: [
        {
          date: '2026-10-01',
          basis: 'reviewed_report_cell',
          clinicalEpisodeId: 'ep-r1101',
          document: '11.111.111-1',
          documentType: 'RUT',
          admissionAt: '2026-09-25T08:00:00-05:00',
          dischargeAt: '2026-10-05T12:00:00-05:00',
          modality: 'hospitalizacion',
          group: 'intermedia',
          bedId: 'R1',
          bedName: 'R1',
          reportId: suppSaved01.id,
          sourceRow: 5,
          evidenceHashes: [evHash01],
          reason: 'Prueba intra-mes R11-01.',
        },
      ],
      reconstructedDays: [
        { date: '2026-10-01', reason: 'Reconstruido R11-01', evidenceHashes: [evHash01] },
      ],
      files: [],
      reviewedBy: actor01,
      updatedAt: '2026-10-06T19:20:00.000Z',
    });
    await env01.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env01.hospital, ['2026-10-01']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-10-01'],
        kind: 'verified-context',
        operationId: 'op-r1101',
        onlyMutable: false,
      });
    });
    const res01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-10', detail: 'control' },
      nowNov
    );
    expect(res01.days['2026-10-01'].state).not.toBe('conforme');
    expect(res01.days['2026-10-01'].approvable).toBe(false);
    expect(res01.days['2026-10-01'].categorized).toBe(0);
    // Clean recalc (both days together, unfrozen) MUST also block 01/10!
    const clean01 = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-10', detail: 'control' },
      nowNov
    );
    expect(clean01.days['2026-10-01'].state).not.toBe('conforme');
    expect(clean01.days['2026-10-01'].approvable).toBe(false);
    expect(clean01.days['2026-10-01'].categorized).toBe(0);

    // R11-02: Removing ONLY a discharge on 2026-09-01 (effective 2026-08-31 00:30) MUST invalidate
    // mutable 2026-08-30 (both census & documentary-reconstructed 0-eligible!) AND abort stale approval!
    const env02 = createControllableHospital();
    for (let day = 1; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      if (d === '2026-08-30') continue;
      env02.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    // 2026-08-30 has 1 patient (`ep-r1102`) in a reconstructed day (state='pending', approvable=true when discharged before cutoff!)
    env02.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1102',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r1102',
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
      schemaVersion: 1,
      month: '2026-08',
      revision: 0,
      verification: 'reviewed_documentary_context',
      entries: [],
      reconstructedDays: [
        { date: '2026-08-30', reason: 'Reconstruido R11-02', evidenceHashes: [] },
      ],
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-01T23:00:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-r1102',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R1102',
          rut: '11.111.111-1',
          time: '00:30',
          movementDate: '2026-08-31',
          clinicalEpisodeId: 'ep-r1102',
        },
      ],
      transfers: [],
      cma: [],
    });
    const init02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init02.days['2026-08-30'].eligible).toBe(0);
    expect(init02.days['2026-08-30'].approvable).toBe(true);
    const staleApprovalDays02 = Object.values(
      init02.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    // Now remove ONLY the discharge from 2026-09-01!
    env02.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-02T10:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    await expect(
      saveCudyrCensusApproval({
        hospital: env02.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env02.hospital.firestore.runTransaction(fn),
        actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-08',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000110201',
          reason: 'Aprobación obsoleta tras retiro de egreso en 01/09.',
          days: staleApprovalDays02,
        },
      })
    ).rejects.toMatchObject({ code: 'aborted' });
    const after02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(after02.days['2026-08-30'].eligible).toBe(1);
    expect(after02.days['2026-08-30'].approvable).toBe(false);

    // R11-03: Deleting an observation on 2026-09-01 that provided the discharge for 2026-08-30
    // MUST fail `detail: 'full'` (`readIncomplete: true`) AND fail `saveCudyrCensusApproval` (`data-loss`)!
    const env03 = createControllableHospital();
    for (let day = 1; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      env03.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds:
          d === '2026-08-30'
            ? {
                R1: {
                  bedId: 'R1',
                  patientName: 'Paciente R1103',
                  rut: '11.111.111-1',
                  documentType: 'RUT',
                  clinicalEpisodeId: 'ep-r1103',
                  bedMode: 'Cama',
                  admissionDate: '2026-08-25',
                  admissionTime: '08:00',
                },
              }
            : {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    env03.put('hospitals/hanga_roa/cudyrHistory/obs-r1103-0901', {
      id: 'obs-r1103-0901',
      censusDate: '2026-09-01',
      captureCensusDate: '2026-09-01',
      eventKey: 'ev-r1103-0901',
      captureContexts: [
        {
          clinicalEpisodeId: 'ep-r1103',
          rut: '11.111.111-1',
          patientName: 'Paciente R1103',
          section: 'discharges',
          bedId: 'R1',
          movementId: 'mov-r1103',
          movementDate: '2026-08-31',
          movementTime: '00:30',
        },
      ],
      evaluation: {
        clinicalEpisodeId: 'ep-r1103',
        source: 'Eloísa · Gestión de Camas',
        category: 'C2',
        recordedAt: '2026-09-01T21:00:00-05:00',
        author: 'Enf',
        isDeleted: false,
      },
    });
    const init03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init03.days['2026-08-30'].eligible).toBe(0);
    expect(init03.days['2026-08-30'].state).toBe('conforme');
    const approvalDays03 = Object.values(
      init03.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    // Delete the determinant 2026-09-01 observation!
    env03.del('hospitals/hanga_roa/cudyrHistory/obs-r1103-0901');
    const full03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(full03.readIncomplete).toBe(true);
    await expect(
      saveCudyrCensusApproval({
        hospital: env03.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env03.hospital.firestore.runTransaction(fn),
        actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-08',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000110301',
          reason: 'Intento de cierre tras borrado de observación 01/09.',
          days: approvalDays03,
        },
      })
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R11-04 & R11-13: Blank observationId in capture (`['obs-valid', '']`) AND capture with
    // `censusDate < date` + missing obs MUST BOTH block `conforme` and approval!
    const env04 = createControllableHospital();
    seedDay(env04, '2026-08-31', 'ep-r1104', 'C2', '2026-09-02T18:00:00.000Z');
    env04.del('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1104-2026-08-31');
    env04.put('hospitals/hanga_roa/cudyrCaptures/cap-r1104-blank', {
      id: 'cap-r1104-blank',
      censusDate: '2026-09-02',
      receivedAt: '2026-09-02T18:00:00.000Z',
      observationIds: ['obs-ep-r1104-2026-08-31', ''],
      captureContexts: [],
      capture: {
        id: 'run-r1104-blank',
        clinicalEpisodeId: 'ep-r1104',
        status: 'observed',
        metadataStatus: 'complete',
        observedAt: '2026-09-02T18:00:00.000Z',
        part: 0,
        totalParts: 1,
        totalEvaluations: 2,
      },
    });
    const res04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(res04.days['2026-08-31'].state).not.toBe('conforme');
    expect(res04.days['2026-08-31'].approvable).toBe(false);

    const env13 = createControllableHospital();
    seedDay(env13, '2026-08-31', 'ep-r1113', 'C2', '2026-09-02T18:00:00.000Z');
    env13.del('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1113-2026-08-31');
    env13.put('hospitals/hanga_roa/cudyrCaptures/cap-r1113-earlier', {
      id: 'cap-r1113-earlier',
      censusDate: '2026-08-30',
      receivedAt: '2026-09-02T18:00:00.000Z',
      observationIds: ['obs-ep-r1113-2026-08-31', 'obs-r1113-missing'],
      captureContexts: [],
      capture: {
        id: 'run-r1113-earlier',
        clinicalEpisodeId: 'ep-r1113',
        status: 'observed',
        metadataStatus: 'complete',
        observedAt: '2026-09-02T18:00:00.000Z',
        part: 0,
        totalParts: 1,
        totalEvaluations: 2,
      },
    });
    const res13 = await readMonthProjection(
      env13.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(res13.days['2026-08-31'].state).not.toBe('conforme');
    expect(res13.days['2026-08-31'].approvable).toBe(false);

    // R11-05, R11-06 & R11-14: Discharge audit integrity (post-mat contradictory audit, duplicate docId
    // with same `data.id` before mat, and marker `operation` drift in control & full)!
    const env05 = createControllableHospital();
    for (let day = 1; day <= 30; day += 1) {
      const d = `2026-09-${String(day).padStart(2, '0')}`;
      if (d === '2026-09-01') {
        seedDay(env05, d, 'ep-r1105', 'C2', '2026-09-04T18:00:00.000Z');
      } else {
        env05.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
          date: d,
          lastUpdated: `${d}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
    }
    await saveDischargeCorrection({
      hospital: env05.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env05.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: 'ep-r1105',
        authorityDate: '2026-09-01',
        actualDischarge: { date: '2026-09-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Alta real verificada para R11-05/06/14.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000110501',
      },
    });
    const init05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(init05.days['2026-09-01'].state).toBe('conforme');
    const approvalDays05 = Object.values(
      init05.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    const origAuditPath05 = [...env05.docs.keys()].find(k => k.includes('/cudyrDischargeAudit/'))!;
    const origAudit05 = env05.docs.get(origAuditPath05)!.data;
    // R11-05: Insert contradictory rev-1 audit AFTER materialization!
    env05.put('hospitals/hanga_roa/cudyrDischargeAudit/contradictory-rev1', {
      ...origAudit05,
      id: 'contradictory-rev1',
      operationId: '00000000-0000-4000-8000-000000110599',
      actualDischarge: { date: '2026-09-01', time: '00:10', timeZone: 'Pacific/Easter' },
    });
    const full05 = await readMonthProjection(
      env05.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full05.readIncomplete).toBe(true);
    await expect(
      saveCudyrCensusApproval({
        hospital: env05.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env05.hospital.firestore.runTransaction(fn),
        actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-09',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000110502',
          reason: 'Intento de cierre con auditoría contradictoria R11-05.',
          days: approvalDays05,
        },
      })
    ).rejects.toMatchObject({ code: 'data-loss' });
    env05.del('hospitals/hanga_roa/cudyrDischargeAudit/contradictory-rev1');

    // R11-06: Insert duplicate doc under `0000-duplicate` keeping SAME internal `id` BEFORE materialization!
    const env06 = env05.cloneCleanSources();
    env06.put('hospitals/hanga_roa/cudyrDischargeAudit/0000-duplicate', {
      ...origAudit05,
      actualDischarge: { date: '2026-09-01', time: '00:10', timeZone: 'Pacific/Easter' },
    });
    const ctrl06 = await readMonthProjection(
      env06.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(ctrl06.days['2026-09-01'].state).not.toBe('conforme');
    expect(ctrl06.days['2026-09-01'].approvable).toBe(false);

    // R11-14: Changing ONLY `cudyrArchiveVersions/discharge-{key}.operation` to `'other-op'` MUST block `control` too!
    const env14 = env05.cloneCleanSources();
    const markerPath14 = [...env14.docs.keys()].find(k =>
      k.includes('/cudyrArchiveVersions/discharge-')
    )!;
    env14.put(markerPath14, { ...env14.docs.get(markerPath14)!.data, operation: 'other-op' });
    const ctrl14 = await readMonthProjection(
      env14.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(ctrl14.days['2026-09-01'].state).not.toBe('conforme');
    expect(ctrl14.days['2026-09-01'].approvable).toBe(false);

    // R11-07 & R11-08: Deleting ONLY `official.version`, swapping 01/09 for a different valid revision,
    // OR tampering `index.days['2026-09-01']` counts to 7/8 after approval MUST ALL fail closed!
    const env07 = createControllableHospital();
    seedDay(env07, '2026-09-01', 'ep-r1107', 'C2', '2026-09-04T18:00:00.000Z');
    for (let day = 2; day <= 30; day += 1) {
      const d = `2026-09-${String(day).padStart(2, '0')}`;
      env07.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const init07 = await readMonthProjection(
      env07.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const approvalDays07 = Object.values(
      init07.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    await saveCudyrCensusApproval({
      hospital: env07.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env07.hospital.firestore.runTransaction(fn),
      actor: { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' },
      data: {
        schemaVersion: 1,
        action: 'approve_census',
        confirmed: true,
        policyVersion: 3,
        month: '2026-09',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000110701',
        reason: 'Cierre oficial válido para R11-07 y R11-08.',
        days: approvalDays07,
      },
    });
    const idx07Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
    const savedIdx07 = env07.docs.get(idx07Path)!.data as {
      official: Record<string, unknown>;
      days: Record<string, Record<string, unknown>>;
    };
    const revAuditKey07 = [...env07.docs.keys()].find(k =>
      k.includes('/cudyrVerifiedContexts/2026-09/revisions/')
    )!;
    const savedAudit07 = env07.docs.get(revAuditKey07)!.data;

    // R11-07: Delete ONLY `official.version` + replace audit doc with `{}` -> `full` MUST be incomplete & NOT official!
    const noVerOfficial = { ...savedIdx07.official };
    delete noVerOfficial.version;
    env07.put(idx07Path, { ...savedIdx07, official: noVerOfficial });
    env07.put(revAuditKey07, {});
    const full07 = await readMonthProjection(
      env07.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full07.readIncomplete).toBe(true);
    expect(full07.official).toBeUndefined();
    const ind07 = await readIndicatorSummary(env07.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind07.months['2026-09'].quality).not.toBe('Oficial');
    env07.put(revAuditKey07, savedAudit07);
    env07.put(idx07Path, savedIdx07 as unknown as Record<string, unknown>);

    // R11-08a: Swap 01/09 index + revision for a DIFFERENT valid empty-day pair for 01/09!
    const altPayload08 = {
      rows: [],
      coverage: { date: '2026-09-01', state: 'disponible', lastSyncedAt: '', runId: '' },
      archive: { date: '2026-09-01', state: 'complete', reason: 'OK' },
      issues: [],
      exclusions: [],
      evidence: {
        observations: [],
        captureIds: [],
        captureDigests: [],
        correctionAuditIds: [],
        supplementIds: [],
        censusSourceIds: [],
      },
      context: { neonatalContexts: {} },
    };
    const altFp08 = await engine.cudyrDayV3Fingerprint({ date: '2026-09-01', ...altPayload08 });
    const altDigest08 = await engine.cudyrDayClientContentDigest({
      date: '2026-09-01',
      ...altPayload08,
    });
    env07.put('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r9', {
      schemaVersion: 1,
      policyVersion: 3,
      month: '2026-09',
      date: '2026-09-01',
      revision: 9,
      fingerprint: altFp08,
      materializedAt: nowOct.toISOString(),
      encoding: 'gzip-json',
      payload: gzipSync(Buffer.from(JSON.stringify(altPayload08), 'utf8')),
    });
    const {
      daySummaryDigest: computeSummaryDigest11,
    } = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');
    const swappedDay08 = {
      ...savedIdx07.days['2026-09-01'],
      revision: 9,
      fingerprint: altFp08,
      contentDigest: altDigest08,
      eligible: 0,
      categorized: 0,
    };
    env07.put(idx07Path, {
      ...savedIdx07,
      days: {
        ...savedIdx07.days,
        '2026-09-01': {
          ...swappedDay08,
          summaryDigest: computeSummaryDigest11('2026-09', '2026-09-01', swappedDay08),
        },
      },
    } as unknown as Record<string, unknown>);
    const full08a = await readMonthProjection(
      env07.hospital,
      { month: '2026-09', detail: 'full' },
      nowOct
    );
    expect(full08a.readIncomplete).toBe(true);
    expect(full08a.official).toBeUndefined();
    const ind08a = await readIndicatorSummary(env07.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind08a.months['2026-09'].quality).not.toBe('Oficial');

    // R11-08b: Restore real revision & tamper ONLY index counters (`eligible: 8, categorized: 7`)
    // even with a recomputed `summaryDigest`, verifying the deeper `verifyIndexOfficialAudit`
    // and full-read payload integrity layers (unrecomputed tampering is covered by R25-02).
    const tamperedDay08b = { ...savedIdx07.days['2026-09-01'], eligible: 8, categorized: 7 };
    env07.put(idx07Path, {
      ...savedIdx07,
      days: {
        ...savedIdx07.days,
        '2026-09-01': {
          ...tamperedDay08b,
          summaryDigest: computeSummaryDigest11('2026-09', '2026-09-01', tamperedDay08b),
        },
      },
    } as unknown as Record<string, unknown>);
    const ind08b = await readIndicatorSummary(env07.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind08b.months['2026-09'].quality).not.toBe('Oficial');
    expect(ind08b.months['2026-09'].categorized).not.toBe(7);
    await expect(
      readMonthProjection(env07.hospital, { month: '2026-09', detail: 'full' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R11-12: Pass B newly discovered episode with valid capture + observation on 2026-09-02
    // MUST hydrate `allCaptureObsById` cleanly without a false missing-observation issue!
    const env12 = createControllableHospital();
    const ep12Shared = 'ep-r1112-shared';
    const ep12New = 'ep-r1112-new';
    env12.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-08-29T23:00:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Otro 29',
          rut: '99.999.999-9',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r1112-other',
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env12.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
      date: '2026-08-30',
      lastUpdated: '2026-08-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Shared 12',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: ep12Shared,
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env12.put('hospitals/hanga_roa/cudyrHistory/obs-r1112-0902', {
      id: 'obs-r1112-0902',
      censusDate: '2026-09-02',
      captureCensusDate: '2026-09-02',
      eventKey: 'ev-r1112-0902',
      captureContexts: [
        {
          clinicalEpisodeId: ep12New,
          rut: '77.777.777-7',
          patientName: 'Nuevo 12',
          section: 'census',
          bedId: 'R4',
          bedName: 'R4',
        },
      ],
      evaluation: {
        clinicalEpisodeId: ep12New,
        source: 'Eloísa · Gestión de Camas',
        category: 'C2',
        recordedAt: '2026-08-30T22:00:00-05:00',
        author: 'Enf',
        isDeleted: false,
      },
    });
    env12.put('hospitals/hanga_roa/cudyrCaptures/cap-r1112-0902', {
      id: 'cap-r1112-0902',
      censusDate: '2026-09-02',
      receivedAt: '2026-09-02T18:00:00.000Z',
      observationIds: ['obs-r1112-0902'],
      captureContexts: [],
      capture: {
        id: 'run-r1112-0902',
        clinicalEpisodeId: ep12New,
        status: 'observed',
        metadataStatus: 'complete',
        observedAt: '2026-09-02T18:00:00.000Z',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    await readMonthProjection(env12.hospital, { month: '2026-08', detail: 'control' }, nowSep);
    env12.put('hospitals/hanga_roa/dailyRecords/2026-08-29', {
      date: '2026-08-29',
      lastUpdated: '2026-09-02T20:00:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Otro 29',
          rut: '99.999.999-9',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r1112-other',
          bedMode: 'Cama',
          admissionDate: '2026-08-25',
          admissionTime: '08:00',
        },
      },
      discharges: [
        {
          id: 'dis-r1112-29',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Shared 12',
          rut: '22.222.222-2',
          time: '14:00',
          movementDate: '2026-08-29',
          clinicalEpisodeId: ep12Shared,
        },
      ],
      transfers: [],
      cma: [],
    });
    let d30Reads12 = 0;
    const origGetAll12 = env12.hospital.firestore.getAll;
    env12.hospital.firestore.getAll = async (...args: unknown[]) => {
      const last = args[args.length - 1];
      const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
      if (
        !isFieldMask &&
        args.some(r => (r as { path?: string })?.path?.endsWith('/dailyRecords/2026-08-30'))
      ) {
        d30Reads12 += 1;
        if (d30Reads12 === 2) {
          env12.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
            date: '2026-08-30',
            lastUpdated: '2026-09-02T20:05:00.000Z',
            beds: {
              R1: {
                bedId: 'R1',
                patientName: 'Shared 12',
                rut: '22.222.222-2',
                documentType: 'RUT',
                clinicalEpisodeId: ep12Shared,
                bedMode: 'Cama',
                admissionDate: '2026-08-25',
                admissionTime: '08:00',
              },
              R4: {
                bedId: 'R4',
                patientName: 'Nuevo 12',
                rut: '77.777.777-7',
                documentType: 'RUT',
                clinicalEpisodeId: ep12New,
                bedMode: 'Cama',
                admissionDate: '2026-08-25',
                admissionTime: '08:00',
              },
            },
            discharges: [],
            transfers: [],
            cma: [],
          });
        }
      }
      return origGetAll12(...args);
    };
    const inc12 = await readMonthProjection(
      env12.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    const d30Changed12 = inc12.changedDays.find((d: { date: string }) => d.date === '2026-08-30');
    expect(d30Changed12?.issues || []).toEqual([]);

    // R11-15: Exclusion without `date` (even with recalculated fingerprint!) MUST fail `data-loss`!
    const env15 = createControllableHospital();
    seedDay(env15, '2026-09-01', 'ep-r1115', 'C2', '2026-09-04T18:00:00.000Z');
    const init15 = await readMonthProjection(
      env15.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const rev15Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init15.days['2026-09-01'].revision}`;
    const rev15Doc = env15.docs.get(rev15Path)!.data as { payload: Buffer };
    const unpacked15 = JSON.parse(gunzipSync(rev15Doc.payload).toString('utf8'));
    unpacked15.exclusions = [{ id: 'excl-no-date', reason: 'Sin fecha' }];
    const fp15 = await engine.cudyrDayV3Fingerprint({ date: '2026-09-01', ...unpacked15 });
    env15.put(rev15Path, {
      ...rev15Doc,
      fingerprint: fp15,
      payload: gzipSync(Buffer.from(JSON.stringify(unpacked15), 'utf8')),
    });
    const idx15Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
    const idx15 = env15.docs.get(idx15Path)!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    idx15.days['2026-09-01'].fingerprint = fp15;
    env15.put(idx15Path, idx15 as unknown as Record<string, unknown>);
    await expect(
      readMonthProjection(env15.hospital, { month: '2026-09', detail: 'full' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R11-19: Deleting a `conforme` day's revision doc via `setBeforeNextTx` right before publish tx
    // MUST fail `data-loss` immediately on the VERY FIRST read!
    const env19 = createControllableHospital();
    seedDay(env19, '2026-09-01', 'ep-r1119', 'C2', '2026-09-04T18:00:00.000Z');
    const init19 = await readMonthProjection(
      env19.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(init19.days['2026-09-01'].state).toBe('conforme');
    await env19.hospital.firestore.runTransaction(async (tx: unknown) => {
      const mMap = await readMonthIndicesForDatesInTx(tx, env19.hospital, ['2026-09-01']);
      applyDirtyMarksToMonthsInTx(tx, mMap, {
        dates: ['2026-09-01'],
        kind: 'manual',
        operationId: 'op-r1119',
        onlyMutable: false,
      });
    });
    const rev19Path = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init19.days['2026-09-01'].revision}`;
    env19.setBeforeNextTx(async () => {
      env19.del(rev19Path);
    });
    await expect(
      readMonthProjection(env19.hospital, { month: '2026-09', detail: 'control' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });
  });

  it('closes all Round 12 server & engine invariants (R12-01..R12-08, R12-15..R12-17, R12-19)', async () => {
    const nowSep = new Date('2026-09-05T18:00:00.000Z');
    const nowOct = new Date('2026-10-06T18:00:00.000Z');
    const nowNov = new Date('2026-11-05T18:00:00.000Z');
    const actor = { uid: 'admin-1', email: 'a@example.com', name: 'Admin', role: 'admin' };

    const seedDay = (
      env: ReturnType<typeof createControllableHospital>,
      date: string,
      epId: string,
      category: string,
      observedAt: string,
      recordedAt?: string
    ) => {
      const obsId = `obs-${epId}-${date}`;
      const capId = `cap-${epId}-${date}`;
      env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
        date,
        lastUpdated: `${date}T23:00:00.000Z`,
        beds: {
          R1: {
            bedId: 'R1',
            patientName: `Paciente ${epId}`,
            rut: '11.111.111-1',
            documentType: 'RUT',
            clinicalEpisodeId: epId,
            bedMode: 'Cama',
            admissionDate: '2026-07-01',
            admissionTime: '08:00',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env.put(`hospitals/hanga_roa/cudyrHistory/${obsId}`, {
        id: obsId,
        censusDate: date,
        captureCensusDate: date,
        eventKey: `ev-${obsId}`,
        captureContexts: [
          {
            clinicalEpisodeId: epId,
            rut: '11.111.111-1',
            patientName: `Paciente ${epId}`,
            section: 'census',
            bedId: 'R1',
            bedName: 'R1',
          },
        ],
        evaluation: {
          clinicalEpisodeId: epId,
          source: 'Eloísa · Gestión de Camas',
          category,
          recordedAt: recordedAt || `${date}T22:00:00-05:00`,
          author: 'Enf',
          isDeleted: false,
        },
      });
      env.put(`hospitals/hanga_roa/cudyrCaptures/${capId}`, {
        id: capId,
        censusDate: date,
        receivedAt: observedAt,
        observationIds: [obsId],
        captureContexts: [],
        capture: {
          id: `run-${capId}`,
          clinicalEpisodeId: epId,
          status: 'observed',
          metadataStatus: 'complete',
          observedAt,
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
    };

    // R12-01: Late capture without `sourcePlacements`, carrying retroactive discharge in `captureContexts`
    // MUST mark prior month dirty AND bump `monthGuard_{prevMonth}` (even during first materialization)!
    const env01 = createControllableHospital();
    for (let day = 1; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      env01.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds:
          d === '2026-08-30'
            ? {
                R1: {
                  bedId: 'R1',
                  patientName: 'Paciente R1201',
                  rut: '11.111.111-1',
                  documentType: 'RUT',
                  clinicalEpisodeId: 'ep-r1201',
                  bedMode: 'Cama',
                  admissionDate: '2026-08-25',
                  admissionTime: '08:00',
                },
              }
            : {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const policy01 = {
      schemaVersion: 2,
      mode: 'preview',
      clinicalBatchMode: 'enforced',
      revision: 1,
    };
    env01.put('hospitals/hanga_roa/settings/rayenImportPolicy', policy01);
    env01.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
      date: '2026-09-02',
      lastUpdated: '2026-09-02T23:00:00.000Z',
      rayenSync: { runId: 'run-r1201-late', at: '2026-09-02T20:00:00.000Z', status: 'applied' },
      rayenSyncHistory: [
        { id: 'run-r1201-late', sourceDate: '2026-09-02', status: 'applied', policy: policy01 },
      ],
      beds: {},
      discharges: [
        {
          id: 'dis-r1201',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R1201',
          rut: '11.111.111-1',
          time: '00:20',
          movementDate: '2026-08-31',
          clinicalEpisodeId: 'ep-r1201',
        },
      ],
      transfers: [],
      cma: [],
    });
    const init01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init01.days['2026-08-30'].eligible).toBe(1);
    const fns01 = createCudyrHistoryFunctions({
      firestore: env01.hospital.firestore,
      resolveRoleForEmail: async () => 'nurse_hospital',
      hasCallableClinicalAccess: async () => true,
    });
    await fns01.archiveCudyrHistorySantiago.run({
      data: {
        schemaVersion: 1,
        authorityDate: '2026-09-02',
        runId: 'run-r1201-late',
        evaluations: [],
        capture: {
          id: 'cap-r1201-late-0001',
          clinicalEpisodeId: 'ep-r1201',
          sourceRunId: 'run-r1201-late',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-02T20:00:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 0,
        },
      },
      auth: { uid: 'u1', token: { email: 'n@example.com', role: 'nurse_hospital' } },
    });
    const after01 = await readMonthProjection(
      env01.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    const clean01 = await readMonthProjection(
      env01.cloneCleanSources().hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(after01.days['2026-08-30'].eligible).toBe(0);
    expect(clean01.days['2026-08-30'].eligible).toBe(0);

    // R12-02: Dawn observation on D+1 (`02/10 01:00` with `censusDate: 2026-10-01`) MUST NOT prevent
    // projecting `dailyRecords/2026-10-01`'s `20:15` evening score so `2026-09-30` cannot claim XLS `01/10`!
    const env02 = createControllableHospital();
    const supReq02 = supplementRequest();
    supReq02.report.patients[0] = {
      ...supReq02.report.patients[0],
      patientName: 'Paciente R1202',
      document: '11.111.111-1',
      days: supReq02.report.patients[0].days.map(d =>
        d.sourceDate === '2026-10-01'
          ? { ...d, originalValue: 'C2', category: 'C2', state: 'category' as const }
          : { ...d, originalValue: '', category: null, state: 'blank' as const }
      ),
    };
    supReq02.file.base64 = supplementBytes(supReq02.report);
    const savedSup02 = await saveCudyrSupplement({
      hospital: env02.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env02.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        ...supReq02,
        operationId: '00000000-0000-4000-8000-000000120201',
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      },
    });
    env02.put(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`, {
      ...env02.docs.get(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup02.id}`)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-09-30', {
      date: '2026-09-30',
      lastUpdated: '2026-09-30T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1202',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r1202',
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    env02.put('hospitals/hanga_roa/dailyRecords/2026-10-01', {
      date: '2026-10-01',
      lastUpdated: '2026-10-01T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente R1202',
          rut: '11.111.111-1',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r1202',
          bedMode: 'Cama',
          admissionDate: '2026-09-25',
          admissionTime: '08:00',
          evaluationScores: {
            cudyr: {
              category: 'C2',
              source: 'Eloísa · Gestión de Camas',
              recordedAt: '2026-10-01T20:15:00-05:00',
              recordedDate: '2026-10-01',
              author: 'Enf',
            },
          },
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    // Dawn observation on censusDate 2026-10-01 (`2026-10-02T01:00` -> appDate = 2026-10-02, NOT 2026-10-01!)
    env02.put('hospitals/hanga_roa/cudyrHistory/obs-r1202-dawn', {
      id: 'obs-r1202-dawn',
      censusDate: '2026-10-01',
      captureCensusDate: '2026-10-02',
      eventKey: 'ev-r1202-dawn',
      captureContexts: [],
      evaluation: {
        clinicalEpisodeId: 'ep-r1202',
        source: 'Eloísa · Gestión de Camas',
        category: 'D1',
        recordedAt: '2026-10-02T01:00:00-05:00',
        author: 'Enf',
        isDeleted: false,
      },
    });
    const sep02 = await readMonthProjection(
      env02.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(sep02.days['2026-09-30'].categorized).toBe(0);

    // R12-03: Legacy v3 index missing `episodeSourceStamps['2026-09-01']` MUST refresh & abort stale approval!
    const env03 = createControllableHospital();
    for (let day = 1; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      env03.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds:
          d === '2026-08-30'
            ? {
                R1: {
                  bedId: 'R1',
                  patientName: 'Paciente R1203',
                  rut: '11.111.111-1',
                  documentType: 'RUT',
                  clinicalEpisodeId: 'ep-r1203',
                  bedMode: 'Cama',
                  admissionDate: '2026-08-25',
                  admissionTime: '08:00',
                },
              }
            : {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    env03.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
      schemaVersion: 1,
      month: '2026-08',
      revision: 0,
      verification: 'reviewed_documentary_context',
      entries: [],
      reconstructedDays: [
        { date: '2026-08-30', reason: 'Reconstruido R12-03', evidenceHashes: [] },
      ],
    });
    env03.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-01T23:00:00.000Z',
      beds: {},
      discharges: [
        {
          id: 'dis-r1203',
          bedId: 'R1',
          bedName: 'R1',
          patientName: 'Paciente R1203',
          rut: '11.111.111-1',
          time: '00:20',
          movementDate: '2026-08-31',
          clinicalEpisodeId: 'ep-r1203',
        },
      ],
      transfers: [],
      cma: [],
    });
    const init03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    const approvalDays03 = Object.values(
      init03.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    // Simulate legacy v3 index without `episodeSourceStamps['2026-09-01']` & remove boundary discharge!
    const idx03Path = 'hospitals/hanga_roa/cudyrMonths/2026-08';
    const idx03 = env03.docs.get(idx03Path)!.data as {
      days: Record<string, Record<string, unknown>>;
    };
    delete idx03.days['2026-08-30'].episodeSourceStamps;
    env03.put(idx03Path, idx03 as unknown as Record<string, unknown>);
    env03.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
      date: '2026-09-01',
      lastUpdated: '2026-09-02T10:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    await expect(
      saveCudyrCensusApproval({
        hospital: env03.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env03.hospital.firestore.runTransaction(fn),
        actor,
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          policyVersion: 3,
          month: '2026-08',
          expectedRevision: 0,
          operationId: '00000000-0000-4000-8000-000000120301',
          reason: 'Aprobación obsoleta sin sello 01/09.',
          days: approvalDays03,
        },
      })
    ).rejects.toMatchObject({ code: 'aborted' });
    const after03 = await readMonthProjection(
      env03.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(after03.days['2026-08-30'].eligible).toBe(1);

    // R12-04: Determinant observation WITHOUT internal `id` field MUST still bind via Firestore doc.id!
    const env04 = createControllableHospital();
    for (let day = 1; day <= 31; day += 1) {
      const d = `2026-08-${String(day).padStart(2, '0')}`;
      env04.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds:
          d === '2026-08-30'
            ? {
                R1: {
                  bedId: 'R1',
                  patientName: 'Paciente R1204',
                  rut: '11.111.111-1',
                  documentType: 'RUT',
                  clinicalEpisodeId: 'ep-r1204',
                  bedMode: 'Cama',
                  admissionDate: '2026-08-25',
                  admissionTime: '08:00',
                },
              }
            : {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    env04.put('hospitals/hanga_roa/cudyrHistory/obs-r1204-noid', {
      censusDate: '2026-09-01',
      captureCensusDate: '2026-09-01',
      eventKey: 'ev-r1204',
      captureContexts: [
        {
          clinicalEpisodeId: 'ep-r1204',
          rut: '11.111.111-1',
          patientName: 'Paciente R1204',
          section: 'discharges',
          bedId: 'R1',
          movementId: 'mov-r1204',
          movementDate: '2026-08-31',
          movementTime: '00:25',
        },
      ],
      evaluation: {
        clinicalEpisodeId: 'ep-r1204',
        source: 'Eloísa · Gestión de Camas',
        category: 'C2',
        recordedAt: '2026-09-01T21:00:00-05:00',
        author: 'Enf',
        isDeleted: false,
      },
    });
    const init04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(init04.days['2026-08-30'].eligible).toBe(0);
    env04.del('hospitals/hanga_roa/cudyrHistory/obs-r1204-noid');
    const full04 = await readMonthProjection(
      env04.hospital,
      { month: '2026-08', detail: 'full' },
      nowSep
    );
    expect(full04.readIncomplete).toBe(true);

    // R12-05: Duplicate obs IDs in 1-part capture (`['obs1', 'obs1']`) & multi-part contradictory
    // `totalEvaluations` MUST BOTH fail `conforme` and approval!
    const env05a = createControllableHospital();
    seedDay(env05a, '2026-08-31', 'ep-r1205a', 'C2', '2026-09-02T18:00:00.000Z');
    env05a.put('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1205a-2026-08-31', {
      id: 'cap-ep-r1205a-2026-08-31',
      censusDate: '2026-08-31',
      receivedAt: '2026-09-02T18:00:00.000Z',
      observationIds: ['obs-ep-r1205a-2026-08-31', 'obs-ep-r1205a-2026-08-31'],
      captureContexts: [],
      capture: {
        id: 'run-r1205a',
        clinicalEpisodeId: 'ep-r1205a',
        status: 'observed',
        metadataStatus: 'complete',
        observedAt: '2026-09-02T18:00:00.000Z',
        part: 0,
        totalParts: 1,
        totalEvaluations: 1,
      },
    });
    const res05a = await readMonthProjection(
      env05a.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(res05a.days['2026-08-31'].state).not.toBe('conforme');
    expect(res05a.days['2026-08-31'].approvable).toBe(false);

    const env05b = createControllableHospital();
    seedDay(env05b, '2026-08-31', 'ep-r1205b', 'C2', '2026-09-02T18:00:00.000Z');
    env05b.del('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1205b-2026-08-31');
    env05b.put('hospitals/hanga_roa/cudyrCaptures/cap-r1205b-p0', {
      id: 'cap-r1205b-p0',
      censusDate: '2026-08-31',
      receivedAt: '2026-09-02T18:00:00.000Z',
      observationIds: ['obs-ep-r1205b-2026-08-31'],
      captureContexts: [],
      capture: {
        id: 'run-r1205b',
        clinicalEpisodeId: 'ep-r1205b',
        status: 'observed',
        metadataStatus: 'complete',
        observedAt: '2026-09-02T18:00:00.000Z',
        part: 0,
        totalParts: 2,
        totalEvaluations: 2,
      },
    });
    env05b.put('hospitals/hanga_roa/cudyrCaptures/cap-r1205b-p1', {
      id: 'cap-r1205b-p1',
      censusDate: '2026-08-31',
      receivedAt: '2026-09-02T18:00:00.000Z',
      observationIds: [],
      captureContexts: [],
      capture: {
        id: 'run-r1205b',
        clinicalEpisodeId: 'ep-r1205b',
        status: 'observed',
        metadataStatus: 'complete',
        observedAt: '2026-09-02T18:00:00.000Z',
        part: 1,
        totalParts: 2,
        totalEvaluations: 1,
      },
    });
    const res05b = await readMonthProjection(
      env05b.hospital,
      { month: '2026-08', detail: 'control' },
      nowSep
    );
    expect(res05b.days['2026-08-31'].state).not.toBe('conforme');
    expect(res05b.days['2026-08-31'].approvable).toBe(false);

    // R12-06 & R12-15: Correction with string `revision: "1"` (no audit!) AND deleted/altered discharge
    // marker MUST BOTH block `conforme` and approval!
    const env06 = createControllableHospital();
    seedDay(env06, '2026-09-01', 'ep-r1206', 'C2', '2026-09-04T18:00:00.000Z');
    env06.put(`hospitals/hanga_roa/cudyrDischargeCorrections/${dischargeKey('ep-r1206')}`, {
      clinicalEpisodeId: 'ep-r1206',
      revision: '1',
      operationId: '00000000-0000-4000-8000-000000120601',
      actualDischarge: { date: '2026-09-01', time: '00:15', timeZone: 'Pacific/Easter' },
      reason: 'Revisión tipo string.',
    });
    const res06 = await readMonthProjection(
      env06.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(res06.days['2026-09-01'].state).not.toBe('conforme');
    expect(res06.days['2026-09-01'].approvable).toBe(false);

    const env15 = createControllableHospital();
    seedDay(env15, '2026-09-01', 'ep-r1215', 'C2', '2026-09-04T18:00:00.000Z');
    await saveDischargeCorrection({
      hospital: env15.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env15.hospital.firestore.runTransaction(fn),
      actor: { uid: 'u1', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
      data: {
        kind: 'correct-discharge',
        schemaVersion: 1,
        confirmed: true,
        clinicalEpisodeId: 'ep-r1215',
        authorityDate: '2026-09-01',
        actualDischarge: { date: '2026-09-02', time: '14:00', timeZone: 'Pacific/Easter' },
        reason: 'Alta real para probar borrado de marcador R12-15.',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000121501',
      },
    });
    const marker15 = [...env15.docs.keys()].find(k =>
      k.includes('/cudyrArchiveVersions/discharge-')
    )!;
    env15.del(marker15);
    const res15 = await readMonthProjection(
      env15.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(res15.days['2026-09-01'].state).not.toBe('conforme');
    expect(res15.days['2026-09-01'].approvable).toBe(false);

    // R12-07, R12-08 & R12-16: Deleting/truncating official audit doc MUST degrade `control` AND
    // `unchanged` (not just `full`!); legacy v3 approval doc without `dayTotals` or mismatched
    // reason/approvedBy/day.approved MUST fail indicator & projection!
    const env07 = createControllableHospital();
    seedDay(env07, '2026-09-01', 'ep-r1207', 'C2', '2026-09-04T18:00:00.000Z');
    for (let day = 2; day <= 30; day += 1) {
      const d = `2026-09-${String(day).padStart(2, '0')}`;
      env07.put(`hospitals/hanga_roa/dailyRecords/${d}`, {
        date: d,
        lastUpdated: `${d}T23:00:00.000Z`,
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
    }
    const init07 = await readMonthProjection(
      env07.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    const approvalDays07 = Object.values(
      init07.days as Record<string, { date: string; revision: number; fingerprint: string }>
    )
      .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
      .sort((a, b) => a.date.localeCompare(b.date));
    await saveCudyrCensusApproval({
      hospital: env07.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env07.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        schemaVersion: 1,
        action: 'approve_census',
        confirmed: true,
        policyVersion: 3,
        month: '2026-09',
        expectedRevision: 0,
        operationId: '00000000-0000-4000-8000-000000120701',
        reason: 'Cierre oficial válido R12-07/08/16.',
        days: approvalDays07,
      },
    });
    const approvedCtrl07 = await readMonthProjection(
      env07.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(approvedCtrl07.official?.version).toBeTruthy();
    const knownDays07 = Object.fromEntries(
      Object.values(approvedCtrl07.days as Record<string, { date: string; revision: number }>).map(
        d => [d.date, d.revision]
      )
    );
    const auditKey07 = [...env07.docs.keys()].find(k =>
      k.includes('/cudyrVerifiedContexts/2026-09/revisions/')
    )!;
    const savedAudit07 = env07.docs.get(auditKey07)!.data as {
      review: { censusApproval: Record<string, unknown> };
    };
    const idx07Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
    const savedIdx07 = env07.docs.get(idx07Path)!.data as {
      official: Record<string, unknown>;
      days: Record<string, Record<string, unknown>>;
    };
    // R12-07: Delete official audit doc -> BOTH `control` AND `unchanged` request MUST omit official & mark readIncomplete!
    env07.del(auditKey07);
    const ctrlUnch07 = await readMonthProjection(
      env07.hospital,
      {
        month: '2026-09',
        detail: 'control',
        knownRevision: approvedCtrl07.revision,
        knownDays: knownDays07,
      },
      nowOct
    );
    expect(ctrlUnch07.state).not.toBe('unchanged');
    expect(ctrlUnch07.official).toBeUndefined();
    expect(ctrlUnch07.readIncomplete).toBe(true);
    expect(ctrlUnch07.days['2026-09-01'].approved).toBeUndefined();

    // R12-08: Legacy v3 approval audit doc WITHOUT `dayTotals` MUST NOT pass as Oficial!
    const noTotalsAudit = JSON.parse(JSON.stringify(savedAudit07));
    delete noTotalsAudit.review.censusApproval.dayTotals;
    const { canonicalDigest } = require('../../../functions/lib/cudyr/cudyrSupplementContract.js');
    const {
      daySummaryDigest: computeSummaryDigest12,
    } = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');
    const legacyVer08 = canonicalDigest({
      policyVersion: 3,
      month: '2026-09',
      days: approvalDays07,
    });
    env07.put(auditKey07, noTotalsAudit);
    const alteredDay1208 = { ...savedIdx07.days['2026-09-01'], eligible: 8, categorized: 7 };
    env07.put(idx07Path, {
      ...savedIdx07,
      official: { ...savedIdx07.official, version: legacyVer08 },
      days: {
        ...savedIdx07.days,
        '2026-09-01': {
          ...alteredDay1208,
          summaryDigest: computeSummaryDigest12('2026-09', '2026-09-01', alteredDay1208),
        },
      },
    } as unknown as Record<string, unknown>);
    const ind08 = await readIndicatorSummary(env07.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind08.months['2026-09'].quality).not.toBe('Oficial');

    // R12-16: Altering `official.reason` / `days['2026-09-01'].approved.approvedBy` MUST fail `control` & indicator!
    env07.put(auditKey07, savedAudit07 as unknown as Record<string, unknown>);
    env07.put(idx07Path, {
      ...savedIdx07,
      days: {
        ...savedIdx07.days,
        '2026-09-01': {
          ...savedIdx07.days['2026-09-01'],
          approved: {
            ...(savedIdx07.days['2026-09-01'].approved as Record<string, unknown>),
            approvedBy: 'Otro',
          },
        },
      },
    } as unknown as Record<string, unknown>);
    const ctrl16 = await readMonthProjection(
      env07.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(ctrl16.official).toBeUndefined();
    expect(ctrl16.readIncomplete).toBe(true);
    const ind16 = await readIndicatorSummary(env07.hospital, { throughMonth: '2026-09' }, nowOct);
    expect(ind16.months['2026-09'].quality).not.toBe('Oficial');

    // R12-17: Deleting a frozen `conforme` day's revision doc mid-publish while publishing another day
    // MUST fail `data-loss` immediately on Read 1!
    const env17 = createControllableHospital();
    seedDay(env17, '2026-09-01', 'ep-r1217-1', 'C2', '2026-09-04T18:00:00.000Z');
    env17.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
      date: '2026-09-02',
      lastUpdated: '2026-09-02T23:00:00.000Z',
      beds: {
        R2: {
          bedId: 'R2',
          patientName: 'Pendiente 02',
          rut: '22.222.222-2',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-r1217-2',
          bedMode: 'Cama',
          admissionDate: '2026-09-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });
    const init17 = await readMonthProjection(
      env17.hospital,
      { month: '2026-09', detail: 'control' },
      nowOct
    );
    expect(init17.days['2026-09-01'].state).toBe('conforme');
    expect(init17.days['2026-09-02'].state).toBe('pending');
    // Update pending day 02 so it re-materializes while 01 is frozen, and delete 01's revision right before tx!
    env17.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
      date: '2026-09-02',
      lastUpdated: '2026-09-05T10:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
    });
    const rev17FrozenPath = `hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-01_r${init17.days['2026-09-01'].revision}`;
    env17.setBeforeNextTx(async () => {
      env17.del(rev17FrozenPath);
    });
    await expect(
      readMonthProjection(env17.hospital, { month: '2026-09', detail: 'control' }, nowOct)
    ).rejects.toMatchObject({ code: 'data-loss' });

    // R12-19: Documentary conflict issue on 01/10 MUST NOT mention `2026-10-02` or contaminate 02/10 on clean recalc!
    const env19b = createControllableHospital();
    const supReq19 = supplementRequest();
    supReq19.report.patients[0] = {
      ...supReq19.report.patients[0],
      patientName: 'Paciente R1219',
      document: '11.111.111-1',
      days: supReq19.report.patients[0].days.map(d =>
        d.sourceDate === '2026-10-02'
          ? { ...d, originalValue: 'C2', category: 'C2', state: 'category' as const }
          : { ...d, originalValue: '', category: null, state: 'blank' as const }
      ),
    };
    supReq19.file.base64 = supplementBytes(supReq19.report);
    const savedSup19 = await saveCudyrSupplement({
      hospital: env19b.hospital,
      runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
        env19b.hospital.firestore.runTransaction(fn),
      actor,
      data: {
        ...supReq19,
        operationId: '00000000-0000-4000-8000-000000121901',
        capture: {
          source: 'extension_monthly_report' as const,
          observedAt: '2026-10-05T18:00:00Z',
        },
      },
    });
    env19b.put(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup19.id}`, {
      ...env19b.docs.get(`hospitals/hanga_roa/cudyrMonthlySupplements/${savedSup19.id}`)!.data,
      importedAt: '2026-10-05T18:00:00.000Z',
    });
    seedDay(
      env19b,
      '2026-10-02',
      'ep-r1219',
      'C2',
      '2026-10-04T18:00:00.000Z',
      '2026-10-02T20:15:00-05:00'
    );
    env19b.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-10', {
      schemaVersion: 1,
      month: '2026-10',
      revision: 1,
      verification: 'reviewed_documentary_context',
      entries: [
        {
          date: '2026-10-01',
          basis: 'reviewed_report_cell',
          clinicalEpisodeId: 'ep-r1219',
          document: '11.111.111-1',
          documentType: 'RUT',
          admissionAt: '2026-09-25T08:00:00-05:00',
          dischargeAt: '2026-10-05T12:00:00-05:00',
          modality: 'hospitalizacion',
          group: 'intermedia',
          bedId: 'R1',
          bedName: 'R1',
          reportId: savedSup19.id,
          sourceRow: 5,
          evidenceHashes: [],
          reason: 'Prueba no contaminación R12-19.',
        },
      ],
      reconstructedDays: [
        { date: '2026-10-01', reason: 'Reconstruido R12-19', evidenceHashes: [] },
      ],
      files: [],
      reviewedBy: actor,
      updatedAt: '2026-10-06T19:20:00.000Z',
    });
    const clean19 = await readMonthProjection(
      env19b.hospital,
      { month: '2026-10', detail: 'control' },
      nowNov
    );
    expect(clean19.days['2026-10-01'].state).toBe('pending');
    expect(clean19.days['2026-10-02'].state).toBe('conforme');
  });

  describe('Round 13–26 server concurrency, evidence, serializer, recovery & approval invariants', () => {
    const engine = require('../../../functions/lib/generated/cudyrProjectionEngine.cjs');
    const { EventEmitter } = require('node:events');
    const firebaseHttps = require('firebase-functions/v2/https');
    const actor = { uid: 'u-r13', email: 'admin@example.com', name: 'Admin R13', role: 'admin' };
    const nowSep = new Date('2026-09-05T18:00:00.000Z');
    const nowOct = new Date('2026-10-05T18:00:00.000Z');

    const seedBedDay = (
      env: ReturnType<typeof createControllableHospital>,
      date: string,
      epId: string,
      cat: string,
      obsAt: string,
      recordedAt = `${date}T21:00:00-05:00`
    ) => {
      env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
        date,
        lastUpdated: `${date}T23:00:00.000Z`,
        beds: {
          R1: {
            patientName: `Pac ${epId}`,
            rut: '11.111.111-1',
            clinicalEpisodeId: epId,
            bedMode: 'Cama',
            admissionDate: date,
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const obsId = `obs-${epId}-${date}`;
      env.put(`hospitals/hanga_roa/cudyrHistory/${obsId}`, {
        id: obsId,
        eventKey: `ev-${epId}-${date}`,
        censusDate: date,
        captureCensusDate: date,
        firstCapturedAt: obsAt,
        lastVerifiedAt: obsAt,
        captureContexts: [
          { clinicalEpisodeId: epId, rut: '11.111.111-1', patientName: `Pac ${epId}` },
        ],
        evaluation: {
          clinicalEpisodeId: epId,
          sourceEvaluationId: `s-${epId}-${date}`,
          source: 'gestion_camas',
          category: cat,
          recordedAt,
          author: 'Enf',
          isDeleted: false,
        },
      });
      env.put(`hospitals/hanga_roa/cudyrCaptures/cap-${epId}-${date}`, {
        id: `cap-${epId}-${date}`,
        censusDate: date,
        receivedAt: obsAt,
        observationIds: [obsId],
        captureContexts: [],
        capture: {
          id: `run-${epId}-${date}`,
          clinicalEpisodeId: epId,
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: obsAt,
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
    };

    it('R13-01: Concurrent materialization of Aug 30 (new episode not yet in index while Aug 28/29', async () => {
      // R13-01: Concurrent materialization of Aug 30 (new episode not yet in index while Aug 28/29
      // are conforme) MUST abort and retry when a Sep 2 capture arrives without `sourcePlacements`
      // containing a retroactive discharge on Aug 29!
      const env01 = createControllableHospital();
      for (let d = 1; d <= 31; d += 1) {
        if (d === 30) continue;
        const iso = `2026-08-${String(d).padStart(2, '0')}`;
        env01.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const init01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(init01.days['2026-08-29'].state).toBe('conforme');
      expect(init01.days['2026-08-30'].state).not.toBe('conforme');
      // Now census arrives for Aug 30 with new episode `ep-r1301` (admitted Aug 28), and Sep 2 has
      // retroactive discharge on Aug 29 10:00!
      env01.put('hospitals/hanga_roa/dailyRecords/2026-08-30', {
        date: '2026-08-30',
        lastUpdated: '2026-09-02T09:00:00.000Z',
        beds: {
          R1: {
            patientName: 'Pac R1301',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'ep-r1301',
            bedMode: 'Cama',
            admissionDate: '2026-08-28',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const policy01 = {
        schemaVersion: 2,
        mode: 'preview',
        clinicalBatchMode: 'enforced',
        revision: 1,
      };
      env01.put('hospitals/hanga_roa/settings/rayenImportPolicy', policy01);
      env01.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
        date: '2026-09-02',
        lastUpdated: '2026-09-02T15:00:00.000Z',
        rayenSync: { runId: 'run-r1301', at: '2026-09-02T15:00:00.000Z', status: 'applied' },
        rayenSyncHistory: [
          { id: 'run-r1301', sourceDate: '2026-09-02', status: 'applied', policy: policy01 },
        ],
        beds: {},
        discharges: [
          {
            id: 'dis-r1301',
            clinicalEpisodeId: 'ep-r1301',
            bedId: 'R1',
            bedName: 'R1',
            patientName: 'Pac R1301',
            rut: '11.111.111-1',
            admissionDate: '2026-08-28',
            movementDate: '2026-08-29',
            time: '10:00',
            status: 'Vivo',
          },
        ],
        transfers: [],
        cma: [],
      });
      const fns01 = createCudyrHistoryFunctions({
        firestore: env01.hospital.firestore,
        resolveRoleForEmail: async () => 'admin',
        hasCallableClinicalAccess: async () => true,
      });
      let fired01 = false;
      env01.setBeforeNextTx(async () => {
        if (fired01) return;
        fired01 = true;
        await fns01.archiveCudyrHistorySantiago.run({
          data: {
            schemaVersion: 1,
            authorityDate: '2026-09-02',
            runId: 'run-r1301',
            evaluations: [],
            capture: {
              id: 'cap-r1301-late-0001',
              clinicalEpisodeId: 'ep-r1301',
              sourceRunId: 'run-r1301',
              observedAt: '2026-09-02T16:00:00.000Z',
              status: 'not_observed',
              metadataStatus: 'complete',
              part: 0,
              totalParts: 1,
              totalEvaluations: 0,
            },
          },
          auth: { uid: actor.uid, token: { email: actor.email, role: 'admin' } },
        });
      });
      const afterRace01 = await readMonthProjection(
        env01.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(fired01).toBe(true);
      expect(afterRace01.days['2026-08-30'].eligible).toBe(0);
      // Clean rebuild must agree!
      const clean01 = await readMonthProjection(
        env01.cloneCleanSources().hospital,
        { month: '2026-08', detail: 'control' },
        nowSep
      );
      expect(afterRace01.days['2026-08-30'].eligible).toBe(clean01.days['2026-08-30'].eligible);
    });

    it('R13-04: Two valid episodes sharing ONE captureId on the same censusDate with multi-part', async () => {
      // R13-04: Two valid episodes sharing ONE `captureId` on the same `censusDate` with multi-part
      // captures (`totalParts: 2`, 33 and 34 evaluations) MUST NOT conflict with each other!
      const env04 = createControllableHospital();
      env04.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T23:00:00.000Z',
        beds: {
          R1: {
            patientName: 'Pac A',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'ep-r1304a',
            bedMode: 'Cama',
            admissionDate: '2026-09-01',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
          R2: {
            patientName: 'Pac B',
            rut: '22.222.222-2',
            clinicalEpisodeId: 'ep-r1304b',
            bedMode: 'Cama',
            admissionDate: '2026-09-01',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const seedMultiPart = (epId: string, rut: string, totalEvals: number) => {
        const ids: string[] = [];
        for (let i = 0; i < totalEvals; i += 1) {
          const oid = `obs-${epId}-${i}`;
          ids.push(oid);
          const dayIso = i === 0 ? '2026-09-01' : '2026-08-20';
          env04.put(`hospitals/hanga_roa/cudyrHistory/${oid}`, {
            id: oid,
            eventKey: `ev-${epId}-${i}`,
            censusDate: dayIso,
            captureCensusDate: '2026-09-01',
            firstCapturedAt: '2026-09-02T18:00:00.000Z',
            lastVerifiedAt: '2026-09-02T18:00:00.000Z',
            captureContexts: [{ clinicalEpisodeId: epId, rut, patientName: `Pac ${epId}` }],
            evaluation: {
              clinicalEpisodeId: epId,
              sourceEvaluationId: `s-${epId}-${i}`,
              source: 'gestion_camas',
              category: 'C2',
              recordedAt: `${dayIso}T21:${String(i % 60).padStart(2, '0')}:00-05:00`,
              author: 'Enf',
              isDeleted: false,
            },
          });
        }
        const p1 = ids.slice(0, 32);
        const p2 = ids.slice(32);
        env04.put(`hospitals/hanga_roa/cudyrCaptures/cap-${epId}-p0`, {
          id: `cap-${epId}-p0`,
          censusDate: '2026-09-01',
          receivedAt: '2026-09-02T18:00:00.000Z',
          observationIds: p1,
          captureContexts: [],
          capture: {
            id: 'shared-sync-capture-id',
            clinicalEpisodeId: epId,
            status: 'observed',
            metadataStatus: 'complete',
            observedAt: '2026-09-02T18:00:00.000Z',
            part: 0,
            totalParts: 2,
            totalEvaluations: totalEvals,
          },
        });
        env04.put(`hospitals/hanga_roa/cudyrCaptures/cap-${epId}-p1`, {
          id: `cap-${epId}-p1`,
          censusDate: '2026-09-01',
          receivedAt: '2026-09-02T18:00:00.000Z',
          observationIds: p2,
          captureContexts: [],
          capture: {
            id: 'shared-sync-capture-id',
            clinicalEpisodeId: epId,
            status: 'observed',
            metadataStatus: 'complete',
            observedAt: '2026-09-02T18:00:00.000Z',
            part: 1,
            totalParts: 2,
            totalEvaluations: totalEvals,
          },
        });
      };
      seedMultiPart('ep-r1304a', '11.111.111-1', 33);
      seedMultiPart('ep-r1304b', '22.222.222-2', 34);
      const full04 = await readMonthProjection(
        env04.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full04.days['2026-09-01'].state).toBe('conforme');
      expect(full04.readIncomplete).toBe(false);
    });

    it('R13-05: Observations & captures stored WITHOUT internal id field MUST still return their', async () => {
      // R13-05: Observations & captures stored WITHOUT internal `id` field MUST still return their
      // normalized Firestore doc IDs in `detail: 'full'` so multi-month merges don't collapse them!
      const env05 = createControllableHospital();
      seedBedDay(env05, '2026-09-30', 'ep-r1305a', 'C2', '2026-10-02T18:00:00.000Z');
      seedBedDay(env05, '2026-10-01', 'ep-r1305b', 'C3', '2026-10-03T18:00:00.000Z');
      for (const key of [
        'hospitals/hanga_roa/cudyrHistory/obs-ep-r1305a-2026-09-30',
        'hospitals/hanga_roa/cudyrCaptures/cap-ep-r1305a-2026-09-30',
        'hospitals/hanga_roa/cudyrHistory/obs-ep-r1305b-2026-10-01',
        'hospitals/hanga_roa/cudyrCaptures/cap-ep-r1305b-2026-10-01',
      ]) {
        const { id: _drop, ...withoutId } = env05.docs.get(key)!.data;
        env05.put(key, withoutId);
      }
      const full05Sep = await readMonthProjection(
        env05.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      const full05Oct = await readMonthProjection(
        env05.hospital,
        { month: '2026-10', detail: 'full' },
        nowOct
      );
      expect(full05Sep.readIncomplete).toBe(false);
      expect(full05Oct.readIncomplete).toBe(false);
      expect(full05Sep.evidence.observations[0].id).toBe('obs-ep-r1305a-2026-09-30');
      expect(full05Sep.evidence.captures[0].id).toBe('cap-ep-r1305a-2026-09-30');
      expect(full05Oct.evidence.observations[0].id).toBe('obs-ep-r1305b-2026-10-01');
      expect(full05Oct.evidence.captures[0].id).toBe('cap-ep-r1305b-2026-10-01');
    });

    it('R13-06: Deleting cross-month boundary revision 2026-10-01_r1 mid-publish right before', async () => {
      // R13-06: Deleting cross-month boundary revision `2026-10-01_r1` mid-publish right before
      // September commits MUST throw `data-loss` on Read 1!
      const env06 = createControllableHospital();
      seedBedDay(env06, '2026-10-01', 'ep-r1306', 'C2', '2026-10-03T18:00:00.000Z');
      const oct06 = await readMonthProjection(
        env06.hospital,
        { month: '2026-10', detail: 'control' },
        nowOct
      );
      expect(oct06.days['2026-10-01'].state).toBe('conforme');
      seedBedDay(env06, '2026-09-30', 'ep-r1306', 'C2', '2026-10-03T18:00:00.000Z');
      env06.setBeforeNextTx(async () => {
        env06.del(
          `hospitals/hanga_roa/cudyrMonths/2026-10/days/2026-10-01_r${oct06.days['2026-10-01'].revision}`
        );
      });
      await expect(
        readMonthProjection(env06.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R13-10: Real Firebase Functions v2 onCall HTTP serialization of FIRST materialization MUST', async () => {
      // R13-10: Real Firebase Functions v2 `onCall` HTTP serialization of FIRST materialization MUST
      // match `cudyrDayClientContentDigest` on Read 1 (zero `undefined` -> `null` drift)!
      const env10 = createControllableHospital();
      seedBedDay(env10, '2026-09-01', 'ep-r1310', 'C2', '2026-09-04T18:00:00.000Z');
      const callable10 = firebaseHttps.onCall(() =>
        readMonthProjection(env10.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      );
      const serialized10 = await new Promise<{ result: Record<string, unknown> }>(resolve => {
        const req = {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          header(k: string) {
            return this.headers[k.toLowerCase() as keyof typeof this.headers];
          },
          body: { data: {} },
        };
        const emitter = new EventEmitter();
        const res = Object.assign(emitter, {
          statusCode: 200,
          setHeader() {},
          getHeader() {},
          status(c: number) {
            this.statusCode = c;
            return this;
          },
          send(body: { result: Record<string, unknown> }) {
            resolve(body);
            emitter.emit('finish');
          },
        });
        callable10(req, res);
      });
      const wireReply10 = serialized10.result as {
        days: Record<string, { contentDigest?: string }>;
        changedDays: Array<{
          date: string;
          rows: unknown[];
          coverage: unknown;
          archive: unknown;
          exclusions: unknown[];
          issues: string[];
        }>;
      };
      const ch10 = wireReply10.changedDays.find(d => d.date === '2026-09-01')!;
      const wireDigest10 = await engine.cudyrDayClientContentDigest({
        date: '2026-09-01',
        rows: ch10.rows,
        coverage: ch10.coverage,
        archive: ch10.archive,
        exclusions: ch10.exclusions,
        issues: ch10.issues,
      });
      expect(wireDigest10).toBe(wireReply10.days['2026-09-01'].contentDigest);
    });

    it('R13-11 & R13-12: Approver UID tamper/deletion MUST fail control, full & indicator; missing', async () => {
      // R13-11 & R13-12: Approver UID tamper/deletion MUST fail control, full & indicator; missing
      // `contentDigest` on a `conforme` day MUST block direct approval AND self-heal cleanly on read!
      const env11 = createControllableHospital();
      seedBedDay(env11, '2026-09-01', 'ep-r1311', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env11.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const mat11 = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      // R13-12a: Remove `contentDigest` from conforme 2026-09-01 -> direct approval MUST fail!
      const idx11Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const rawIdx11 = env11.docs.get(idx11Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      const origDigest11 = rawIdx11.days['2026-09-01'].contentDigest;
      const origRev11 = rawIdx11.days['2026-09-01'].revision;
      const { contentDigest: _dropDigest, ...day1WithoutDigest } = rawIdx11.days['2026-09-01'];
      env11.put(idx11Path, {
        ...rawIdx11,
        days: { ...rawIdx11.days, '2026-09-01': day1WithoutDigest },
      });
      const daysPayload11 = Object.values(
        mat11.days as Record<string, { date: string; revision: number; fingerprint: string }>
      )
        .sort((a, b) => a.date.localeCompare(b.date))
        .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }));
      await expect(
        saveCudyrCensusApproval({
          hospital: env11.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env11.hospital.firestore.runTransaction(fn),
          actor,
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            month: '2026-09',
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: mat11.revision,
            operationId: '00000000-0000-4000-8000-000000131201',
            reason: 'Intento aprobar sin contentDigest R13-12.',
            days: daysPayload11,
          },
          now: () => nowOct.toISOString(),
        })
      ).rejects.toMatchObject({ code: 'failed-precondition' });

      // R13-12b: `readMonthProjection` MUST self-heal `contentDigest` from the intact immutable
      // revision WITHOUT minting a new day revision!
      const healed12 = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(healed12.readIncomplete).toBe(false);
      expect(healed12.days['2026-09-01'].contentDigest).toBe(origDigest11);
      expect(healed12.days['2026-09-01'].revision).toBe(origRev11);

      // Now approve cleanly -> then test R13-11 (delete & substitute approvedBy.uid)!
      await saveCudyrCensusApproval({
        hospital: env11.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env11.hospital.firestore.runTransaction(fn),
        actor,
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          month: '2026-09',
          policyVersion: 3,
          expectedRevision: 0,
          expectedMonthRevision: healed12.revision,
          operationId: '00000000-0000-4000-8000-000000131101',
          reason: 'Cierre oficial válido R13-11.',
          days: daysPayload11,
        },
        now: () => nowOct.toISOString(),
      });
      const approvedIdx11 = env11.docs.get(idx11Path)!.data as {
        official: { approvalId: string; approvedByUid?: string };
      };
      expect(approvedIdx11.official.approvedByUid).toBe('u-r13');
      const audit11Path = `hospitals/hanga_roa/cudyrVerifiedContexts/2026-09/revisions/${approvedIdx11.official.approvalId}`;
      const origAudit11 = env11.docs.get(audit11Path)!.data as {
        review: { censusApproval: { approvedBy: { uid?: string; name: string } } };
      };
      // Delete UID while keeping name -> control, full, indicator MUST all reject official!
      env11.put(audit11Path, {
        ...origAudit11,
        review: {
          ...origAudit11.review,
          censusApproval: {
            ...origAudit11.review.censusApproval,
            approvedBy: { name: 'Admin R13' },
          },
        },
      });
      const ctrlNoUid = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(ctrlNoUid.official).toBeUndefined();
      expect(ctrlNoUid.readIncomplete).toBe(true);
      const fullNoUid = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(fullNoUid.official).toBeUndefined();
      expect(fullNoUid.readIncomplete).toBe(true);
      const indNoUid = await readIndicatorSummary(
        env11.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indNoUid.months['2026-09'].quality).not.toBe('Oficial');
      // Substitute UID while keeping name -> control, full, indicator MUST still reject official!
      env11.put(audit11Path, {
        ...origAudit11,
        review: {
          ...origAudit11.review,
          censusApproval: {
            ...origAudit11.review.censusApproval,
            approvedBy: { uid: 'u-impostor', name: 'Admin R13' },
          },
        },
      });
      const ctrlSubUid = await readMonthProjection(
        env11.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(ctrlSubUid.official).toBeUndefined();
      expect(ctrlSubUid.readIncomplete).toBe(true);
      const indSubUid = await readIndicatorSummary(
        env11.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indSubUid.months['2026-09'].quality).not.toBe('Oficial');
    });

    it('R14-01: Two distinct capture docs sharing the SAME spoofed internal id where one', async () => {
      // R14-01: Two distinct capture docs sharing the SAME spoofed internal `id` where one
      // references a missing observation MUST NOT overwrite each other — `conforme` & approval blocked!
      const env1401 = createControllableHospital();
      seedBedDay(env1401, '2026-09-01', 'ep-r1401', 'C2', '2026-09-04T18:00:00.000Z');
      // Put a second capture doc under a distinct Firestore doc ID that spoofs the first doc's `id`!
      env1401.put('hospitals/hanga_roa/cudyrCaptures/cap-r1401-corrupt', {
        id: 'cap-ep-r1401-2026-09-01',
        censusDate: '2026-09-01',
        receivedAt: '2026-09-04T18:01:00.000Z',
        observationIds: ['obs-nonexistent-r1401'],
        captureContexts: [],
        capture: {
          id: 'run-r1401-corrupt',
          clinicalEpisodeId: 'ep-r1401',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-04T18:01:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      const res1401 = await readMonthProjection(
        env1401.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(res1401.days['2026-09-01'].state).not.toBe('conforme');
      expect(res1401.days['2026-09-01'].approvable).toBe(false);
    });

    it('R14-04: Deleting contentDigest from a mutable pending day (needsEloisa: true) MUST', async () => {
      // R14-04: Deleting `contentDigest` from a mutable `pending` day (`needsEloisa: true`) MUST
      // schedule rematerialization on next read & repair `contentDigest` (never stuck forever)!
      const env1404 = createControllableHospital();
      env1404.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T23:00:00.000Z',
        beds: {
          R1: {
            patientName: 'Pac R1404',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'ep-r1404',
            bedMode: 'Cama',
            admissionDate: '2026-09-01',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      const init1404 = await readMonthProjection(
        env1404.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(init1404.days['2026-09-01'].state).toBe('pending');
      expect(init1404.days['2026-09-01'].needsEloisa).toBe(true);
      const origDigest1404 = init1404.days['2026-09-01'].contentDigest;
      expect(origDigest1404).toMatch(/^[a-f0-9]{64}$/);
      const idx1404Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const rawIdx1404 = env1404.docs.get(idx1404Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      const { contentDigest: _dropPendingDigest, ...pendingNoDigest } =
        rawIdx1404.days['2026-09-01'];
      env1404.put(idx1404Path, {
        ...rawIdx1404,
        days: { ...rawIdx1404.days, '2026-09-01': pendingNoDigest },
      });
      const repaired1404 = await readMonthProjection(
        env1404.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(repaired1404.readIncomplete).toBe(false);
      expect(repaired1404.days['2026-09-01'].contentDigest).toBe(origDigest1404);
    });

    it('R15-02: Capture with id: ’’ AND observation with id: null or id: ’’ MUST block', async () => {
      // R15-02: Capture with `id: ''` AND observation with `id: null` or `id: ''` MUST block
      // `conforme` on materialization AND fail `full` verification when mutated post-materialization!
      for (const [label, targetKind, badId] of [
        ['cap-empty', 'cap', ''],
        ['obs-null', 'obs', null],
        ['obs-empty', 'obs', ''],
      ] as const) {
        const env1502 = createControllableHospital();
        seedBedDay(env1502, '2026-09-01', `ep-r1502-${label}`, 'C2', '2026-09-04T18:00:00.000Z');
        const docPath =
          targetKind === 'cap'
            ? `hospitals/hanga_roa/cudyrCaptures/cap-ep-r1502-${label}-2026-09-01`
            : `hospitals/hanga_roa/cudyrHistory/obs-ep-r1502-${label}-2026-09-01`;
        env1502.put(docPath, { ...env1502.docs.get(docPath)!.data, id: badId });
        const res1502 = await readMonthProjection(
          env1502.hospital,
          { month: '2026-09', detail: 'control' },
          nowOct
        );
        expect(res1502.days['2026-09-01'].state).not.toBe('conforme');
        expect(res1502.days['2026-09-01'].approvable).toBe(false);
      }
      // Post-materialization mutation of observation `id: null` -> `full` detects mismatch!
      const env1502Post = createControllableHospital();
      seedBedDay(env1502Post, '2026-09-01', 'ep-r1502-post', 'C2', '2026-09-04T18:00:00.000Z');
      await readMonthProjection(
        env1502Post.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const obsPostPath = 'hospitals/hanga_roa/cudyrHistory/obs-ep-r1502-post-2026-09-01';
      env1502Post.put(obsPostPath, { ...env1502Post.docs.get(obsPostPath)!.data, id: null });
      const full1502Post = await readMonthProjection(
        env1502Post.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full1502Post.readIncomplete).toBe(true);
    });

    it('R15-03: D+1 (2026-10-01) observation with DIFFERENT episode, SAME RUT, and mismatched', async () => {
      // R15-03: D+1 (`2026-10-01`) observation with DIFFERENT episode, SAME RUT, and mismatched
      // `id` MUST block `conforme` / `approvable` on `2026-09-30`!
      const env1503 = createControllableHospital();
      seedBedDay(env1503, '2026-09-30', 'ep-r1503-sep', 'C2', '2026-10-02T18:00:00.000Z');
      env1503.put('hospitals/hanga_roa/cudyrHistory/obs-r1503-oct1-rut', {
        id: 'wrong-internal-id',
        eventKey: 'ev-r1503-oct1',
        censusDate: '2026-10-01',
        captureCensusDate: '2026-10-01',
        firstCapturedAt: '2026-10-02T18:00:00.000Z',
        lastVerifiedAt: '2026-10-02T18:00:00.000Z',
        captureContexts: [
          { clinicalEpisodeId: 'ep-r1503-other', rut: '11.111.111-1', patientName: 'Pac Rut' },
        ],
        evaluation: {
          clinicalEpisodeId: 'ep-r1503-other',
          sourceEvaluationId: 's-r1503-oct1',
          source: 'gestion_camas',
          category: 'C3',
          recordedAt: '2026-10-01T21:00:00-05:00',
          author: 'Enf',
          isDeleted: false,
        },
      });
      const res1503 = await readMonthProjection(
        env1503.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      expect(res1503.days['2026-09-30'].state).not.toBe('conforme');
      expect(res1503.days['2026-09-30'].approvable).toBe(false);
    });

    it('R15-05 (server): Deleting an observation on an approved month -> detail: ’full’ MUST', async () => {
      // R15-05 (server): Deleting an observation on an approved month -> `detail: 'full'` MUST
      // return `readIncomplete: true`, `official: undefined`, AND strip per-day approvals!
      const env1505 = createControllableHospital();
      seedBedDay(env1505, '2026-09-01', 'ep-r1505', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env1505.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const mat1505 = await readMonthProjection(
        env1505.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      await saveCudyrCensusApproval({
        hospital: env1505.hospital,
        runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
          env1505.hospital.firestore.runTransaction(fn),
        actor,
        data: {
          schemaVersion: 1,
          action: 'approve_census',
          confirmed: true,
          month: '2026-09',
          policyVersion: 3,
          expectedRevision: 0,
          expectedMonthRevision: mat1505.revision,
          operationId: '00000000-0000-4000-8000-000000150501',
          reason: 'Cierre oficial válido R15-05.',
          days: Object.values(
            mat1505.days as Record<string, { date: string; revision: number; fingerprint: string }>
          )
            .sort((a, b) => a.date.localeCompare(b.date))
            .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint })),
        },
        now: () => nowOct.toISOString(),
      });
      env1505.del('hospitals/hanga_roa/cudyrHistory/obs-ep-r1505-2026-09-01');
      const full1505 = await readMonthProjection(
        env1505.hospital,
        { month: '2026-09', detail: 'full' },
        nowOct
      );
      expect(full1505.readIncomplete).toBe(true);
      expect(full1505.official).toBeUndefined();
      expect(
        Object.values(full1505.days as Record<string, { approved?: unknown }>).every(
          d => !d.approved
        )
      ).toBe(true);
      expect(
        (full1505.changedDays as Array<{ coverage?: { reconstructionApproval?: unknown } }>).every(
          c => !c.coverage?.reconstructionApproval
        )
      ).toBe(true);
    });

    it('R15-07: Extraneous out-of-month key (2026-08-31) inside September’s index MUST NOT be', async () => {
      // R15-07: Extraneous out-of-month key (`2026-08-31`) inside September's index MUST NOT be
      // summed into September's indicator or accepted as `ready`!
      const env1507 = createControllableHospital();
      seedBedDay(env1507, '2026-09-01', 'ep-r1507', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env1507.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env1507.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1507Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const rawIdx1507 = env1507.docs.get(idx1507Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1507.put(idx1507Path, {
        ...rawIdx1507,
        days: {
          ...rawIdx1507.days,
          '2026-08-31': {
            revision: 1,
            fingerprint: 'f'.repeat(64),
            state: 'conforme',
            eligible: 10,
            categorized: 0,
            review: 0,
            excluded: 0,
          },
        },
      });
      const ind1507Prior = await readIndicatorSummary(
        env1507.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1507Prior.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env1507.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R16-04: Indicator & Control MUST reject tampered internal month AND impossible arithmetic', async () => {
      // R16-04: Indicator & Control MUST reject tampered internal `month` AND impossible arithmetic
      // counters (`categorized: 9, eligible: 1`) — NEVER returning `ready · 0/0` or `ready · 9/1`!
      const env1604 = createControllableHospital();
      seedBedDay(env1604, '2026-09-01', 'ep-r1604', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env1604.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env1604.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1604Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const cleanIdx1604 = structuredClone(env1604.docs.get(idx1604Path)!.data) as Record<
        string,
        unknown
      > & { days: Record<string, Record<string, unknown>> };
      // Subcase A: Tampered internal `month: '2026-08'` inside doc `cudyrMonths/2026-09`.
      env1604.put(idx1604Path, { ...cleanIdx1604, month: '2026-08' });
      const ind1604Month = await readIndicatorSummary(
        env1604.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1604Month.months['2026-09'].state).not.toBe('ready');
      await expect(
        readMonthProjection(env1604.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      // Subcase B: Impossible counters `categorized: 9, eligible: 1` on `2026-09-01`.
      env1604.put(idx1604Path, {
        ...cleanIdx1604,
        days: {
          ...cleanIdx1604.days,
          '2026-09-01': { ...cleanIdx1604.days['2026-09-01'], categorized: 9, eligible: 1 },
        },
      });
      const ind1604CountsPrior = await readIndicatorSummary(
        env1604.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1604CountsPrior.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env1604.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R16-05: A post-cutoff capture with observedAt 5 seconds ahead of the server clock stays', async () => {
      // R16-05: A post-cutoff capture with `observedAt` 5 seconds ahead of the server clock stays
      // `pending` at `t0`, does NOT recalculate prematurely at `t0 + 2s`, and automatically
      // re-evaluates ONLY that day to `conforme` / `approvable: true` at `t0 + 10s` with zero new writes!
      const t0 = new Date('2026-09-04T18:00:00.000Z');
      const tPlus2s = new Date('2026-09-04T18:00:02.000Z');
      const tPlus10s = new Date('2026-09-04T18:00:10.000Z');
      const env1605 = createControllableHospital();
      seedBedDay(env1605, '2026-09-01', 'ep-r1605-future', 'C2', '2026-09-04T18:00:00.000Z');
      env1605.put('hospitals/hanga_roa/dailyRecords/2026-09-02', {
        date: '2026-09-02',
        lastUpdated: '2026-09-02T23:00:00.000Z',
        beds: {
          R2: {
            patientName: 'Pac R1605 OK',
            rut: '22.222.222-2',
            clinicalEpisodeId: 'ep-r1605-ok',
            bedMode: 'Cama',
            admissionDate: '2026-09-02',
            admissionTime: '08:00',
            pathology: 'Dx',
            specialty: 'Medicina Interna',
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });
      env1605.put('hospitals/hanga_roa/cudyrHistory/obs-ep-r1605-ok-2026-09-02', {
        id: 'obs-ep-r1605-ok-2026-09-02',
        eventKey: 'ev-ep-r1605-ok-2026-09-02',
        censusDate: '2026-09-02',
        captureCensusDate: '2026-09-02',
        firstCapturedAt: '2026-09-04T17:55:00.000Z',
        lastVerifiedAt: '2026-09-04T17:55:00.000Z',
        captureContexts: [
          {
            clinicalEpisodeId: 'ep-r1605-ok',
            rut: '22.222.222-2',
            patientName: 'Pac R1605 OK',
            bedId: 'R2',
            bedMode: 'Cama',
          },
        ],
        evaluation: {
          clinicalEpisodeId: 'ep-r1605-ok',
          sourceEvaluationId: 's-ep-r1605-ok-2026-09-02',
          source: 'gestion_camas',
          category: 'C3',
          recordedAt: '2026-09-02T21:00:00-05:00',
          author: 'Enf',
          isDeleted: false,
        },
      });
      env1605.put('hospitals/hanga_roa/cudyrCaptures/cap-ep-r1605-ok-2026-09-02', {
        id: 'cap-ep-r1605-ok-2026-09-02',
        censusDate: '2026-09-02',
        receivedAt: '2026-09-04T17:55:00.000Z',
        observationIds: ['obs-ep-r1605-ok-2026-09-02'],
        captureContexts: [],
        capture: {
          id: 'run-ep-r1605-ok-2026-09-02',
          clinicalEpisodeId: 'ep-r1605-ok',
          status: 'observed',
          metadataStatus: 'complete',
          observedAt: '2026-09-04T17:55:00.000Z',
          part: 0,
          totalParts: 1,
          totalEvaluations: 1,
        },
      });
      for (const iso of ['2026-09-03', '2026-09-04']) {
        env1605.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const cap1605Path = 'hospitals/hanga_roa/cudyrCaptures/cap-ep-r1605-future-2026-09-01';
      const origCap1605 = env1605.docs.get(cap1605Path)!.data as {
        capture: Record<string, unknown>;
      };
      env1605.put(cap1605Path, {
        ...origCap1605,
        receivedAt: '2026-09-04T18:00:00.000Z',
        capture: { ...origCap1605.capture, observedAt: '2026-09-04T18:00:05.000Z' },
      });
      const init1605 = await readMonthProjection(
        env1605.hospital,
        { month: '2026-09', detail: 'control' },
        t0
      );
      expect(init1605.days['2026-09-01'].state).toBe('pending');
      expect(init1605.days['2026-09-01'].approvable).toBe(false);
      expect(init1605.days['2026-09-02'].state).toBe('conforme');
      const day2Rev1605 = init1605.days['2026-09-02'].revision;
      const known1605 = Object.fromEntries(
        Object.entries(init1605.days as Record<string, { revision: number }>).map(([d, v]) => [
          d,
          v.revision,
        ])
      );
      // Before maturation (+2s): unchanged fast path (no wasted recalculation)!
      const early1605 = await readMonthProjection(
        env1605.hospital,
        {
          month: '2026-09',
          detail: 'control',
          knownRevision: init1605.revision,
          knownDays: known1605,
        },
        tPlus2s
      );
      expect(early1605.state).toBe('unchanged');
      // Recovery plan at +10s marks matured day dirty so Eloísa isn't queried blindly!
      const plan1605 = await readRecoveryPlan(
        env1605.hospital,
        { dates: ['2026-09-01', '2026-09-02'] },
        tPlus10s
      );
      expect(plan1605.days['2026-09-01'].dirty).toBe(true);
      expect(plan1605.days['2026-09-02'].state).toBe('conforme');
      // At +10s (zero writes): incremental read re-evaluates ONLY 2026-09-01 -> conforme & approvable!
      const matured1605 = await readMonthProjection(
        env1605.hospital,
        {
          month: '2026-09',
          detail: 'control',
          knownRevision: init1605.revision,
          knownDays: known1605,
        },
        tPlus10s
      );
      expect(matured1605.days['2026-09-01'].state).toBe('conforme');
      expect(matured1605.days['2026-09-01'].approvable).toBe(true);
      expect(matured1605.days['2026-09-01'].needsEloisa).toBe(false);
      expect(matured1605.days['2026-09-02'].revision).toBe(day2Rev1605);
    });

    it('R17-05: Cross-month continuity MUST fail closed with data-loss when predecessor (2026-09)', async () => {
      // R17-05: Cross-month continuity MUST fail closed with `data-loss` when predecessor (`2026-09`)
      // or successor (`2026-10`) v3 index has a tampered internal `month`!
      const env1705 = createControllableHospital();
      seedBedDay(env1705, '2026-09-30', 'ep-r1705', 'C2', '2026-10-03T18:00:00.000Z');
      seedBedDay(env1705, '2026-10-01', 'ep-r1705', 'C3', '2026-10-03T18:00:00.000Z');
      await readMonthProjection(env1705.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const sepIdx1705 = env1705.docs.get('hospitals/hanga_roa/cudyrMonths/2026-09')!
        .data as Record<string, unknown>;
      env1705.put('hospitals/hanga_roa/cudyrMonths/2026-09', { ...sepIdx1705, month: '2026-08' });
      await expect(
        readMonthProjection(env1705.hospital, { month: '2026-10', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      // Restore Sep and tamper Oct's internal `month` while Sep re-materializes Sep 30 boundary.
      env1705.put('hospitals/hanga_roa/cudyrMonths/2026-09', sepIdx1705);
      await readMonthProjection(env1705.hospital, { month: '2026-10', detail: 'control' }, nowOct);
      const octIdx1705 = env1705.docs.get('hospitals/hanga_roa/cudyrMonths/2026-10')!
        .data as Record<string, unknown>;
      env1705.put('hospitals/hanga_roa/cudyrMonths/2026-10', { ...octIdx1705, month: '2026-11' });
      env1705.del('hospitals/hanga_roa/cudyrMonths/2026-09');
      await expect(
        readMonthProjection(env1705.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R17-06: readRecoveryPlan MUST NOT return conforme, dirty: false when a conforme day', async () => {
      // R17-06: `readRecoveryPlan` MUST NOT return `conforme, dirty: false` when a `conforme` day
      // has corrupted counters (`categorized: 12, eligible: 1`)!
      const env1706 = createControllableHospital();
      seedBedDay(env1706, '2026-09-01', 'ep-r1706', 'C2', '2026-09-04T18:00:00.000Z');
      await readMonthProjection(env1706.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1706Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1706 = env1706.docs.get(idx1706Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1706.put(idx1706Path, {
        ...raw1706,
        days: {
          ...raw1706.days,
          '2026-09-01': { ...raw1706.days['2026-09-01'], categorized: 12, eligible: 1 },
        },
      });
      const plan1706 = await readRecoveryPlan(env1706.hospital, { dates: ['2026-09-01'] }, nowOct);
      expect(plan1706.days['2026-09-01'].state).not.toBe('conforme');
      expect(plan1706.days['2026-09-01'].dirty).toBe(true);
    });

    it('R17-07: Pending day without census whose categorized was corrupted to null MUST rewrite', async () => {
      // R17-07: Pending day without census whose `categorized` was corrupted to `null` MUST rewrite
      // cleanly to integer `0` (not stay persisted as `null`) so indicator recovers to `ready`!
      const env1707 = createControllableHospital();
      await readMonthProjection(env1707.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1707Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1707 = env1707.docs.get(idx1707Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1707.put(idx1707Path, {
        ...raw1707,
        days: {
          ...raw1707.days,
          '2026-09-01': { ...raw1707.days['2026-09-01'], categorized: null },
        },
      });
      await readMonthProjection(env1707.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const healed1707 = env1707.docs.get(idx1707Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      expect(healed1707.days['2026-09-01'].categorized).toBe(0);
      const ind1707 = await readIndicatorSummary(
        env1707.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1707.months['2026-09'].state).toBe('ready');
    });

    it('R17-08: Index with invalid negative revision (-1) MUST fail closed (NEVER publish ready', async () => {
      // R17-08: Index with invalid negative revision (`-1`) MUST fail closed (NEVER publish `ready`
      // with revision `-1`)!
      const env1708 = createControllableHospital();
      seedBedDay(env1708, '2026-09-01', 'ep-r1708', 'C2', '2026-09-04T18:00:00.000Z');
      await readMonthProjection(env1708.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1708Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1708 = env1708.docs.get(idx1708Path)!.data as Record<string, unknown>;
      env1708.put(idx1708Path, { ...raw1708, revision: -1 });
      const ind1708Prior = await readIndicatorSummary(
        env1708.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1708Prior.months['2026-09'].state).not.toBe('ready');
      await expect(
        readIndicatorSummary(env1708.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R18-03: Official approval MUST fail closed with data-loss when a zero-patient day’s', async () => {
      // R18-03: Official approval MUST fail closed with `data-loss` when a zero-patient day's
      // index counter `categorized` was corrupted to `null` (no `Number(null || 0)` coercion)!
      const env1803 = createControllableHospital();
      seedBedDay(env1803, '2026-09-01', 'ep-r1803', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env1803.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const mat1803 = await readMonthProjection(
        env1803.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const idx1803Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1803 = env1803.docs.get(idx1803Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1803.put(idx1803Path, {
        ...raw1803,
        days: {
          ...raw1803.days,
          '2026-09-02': { ...raw1803.days['2026-09-02'], categorized: null },
        },
      });
      await expect(
        saveCudyrCensusApproval({
          hospital: env1803.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env1803.hospital.firestore.runTransaction(fn),
          actor,
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            month: '2026-09',
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: mat1803.revision,
            operationId: '00000000-0000-4000-8000-000000180301',
            reason: 'Intento aprobación con categorized null R18-03.',
            days: Object.values(
              mat1803.days as Record<
                string,
                { date: string; revision: number; fingerprint: string }
              >
            )
              .sort((a, b) => a.date.localeCompare(b.date))
              .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint })),
          },
          now: () => nowOct.toISOString(),
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R18-05: A conforme day tampered to review: 1 MUST fail closed in recovery plan,', async () => {
      // R18-05: A `conforme` day tampered to `review: 1` MUST fail closed in recovery plan,
      // indicator, and Control (NEVER returning `dirty: false` or `ready`)!
      const env1805 = createControllableHospital();
      seedBedDay(env1805, '2026-09-01', 'ep-r1805', 'C2', '2026-09-04T18:00:00.000Z');
      await readMonthProjection(env1805.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx1805Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1805 = env1805.docs.get(idx1805Path)!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      env1805.put(idx1805Path, {
        ...raw1805,
        days: {
          ...raw1805.days,
          '2026-09-01': { ...raw1805.days['2026-09-01'], review: 1 },
        },
      });
      const plan1805 = await readRecoveryPlan(env1805.hospital, { dates: ['2026-09-01'] }, nowOct);
      expect(plan1805.days['2026-09-01'].state).not.toBe('conforme');
      expect(plan1805.days['2026-09-01'].dirty).toBe(true);
      const ind1805 = await readIndicatorSummary(
        env1805.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(ind1805.months['2026-09'].state).not.toBe('ready');
      await expect(
        readMonthProjection(env1805.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R18-06: Mutable day with corrupted revision (0, ’11’, 2.5, null) MUST fail closed', async () => {
      // R18-06: Mutable day with corrupted `revision` (`0`, `'11'`, `2.5`, `null`) MUST fail closed
      // with `data-loss` (NEVER publishing invalid revisions or throwing raw `ALREADY_EXISTS`)!
      for (const badRev of [0, '11', 2.5, null]) {
        const env1806 = createControllableHospital();
        await readMonthProjection(
          env1806.hospital,
          { month: '2026-09', detail: 'control' },
          nowOct
        );
        const idx1806Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
        const raw1806 = env1806.docs.get(idx1806Path)!.data as {
          days: Record<string, Record<string, unknown>>;
        };
        env1806.put(idx1806Path, {
          ...raw1806,
          days: {
            ...raw1806.days,
            '2026-09-01': { ...raw1806.days['2026-09-01'], revision: badRev },
          },
        });
        await expect(
          readMonthProjection(env1806.hospital, { month: '2026-09', detail: 'control' }, nowOct)
        ).rejects.toMatchObject({ code: 'data-loss' });
      }
    });

    it('R19-01: Official approval MUST fail closed with data-loss when a day’s index metadata has', async () => {
      // R19-01: Official approval MUST fail closed with `data-loss` when a day's index metadata has
      // `needsEloisa: true` OR non-boolean `approvable: 'yes'` (NEVER persisting an unreadable closure)!
      for (const badPatch of [{ needsEloisa: true }, { approvable: 'yes' }] as const) {
        const env1901 = createControllableHospital();
        seedBedDay(env1901, '2026-09-01', 'ep-r1901', 'C2', '2026-09-04T18:00:00.000Z');
        for (let d = 2; d <= 30; d += 1) {
          const iso = `2026-09-${String(d).padStart(2, '0')}`;
          env1901.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
            date: iso,
            lastUpdated: `${iso}T23:00:00.000Z`,
            beds: {},
            discharges: [],
            transfers: [],
            cma: [],
          });
        }
        const mat1901 = await readMonthProjection(
          env1901.hospital,
          { month: '2026-09', detail: 'control' },
          nowOct
        );
        const idx1901Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
        const raw1901 = env1901.docs.get(idx1901Path)!.data as {
          days: Record<string, Record<string, unknown>>;
        };
        env1901.put(idx1901Path, {
          ...raw1901,
          days: {
            ...raw1901.days,
            '2026-09-02': { ...raw1901.days['2026-09-02'], ...badPatch },
          },
        });
        await expect(
          saveCudyrCensusApproval({
            hospital: env1901.hospital,
            runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
              env1901.hospital.firestore.runTransaction(fn),
            actor,
            data: {
              schemaVersion: 1,
              action: 'approve_census',
              confirmed: true,
              month: '2026-09',
              policyVersion: 3,
              expectedRevision: 0,
              expectedMonthRevision: mat1901.revision,
              operationId: '00000000-0000-4000-8000-000000190101',
              reason: 'Intento aprobación con metadatos corruptos R19-01.',
              days: Object.values(
                mat1901.days as Record<
                  string,
                  { date: string; revision: number; fingerprint: string }
                >
              )
                .sort((a, b) => a.date.localeCompare(b.date))
                .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint })),
            },
            now: () => nowOct.toISOString(),
          })
        ).rejects.toMatchObject({ code: 'data-loss' });
      }
    });

    it('R19-05: A null persisted day entry MUST fail closed with data-loss (not ALREADY_EXISTS),', async () => {
      // R19-05: A `null` persisted day entry MUST fail closed with `data-loss` (not `ALREADY_EXISTS`),
      // and an out-of-window date with `revision: 0` MUST fail closed (never published as `unchanged`)!
      const env1905 = createControllableHospital();
      const midSep = new Date('2026-09-10T18:00:00.000Z');
      const mat1905 = await readMonthProjection(
        env1905.hospital,
        { month: '2026-09', detail: 'control' },
        midSep
      );
      const idx1905Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw1905 = structuredClone(env1905.docs.get(idx1905Path)!.data) as {
        days: Record<string, unknown>;
      };
      // Subcase A: `days['2026-09-01'] = null` while `days/2026-09-01_r1` already exists -> `data-loss`!
      env1905.put(idx1905Path, {
        ...raw1905,
        days: { ...raw1905.days, '2026-09-01': null },
      });
      await expect(
        readMonthProjection(env1905.hospital, { month: '2026-09', detail: 'control' }, midSep)
      ).rejects.toMatchObject({ code: 'data-loss' });
      // Subcase B: Out-of-window future date `2026-09-25` with `revision: 0` on `unchanged` request!
      const known1905 = Object.fromEntries(
        Object.entries(mat1905.days as Record<string, { revision: number }>).map(([d, v]) => [
          d,
          v.revision,
        ])
      );
      env1905.put(idx1905Path, {
        ...raw1905,
        days: {
          ...raw1905.days,
          '2026-09-25': { revision: 0, state: 'pending', fingerprint: 'f'.repeat(64) },
        },
      });
      await expect(
        readMonthProjection(
          env1905.hospital,
          {
            month: '2026-09',
            detail: 'control',
            knownRevision: mat1905.revision,
            knownDays: known1905,
          },
          midSep
        )
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R20-01: Adding an extraneous out-of-month null key (2026-10-01: null) to September’s', async () => {
      // R20-01: Adding an extraneous out-of-month `null` key (`2026-10-01: null`) to September's
      // index MUST make `saveCudyrCensusApproval` fail closed with `data-loss` (NEVER `persisted: true`)!
      const env2001 = createControllableHospital();
      seedBedDay(env2001, '2026-09-01', 'ep-r2001', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2001.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      const mat2001 = await readMonthProjection(
        env2001.hospital,
        { month: '2026-09', detail: 'control' },
        nowOct
      );
      const idx2001Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2001 = env2001.docs.get(idx2001Path)!.data as { days: Record<string, unknown> };
      env2001.put(idx2001Path, {
        ...raw2001,
        days: { ...raw2001.days, '2026-10-01': null },
      });
      await expect(
        saveCudyrCensusApproval({
          hospital: env2001.hospital,
          runTransaction: (fn: (tx: unknown) => Promise<unknown>) =>
            env2001.hospital.firestore.runTransaction(fn),
          actor,
          data: {
            schemaVersion: 1,
            action: 'approve_census',
            confirmed: true,
            month: '2026-09',
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: mat2001.revision,
            operationId: '00000000-0000-4000-8000-000000200101',
            reason: 'Intento aprobación con clave fuera de mes R20-01.',
            days: Object.values(
              mat2001.days as Record<
                string,
                { date: string; revision: number; fingerprint: string }
              >
            )
              .sort((a, b) => a.date.localeCompare(b.date))
              .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint })),
          },
          now: () => nowOct.toISOString(),
        })
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R20-03: Corrupting an out-of-month key inside cudyrMonths/2026-09 BETWEEN prepare and', async () => {
      // R20-03: Corrupting an out-of-month key inside `cudyrMonths/2026-09` BETWEEN prepare and
      // publish transaction (without bumping `revision`) MUST fail closed with `data-loss` inside tx!
      const env2003 = createControllableHospital();
      await readMonthProjection(
        env2003.hospital,
        { month: '2026-09', detail: 'control' },
        new Date('2026-09-02T18:00:00.000Z')
      );
      const idx2003Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const origRunTx2003 = env2003.hospital.firestore.runTransaction;
      env2003.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = env2003.docs.get(idx2003Path)!.data as { days: Record<string, unknown> };
        env2003.put(idx2003Path, { ...cur, days: { ...cur.days, '2026-10-01': null } });
        return origRunTx2003(fn);
      }) as typeof origRunTx2003;
      await expect(
        readMonthProjection(
          env2003.hospital,
          { month: '2026-09', detail: 'control' },
          new Date('2026-09-03T18:00:00.000Z')
        )
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R21-04: Index-only reconcile tx (reconcileConformeDependsInIndex recovering missing', async () => {
      // R21-04: Index-only reconcile tx (`reconcileConformeDependsInIndex` recovering missing
      // `contentDigest`) MUST validate ALL persisted keys inside tx and fail closed with `data-loss`
      // BEFORE writing when an extraneous `null` key is injected concurrently!
      const env2104 = createControllableHospital();
      seedBedDay(env2104, '2026-09-01', 'ep-r2104', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2104.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2104.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2104Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2104 = structuredClone(env2104.docs.get(idx2104Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2104 = raw2104.revision;
      delete raw2104.days['2026-09-01'].contentDigest;
      env2104.put(idx2104Path, raw2104);
      const origRunTx2104 = env2104.hospital.firestore.runTransaction;
      env2104.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = env2104.docs.get(idx2104Path)!.data as { days: Record<string, unknown> };
        env2104.put(idx2104Path, { ...cur, days: { ...cur.days, '2026-10-01': null } });
        return origRunTx2104(fn);
      }) as typeof origRunTx2104;
      await expect(
        readMonthProjection(env2104.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2104.docs.get(idx2104Path)!.data as { revision: number }).revision).toBe(
        origRev2104
      );
    });

    it('R22-02: Indicator refresh of an incomplete v3 month (m === throughMonth) MUST adopt a', async () => {
      // R22-02: Indicator refresh of an incomplete v3 month (`m === throughMonth`) MUST adopt a
      // concurrently published Policy v2 official report instead of falling back to the stale v3 index!
      const env2202 = createControllableHospital();
      for (let d = 1; d <= 3; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2202.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(
        env2202.hospital,
        { month: '2026-09', detail: 'control' },
        new Date('2026-09-03T18:00:00.000Z')
      );
      const v2Payload2202 = {
        schemaVersion: 1,
        policyVersion: 2,
        from: '2026-09-01',
        to: '2026-09-30',
        generatedAt: '2026-10-02T18:00:00.000Z',
        rows: [
          {
            key: '2026-09-01:ep-r2202',
            date: '2026-09-01',
            bedId: 'H1C1',
            bedName: 'H1C1',
            patientName: 'Paciente R2202',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'ep-r2202',
            eligibility: 'elegible',
            cudyrStatus: 'registrado',
            group: 'media',
            evaluation: { category: 'C2', source: 'Eloísa · informe mensual' },
          },
        ],
        coverage: [],
        observations: [],
        captures: [],
        corrections: [],
        dischargeAudit: [],
        issues: [],
      };
      const v2Src2202 = await sourceVersion(env2202.hospital, '2026-09');
      const v2Ver2202 = createHash('sha256')
        .update(JSON.stringify([v2Src2202, v2Payload2202]))
        .digest('hex');
      const v2Doc2202 = {
        schemaVersion: 1,
        policyVersion: 2,
        month: '2026-09',
        version: v2Ver2202,
        sourceVersion: v2Src2202,
        savedAt: '2026-10-02T18:00:00.000Z',
        encoding: 'gzip-base64',
        report: gzipSync(Buffer.from(JSON.stringify(v2Payload2202), 'utf8')).toString('base64'),
      };
      const origGetAll2202 = env2202.hospital.firestore.getAll;
      let injectedV22202 = false;
      env2202.hospital.firestore.getAll = (async (...refs: unknown[]) => {
        const snaps = await origGetAll2202(...refs);
        if (!injectedV22202) {
          injectedV22202 = true;
          env2202.put('hospitals/hanga_roa/cudyrOfficialReports/2026-09', v2Doc2202);
        }
        return snaps;
      }) as typeof origGetAll2202;
      const ind2202 = await readIndicatorSummary(
        env2202.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(ind2202.months['2026-09']).toMatchObject({
        state: 'ready',
        quality: 'Oficial',
        through: '2026-09-30',
        eligible: 1,
        categorized: 1,
      });
    });

    it('R22-03: Deleting a frozen conforme date key from cudyrMonths/2026-09 right BEFORE the', async () => {
      // R22-03: Deleting a frozen `conforme` date key from `cudyrMonths/2026-09` right BEFORE the
      // publish transaction (without bumping `revision`) MUST fail closed with `data-loss` instead
      // of publishing a 29-day revision 2!
      const env2203 = createControllableHospital();
      seedBedDay(env2203, '2026-09-01', 'ep-r2203', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2203.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2203.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2203Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      // Trigger rematerialization on 2026-09-20 (mark mutable/dirty or edit 2026-09-20 census).
      const idx2203Data = structuredClone(env2203.docs.get(idx2203Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2203 = idx2203Data.revision;
      idx2203Data.days['2026-09-20'].state = 'pending';
      idx2203Data.days['2026-09-20'].dirty = { kind: 'daily_record', operationId: 'op-r2203' };
      env2203.put(idx2203Path, idx2203Data);
      env2203.put('hospitals/hanga_roa/dailyRecords/2026-09-20', {
        date: '2026-09-20',
        lastUpdated: '2026-10-01T12:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      const origRunTx2203 = env2203.hospital.firestore.runTransaction;
      env2203.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2203.docs.get(idx2203Path)!.data) as {
          days: Record<string, unknown>;
        };
        delete cur.days['2026-09-01'];
        env2203.put(idx2203Path, cur);
        return origRunTx2203(fn);
      }) as typeof origRunTx2203;
      await expect(
        readMonthProjection(env2203.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2203.docs.get(idx2203Path)!.data as { revision: number }).revision).toBe(
        origRev2203
      );
    });

    it('R22-04: Part A (concurrent key deletion right before index-only reconcile tx) AND Part B', async () => {
      // R22-04: Part A (concurrent key deletion right before index-only reconcile tx) AND Part B
      // (key already missing before read while `_r1` immutable doc still exists) MUST BOTH throw
      // `data-loss` (never publishing 29 days and never leaking raw Firestore `ALREADY_EXISTS` code 6)!
      const env2204 = createControllableHospital();
      seedBedDay(env2204, '2026-09-01', 'ep-r2204', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2204.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2204.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2204Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2204 = structuredClone(env2204.docs.get(idx2204Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2204 = raw2204.revision;
      delete raw2204.days['2026-09-01'].contentDigest;
      env2204.put(idx2204Path, raw2204);
      const origRunTx2204 = env2204.hospital.firestore.runTransaction;
      env2204.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2204.docs.get(idx2204Path)!.data) as {
          days: Record<string, unknown>;
        };
        delete cur.days['2026-09-02'];
        env2204.put(idx2204Path, cur);
        return origRunTx2204(fn);
      }) as typeof origRunTx2204;
      await expect(
        readMonthProjection(env2204.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2204.docs.get(idx2204Path)!.data as { revision: number }).revision).toBe(
        origRev2204
      );

      // Part B: Restore `runTransaction` — index already misses `2026-09-02` while `2026-09-02_r1`
      // remains in Firestore -> MUST throw `data-loss` (NOT `ALREADY_EXISTS` code 6)!
      env2204.hospital.firestore.runTransaction = origRunTx2204;
      await expect(
        readMonthProjection(env2204.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R23-02: Unversioned flip of a conforme day’s state -> ’pending’ right before publish', async () => {
      // R23-02: Unversioned flip of a `conforme` day's `state` -> `'pending'` right before publish
      // tx MUST fail closed with `data-loss` (never reopening a frozen `conforme` day)!
      const env2302 = createControllableHospital();
      seedBedDay(env2302, '2026-09-01', 'ep-r2302', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2302.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2302.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2302Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2302 = structuredClone(env2302.docs.get(idx2302Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2302 = raw2302.revision;
      raw2302.days['2026-09-20'].state = 'pending';
      raw2302.days['2026-09-20'].dirty = { kind: 'daily_record', operationId: 'op-r2302' };
      env2302.put(idx2302Path, raw2302);
      const origRunTx2302 = env2302.hospital.firestore.runTransaction;
      env2302.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2302.docs.get(idx2302Path)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-01'].state = 'pending';
        env2302.put(idx2302Path, cur);
        return origRunTx2302(fn);
      }) as typeof origRunTx2302;
      await expect(
        readMonthProjection(env2302.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2302.docs.get(idx2302Path)!.data as { revision: number }).revision).toBe(
        origRev2302
      );
    });

    it('R23-03: Unversioned mutation of day 1’s eligible counter right before index-only reconcile', async () => {
      // R23-03: Unversioned mutation of day 1's `eligible` counter right before index-only reconcile
      // tx MUST fail closed with `data-loss` (never publishing corrupted counters to indicator)!
      const env2303 = createControllableHospital();
      seedBedDay(env2303, '2026-09-01', 'ep-r2303', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2303.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2303.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2303Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2303 = structuredClone(env2303.docs.get(idx2303Path)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      const origRev2303 = raw2303.revision;
      delete raw2303.days['2026-09-02'].contentDigest;
      env2303.put(idx2303Path, raw2303);
      const origRunTx2303 = env2303.hospital.firestore.runTransaction;
      env2303.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2303.docs.get(idx2303Path)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-01'].eligible = 9;
        env2303.put(idx2303Path, cur);
        return origRunTx2303(fn);
      }) as typeof origRunTx2303;
      await expect(
        readMonthProjection(env2303.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect((env2303.docs.get(idx2303Path)!.data as { revision: number }).revision).toBe(
        origRev2303
      );
    });

    it('R23-04: Unversioned injection of a new date key (2026-09-04) right before publish tx MUST', async () => {
      // R23-04: Unversioned injection of a new date key (`2026-09-04`) right before publish tx MUST
      // fail closed with `data-loss` (never creating `_r2` without `_r1`)!
      const env2304 = createControllableHospital();
      for (let d = 1; d <= 4; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2304.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(
        env2304.hospital,
        { month: '2026-09', detail: 'control' },
        new Date('2026-09-03T18:00:00.000Z')
      );
      const idx2304Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const origRunTx2304 = env2304.hospital.firestore.runTransaction;
      env2304.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2304.docs.get(idx2304Path)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-04'] = structuredClone(cur.days['2026-09-01']);
        env2304.put(idx2304Path, cur);
        return origRunTx2304(fn);
      }) as typeof origRunTx2304;
      await expect(
        readMonthProjection(
          env2304.hospital,
          { month: '2026-09', detail: 'control' },
          new Date('2026-09-04T18:00:00.000Z')
        )
      ).rejects.toMatchObject({ code: 'data-loss' });
      expect(env2304.docs.has('hospitals/hanga_roa/cudyrMonths/2026-09/days/2026-09-04_r2')).toBe(
        false
      );
    });

    it('R24-01: Simultaneous monthGuard_2026-09 token bump alongside an unversioned index.days', async () => {
      // R24-01: Simultaneous `monthGuard_2026-09` token bump alongside an unversioned `index.days`
      // mutation MUST still fail closed immediately with `data-loss` (NEVER returning `{ conflict: true }`
      // and adopting the corrupted index on retry) in BOTH publish tx AND index-only reconcile tx!
      const env2401a = createControllableHospital();
      seedBedDay(env2401a, '2026-09-01', 'ep-r2401a', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2401a.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2401a.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2401aPath = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2401a = structuredClone(env2401a.docs.get(idx2401aPath)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      raw2401a.days['2026-09-20'].state = 'pending';
      raw2401a.days['2026-09-20'].dirty = { kind: 'daily_record', operationId: 'op-r2401a' };
      env2401a.put(idx2401aPath, raw2401a);
      const origRunTx2401a = env2401a.hospital.firestore.runTransaction;
      env2401a.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2401a.docs.get(idx2401aPath)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-01'].state = 'pending';
        env2401a.put(idx2401aPath, cur);
        env2401a.put('hospitals/hanga_roa/cudyrArchiveVersions/monthGuard_2026-09', {
          token: 'guard-bumped-r2401a',
        });
        return origRunTx2401a(fn);
      }) as typeof origRunTx2401a;
      await expect(
        readMonthProjection(env2401a.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });

      // Variant B: Index-only reconcile tx + simultaneous guard bump + unversioned counter mutation
      const env2401b = createControllableHospital();
      seedBedDay(env2401b, '2026-09-01', 'ep-r2401b', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2401b.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2401b.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const idx2401bPath = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const raw2401b = structuredClone(env2401b.docs.get(idx2401bPath)!.data) as {
        revision: number;
        days: Record<string, Record<string, unknown>>;
      };
      delete raw2401b.days['2026-09-02'].contentDigest;
      env2401b.put(idx2401bPath, raw2401b);
      const origRunTx2401b = env2401b.hospital.firestore.runTransaction;
      env2401b.hospital.firestore.runTransaction = (async (
        fn: (tx: unknown) => Promise<unknown>
      ) => {
        const cur = structuredClone(env2401b.docs.get(idx2401bPath)!.data) as {
          days: Record<string, Record<string, unknown>>;
        };
        cur.days['2026-09-01'].eligible = 9;
        env2401b.put(idx2401bPath, cur);
        env2401b.put('hospitals/hanga_roa/cudyrArchiveVersions/monthGuard_2026-09', {
          token: 'guard-bumped-r2401b',
        });
        return origRunTx2401b(fn);
      }) as typeof origRunTx2401b;
      await expect(
        readMonthProjection(env2401b.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
    });

    it('R25-02: Tampering ONLY index.days[’2026-09-01’].eligible (1 -> 9) without bumping revision', async () => {
      // R25-02: Tampering ONLY `index.days['2026-09-01'].eligible` (1 -> 9) without bumping revision
      // MUST be rejected by `summaryDigest` in BOTH `readIndicatorSummary` (throughMonth=Sep -> data-loss,
      // throughMonth=Oct -> Sep missing, NEVER `state: 'ready', eligible: 9`) AND `readMonthProjection`!
      const env2502 = createControllableHospital();
      seedBedDay(env2502, '2026-09-01', 'ep-r2502', 'C2', '2026-09-04T18:00:00.000Z');
      for (let d = 2; d <= 30; d += 1) {
        const iso = `2026-09-${String(d).padStart(2, '0')}`;
        env2502.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      await readMonthProjection(env2502.hospital, { month: '2026-09', detail: 'control' }, nowOct);
      const indBefore2502 = await readIndicatorSummary(
        env2502.hospital,
        { throughMonth: '2026-09' },
        nowOct
      );
      expect(indBefore2502.months['2026-09']).toMatchObject({
        state: 'ready',
        eligible: 1,
        categorized: 1,
      });
      const idx2502Path = 'hospitals/hanga_roa/cudyrMonths/2026-09';
      const tampered2502 = structuredClone(env2502.docs.get(idx2502Path)!.data) as {
        days: Record<string, Record<string, unknown>>;
      };
      tampered2502.days['2026-09-01'].eligible = 9;
      env2502.put(idx2502Path, tampered2502);
      await expect(
        readIndicatorSummary(env2502.hospital, { throughMonth: '2026-09' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });
      const indOct2502 = await readIndicatorSummary(
        env2502.hospital,
        { throughMonth: '2026-10' },
        nowOct
      );
      expect(indOct2502.months['2026-09'].state).toBe('missing');
      await expect(
        readMonthProjection(env2502.hospital, { month: '2026-09', detail: 'control' }, nowOct)
      ).rejects.toMatchObject({ code: 'data-loss' });

      // R26-06: `readRecoveryPlan` MUST also validate `summaryDigest` and NEVER trust a tampered
      // `conforme` day (`eligible: 1 -> 9`) as `conforme, dirty: false`!
      const plan2606 = await readRecoveryPlan(env2502.hospital, { month: '2026-09' }, nowOct);
      expect(plan2606.days['2026-09-01']).toMatchObject({
        date: '2026-09-01',
        state: 'unmaterialized',
        dirty: true,
        revision: 0,
      });
    });

    it('R26-01: Approving a reconstructed day (pending -> conforme, censusAccepted: false -> true)', async () => {
      // R26-01: Approving a reconstructed day (`pending` -> `conforme`, `censusAccepted: false -> true`)
      // via `approveCudyrMonthV3InTx` MUST recompute `summaryDigest` inside the same transaction so
      // `readMonthProjection(control)`, `readMonthProjection(full)`, AND `readIndicatorSummary` ALL
      // succeed with official closure intact (never failing with `data-loss`).
      const env2601 = createControllableHospital();
      for (let d = 1; d <= 31; d += 1) {
        if (d === 30) continue;
        const iso = `2026-08-${String(d).padStart(2, '0')}`;
        env2601.put(`hospitals/hanga_roa/dailyRecords/${iso}`, {
          date: iso,
          lastUpdated: `${iso}T23:00:00.000Z`,
          beds: {},
          discharges: [],
          transfers: [],
          cma: [],
        });
      }
      env2601.put('hospitals/hanga_roa/dailyRecords/2026-09-01', {
        date: '2026-09-01',
        lastUpdated: '2026-09-01T23:00:00.000Z',
        beds: {},
        discharges: [],
        transfers: [],
        cma: [],
      });
      env2601.put('hospitals/hanga_roa/cudyrVerifiedContexts/2026-08', {
        schemaVersion: 1,
        month: '2026-08',
        revision: 0,
        verification: 'reviewed_documentary_context',
        entries: [],
        reconstructedDays: [
          { date: '2026-08-30', reason: 'Reconstruido R26-01', evidenceHashes: [] },
        ],
      });
      const nowSep2601 = new Date('2026-09-05T19:00:00.000Z');
      const pre2601 = await readMonthProjection(
        env2601.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep2601
      );
      expect(pre2601.days['2026-08-30'].state).toBe('pending');
      expect(pre2601.days['2026-08-30'].censusAccepted).toBe(false);
      expect(pre2601.days['2026-08-30'].approvable).toBe(true);
      const {
        hasValidSummaryDigest: checkSummaryDigest26,
      } = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');
      const idx2601Before = env2601.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      expect(checkSummaryDigest26('2026-08', '2026-08-30', idx2601Before.days['2026-08-30'])).toBe(
        true
      );
      const days2601 = Array.from({ length: 31 }, (_, i) => {
        const iso = `2026-08-${String(i + 1).padStart(2, '0')}`;
        return {
          date: iso,
          revision: pre2601.days[iso].revision,
          fingerprint: pre2601.days[iso].fingerprint,
        };
      });
      const approved2601 = (await env2601.hospital.firestore.runTransaction((tx: unknown) =>
        approveCudyrMonthV3InTx({
          tx,
          hospital: env2601.hospital,
          input: {
            month: '2026-08',
            days: days2601,
            policyVersion: 3,
            expectedRevision: 0,
            expectedMonthRevision: pre2601.revision,
            reason: 'Cierre oficial R26-01 con día reconstruido.',
            operationId: 'op-r2601-000000000001',
          },
          reviewRef: env2601.hospital.collection('cudyrVerifiedContexts').doc('2026-08'),
          auditRef: env2601.hospital
            .collection('cudyrVerifiedContexts')
            .doc('2026-08')
            .collection('revisions')
            .doc('f'.repeat(64)),
          requestHash: 'e'.repeat(64),
          actor: { uid: 'u-r2601', email: 'n@example.com', name: 'Nurse', role: 'nurse_hospital' },
          now: '2026-09-05T19:05:00.000Z',
        })
      )) as { persisted: boolean; officialVersion: string };
      expect(approved2601.persisted).toBe(true);
      const idx2601After = env2601.docs.get('hospitals/hanga_roa/cudyrMonths/2026-08')!.data as {
        days: Record<string, Record<string, unknown>>;
      };
      expect(idx2601After.days['2026-08-30'].state).toBe('conforme');
      expect(idx2601After.days['2026-08-30'].censusAccepted).toBe(true);
      expect(checkSummaryDigest26('2026-08', '2026-08-30', idx2601After.days['2026-08-30'])).toBe(
        true
      );
      const ctrl2601 = await readMonthProjection(
        env2601.hospital,
        { month: '2026-08', detail: 'control' },
        nowSep2601
      );
      expect(ctrl2601.readIncomplete).toBe(false);
      expect(ctrl2601.official?.version).toBe(approved2601.officialVersion);
      const full2601 = await readMonthProjection(
        env2601.hospital,
        { month: '2026-08', detail: 'full' },
        nowSep2601
      );
      expect(full2601.readIncomplete).toBe(false);
      expect(full2601.official?.version).toBe(approved2601.officialVersion);
      const ind2601 = await readIndicatorSummary(
        env2601.hospital,
        { throughMonth: '2026-08' },
        nowSep2601
      );
      expect(ind2601.months['2026-08']).toMatchObject({
        state: 'ready',
        quality: 'Oficial',
        through: '2026-08-31',
      });
    });
  });
});
