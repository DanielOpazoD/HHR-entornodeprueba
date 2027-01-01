import { createRequire } from 'node:module';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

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
const { sourceVersion } = require('../../../functions/lib/cudyr/cudyrOfficialReportStore.js');
const {
  acquireColdMaterializationSlot,
  createDayEvidenceCache,
  collectDayEvidenceRefs,
  hasMismatchedDayEvidenceDocs,
} = require('../../../functions/lib/cudyr/cudyrDayEvidenceCache.js');
const {
  verifyCaptureObservationsForDate,
} = require('../../../functions/lib/cudyr/cudyrEvidenceValidators.js');
const {
  pruneSupersededDayRevisions,
} = require('../../../functions/lib/cudyr/cudyrMonthPayloadCodec.js');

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

  it('plans recovery only for non-conforme days needing Eloísa', async () => {
    const env = createControllableHospital();
    seedDay(env, '2026-08-01', 'ep-plan-1');
    env.put('hospitals/hanga_roa/dailyRecords/2026-08-02', {
      date: '2026-08-02',
      lastUpdated: '2026-08-02T23:00:00.000Z',
      beds: {
        R1: {
          bedId: 'R1',
          patientName: 'Paciente Pendiente',
          rut: '44.444.444-4',
          documentType: 'RUT',
          clinicalEpisodeId: 'ep-plan-2',
          bedMode: 'Cama',
          admissionDate: '2026-08-01',
          admissionTime: '08:00',
        },
      },
      discharges: [],
      transfers: [],
      cma: [],
    });

    await readMonthProjection(
      env.hospital,
      { month: '2026-08', detail: 'control' },
      new Date('2026-08-04T19:00:00.000Z')
    );

    const plan = await readRecoveryPlan(
      env.hospital,
      { dates: ['2026-08-01', '2026-08-02'] },
      new Date('2026-08-04T19:00:00.000Z')
    );
    expect(plan.days['2026-08-01'].state).toBe('conforme');
    expect(plan.days['2026-08-01'].needsEloisa).toBe(false);
    expect(plan.days['2026-08-02'].state).toBe('pending');
    expect(plan.days['2026-08-02'].needsEloisa).toBe(true);
  });

  it('produces byte-for-byte identical evidence refs and capture checks with createDayEvidenceCache', () => {
    const observations = [
      {
        id: 'obs-1',
        censusDate: '2026-08-01',
        lastVerifiedAt: '2026-08-02T00:00:00Z',
        lastVerifiedRunId: 'r1',
        evaluation: { clinicalEpisodeId: 'ep-1', category: 'C2' },
        captureContexts: [],
      },
      {
        id: 'obs-next-rut',
        censusDate: '2026-08-02',
        lastVerifiedAt: '2026-08-02T12:00:00Z',
        lastVerifiedRunId: 'r2',
        evaluation: { clinicalEpisodeId: 'ep-other', category: 'C3' },
        captureContexts: [{ rut: '11.111.111-1', section: 'beds' }],
      },
      {
        id: 'obs-move',
        censusDate: '2026-08-05',
        lastVerifiedAt: '2026-08-05T12:00:00Z',
        lastVerifiedRunId: 'r3',
        evaluation: { clinicalEpisodeId: 'ep-1', category: 'C2' },
        captureContexts: [{ clinicalEpisodeId: 'ep-1', section: 'discharges' }],
      },
      {
        id: 'obs-synth',
        _fromDailyRecord: true,
        censusDate: '2026-08-01',
        evaluation: { clinicalEpisodeId: 'ep-1', category: 'C2' },
      },
    ];
    const extraObs = {
      id: 'obs-extra',
      censusDate: '2026-07-31',
      lastVerifiedAt: '2026-08-01T00:00:00Z',
      lastVerifiedRunId: 'r0',
      evaluation: { clinicalEpisodeId: 'ep-1', category: 'C1' },
      captureContexts: [],
    };
    const allCaptureObsById = new Map<string, Record<string, unknown>>([
      ['obs-1', observations[0]],
      ['obs-extra', extraObs],
    ]);
    const captures = [
      {
        id: 'cap-1',
        censusDate: '2026-08-01',
        observationIds: ['obs-1'],
        capture: {
          clinicalEpisodeId: 'ep-1',
          status: 'observed',
          totalParts: 1,
          totalEvaluations: 1,
        },
      },
      {
        id: 'cap-ep-later',
        censusDate: '2026-08-03',
        observationIds: ['obs-extra'],
        capture: {
          clinicalEpisodeId: 'ep-1',
          status: 'observed',
          totalParts: 1,
          totalEvaluations: 1,
        },
      },
    ];
    const supplements = [
      {
        id: 'supp-1',
        month: '2026-08',
        contentId: 'c1',
        report: { month: '2026-08', patients: [] },
      },
    ];
    const corrections = [
      {
        clinicalEpisodeId: 'ep-1',
        revision: 1,
        operationId: 'op-1',
        actualDischarge: '2026-08-05',
      },
    ];
    const dischargeAudit = [{ id: 'aud-1', clinicalEpisodeId: 'ep-1', revision: 1 }];
    const censusSources = [{ id: 'cs-1', date: '2026-08-01', fileHash: 'h1' }];
    const dayRows = [
      {
        date: '2026-08-01',
        clinicalEpisodeId: 'ep-1',
        rut: '11.111.111-1',
        evaluation: { observationId: 'obs-1' },
        monthlyEvidence: { reportId: 'supp-1' },
      },
    ];
    const dayCoverage = { date: '2026-08-01', state: 'disponible' };
    const reviews = [{ revision: 2, entries: [], reconstructedDays: [] }];

    const cache = createDayEvidenceCache({
      observations,
      allCaptureObsById,
      captures,
      corrections,
      dischargeAudit,
      supplements,
      censusSources,
    });

    const uncachedRefs = collectDayEvidenceRefs({
      date: '2026-08-01',
      dayRows,
      dayCoverage,
      observations,
      allCaptureObsById,
      captures,
      corrections,
      dischargeAudit,
      supplements,
      censusSources,
      reviews,
    });
    const cachedRefs = collectDayEvidenceRefs({
      date: '2026-08-01',
      dayRows,
      dayCoverage,
      observations,
      allCaptureObsById,
      captures,
      corrections,
      dischargeAudit,
      supplements,
      censusSources,
      reviews,
      evidenceCache: cache,
    });
    expect(cachedRefs).toEqual(uncachedRefs);

    const dayEpSet = new Set(['ep-1']);
    expect(
      verifyCaptureObservationsForDate({
        date: '2026-08-01',
        dayEpSet,
        captures,
        obsById: allCaptureObsById,
        evidenceCache: cache,
      })
    ).toBe(
      verifyCaptureObservationsForDate({
        date: '2026-08-01',
        dayEpSet,
        captures,
        obsById: allCaptureObsById,
      })
    );
    expect(
      hasMismatchedDayEvidenceDocs({
        date: '2026-08-01',
        dayRows,
        observations,
        allCaptureObsById,
        captures,
        evidenceCache: cache,
      })
    ).toBe(false);
  });

  it('coalesces concurrent cold materialization slots and always releases on failure', async () => {
    const key = 'hospitals/hanga_roa:2026-12-slot-test';
    const owner = await acquireColdMaterializationSlot(key, false);
    expect(owner.waited).toBe(false);
    expect(typeof owner.release).toBe('function');

    let waiterResolved = false;
    const waiterPromise = acquireColdMaterializationSlot(key, false).then((slot: unknown) => {
      waiterResolved = true;
      return slot;
    });
    await Promise.resolve();
    expect(waiterResolved).toBe(false);

    // Releasing (as in finally after commit or throw) unblocks the waiter and frees the key.
    owner.release();
    const waiterSlot = await waiterPromise;
    expect(waiterSlot).toEqual({ waited: true, release: null });

    // After release, a subsequent cold caller can claim the slot cleanly without blocking.
    const nextOwner = await acquireColdMaterializationSlot(key, false);
    expect(nextOwner.waited).toBe(false);
    nextOwner.release();
  });

  it('prunes superseded day revisions <= revision - 2 while keeping revision and revision - 1 intact', async () => {
    const deleted: string[] = [];
    const hospital = {
      collection: () => ({
        doc: (month: string) => ({
          collection: () => ({
            doc: (id: string) => ({
              delete: async () => {
                if (id === '2026-08-01_r1') throw new Error('already-gone');
                deleted.push(`${month}/${id}`);
              },
            }),
          }),
        }),
      }),
    };
    await pruneSupersededDayRevisions(hospital, '2026-08', [
      { date: '2026-08-01', revision: 4 },
      { date: '2026-08-02', revision: 2 },
    ]);
    // Keeps _r3 and _r4 for day 1 (and all revisions for day 2 at _r2); ignores failed delete of _r1.
    expect(deleted).toEqual(['2026-08/2026-08-01_r2']);
  });
});
