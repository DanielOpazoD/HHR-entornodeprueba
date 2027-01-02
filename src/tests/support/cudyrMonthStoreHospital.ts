import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { gunzipSync, gzipSync } from 'node:zlib';
import { supplementBytes, supplementRequest } from '@/tests/fixtures/cudyrSupplementFixture';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');
const { approveCudyrMonthV3InTx } = require('../../../functions/lib/cudyr/cudyrMonthQueries.js');
const {
  readMonthIndicesForDatesInTx,
  applyDirtyMarksToMonthsInTx,
} = require('../../../functions/lib/cudyr/cudyrMonthInvalidation.js');
const { saveCudyrExclusion } = require('../../../functions/lib/cudyr/cudyrExclusionStore.js');
const {
  saveCudyrCensusApproval,
} = require('../../../functions/lib/cudyr/cudyrCensusApprovalStore.js');
const { sourceVersion } = require('../../../functions/lib/cudyr/cudyrOfficialReportStore.js');
const { saveCudyrSupplement } = require('../../../functions/lib/cudyr/cudyrSupplementStore.js');
const { saveDischargeCorrection } = require('../../../functions/lib/cudyr/cudyrDischargeStore.js');
const {
  createCudyrHistoryFunctions,
} = require('../../../functions/lib/cudyr/cudyrHistoryFunctions.js');

export interface StoredDoc {
  data: Record<string, unknown>;
  updateTime: { seconds: number; nanoseconds: number };
}

/** Deterministic in-memory Firestore double with controllable mid-prepare hooks. */
export function createControllableHospital() {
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

export const seedDay = (
  env: ControllableHospitalEnv,
  date: string,
  episodeId: string,
  category = 'C2',
  observedAt = '2026-08-03T18:00:00.000Z'
) => {
  seedSingleBedDay(env, date, episodeId, {
    patientName: 'Paciente Concurrencia',
    pathology: 'Diagnóstico prueba',
  });
  const obsId = `obs-${date}`;
  putCudyrObservation(env, obsId, {
    eventKey: `ev-${date}`,
    censusDate: date,
    firstCapturedBy: 'nurse@example.com',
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
  putCompleteCapture(env, `cap-${date}`, {
    censusDate: date,
    clinicalEpisodeId: episodeId,
    observationIds: [obsId],
    observedAt,
    receivedBy: 'nurse@example.com',
    captureId: `cg-${date}`,
  });
};

export interface SeedObservedBedDayOptions {
  recordedAt?: string;
  source?: string;
  patientNamePrefix?: string;
  admissionDate?: string;
  includeSourceEvaluationId?: boolean;
  includeClinicalMetadata?: boolean;
  includeBedCaptureContext?: boolean;
}

/**
 * Seeds a single-bed dailyRecord plus its matching cudyrHistory observation and cudyrCaptures run
 * keyed by `(episodeId, date)`. Shared by Round 11–26 CUDYR month-store invariant suites.
 */
export const seedObservedBedDay = (
  env: ReturnType<typeof createControllableHospital>,
  date: string,
  episodeId: string,
  category: string,
  observedAt: string,
  options: SeedObservedBedDayOptions = {}
) => {
  const {
    recordedAt = `${date}T22:00:00-05:00`,
    source = 'Eloísa · Gestión de Camas',
    patientNamePrefix = 'Paciente',
    admissionDate = '2026-07-01',
    includeSourceEvaluationId = false,
    includeClinicalMetadata = false,
    includeBedCaptureContext = true,
  } = options;
  const obsId = `obs-${episodeId}-${date}`;
  const capId = `cap-${episodeId}-${date}`;
  const patientName = `${patientNamePrefix} ${episodeId}`;
  env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
    date,
    lastUpdated: `${date}T23:00:00.000Z`,
    beds: {
      R1: {
        ...(includeBedCaptureContext ? { bedId: 'R1', documentType: 'RUT' } : {}),
        patientName,
        rut: '11.111.111-1',
        clinicalEpisodeId: episodeId,
        bedMode: 'Cama',
        admissionDate,
        admissionTime: '08:00',
        ...(includeClinicalMetadata ? { pathology: 'Dx', specialty: 'Medicina Interna' } : {}),
      },
    },
    discharges: [],
    transfers: [],
    cma: [],
  });
  env.put(`hospitals/hanga_roa/cudyrHistory/${obsId}`, {
    id: obsId,
    eventKey: includeSourceEvaluationId ? `ev-${episodeId}-${date}` : `ev-${obsId}`,
    censusDate: date,
    captureCensusDate: date,
    ...(includeSourceEvaluationId
      ? { firstCapturedAt: observedAt, lastVerifiedAt: observedAt }
      : {}),
    captureContexts: [
      {
        clinicalEpisodeId: episodeId,
        rut: '11.111.111-1',
        patientName,
        ...(includeBedCaptureContext ? { section: 'census', bedId: 'R1', bedName: 'R1' } : {}),
      },
    ],
    evaluation: {
      clinicalEpisodeId: episodeId,
      ...(includeSourceEvaluationId ? { sourceEvaluationId: `s-${episodeId}-${date}` } : {}),
      source,
      category,
      recordedAt,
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
      id: `run-${includeSourceEvaluationId ? `${episodeId}-${date}` : capId}`,
      clinicalEpisodeId: episodeId,
      status: 'observed',
      metadataStatus: 'complete',
      observedAt,
      part: 0,
      totalParts: 1,
      totalEvaluations: 1,
    },
  });
};

export type ControllableHospitalEnv = ReturnType<typeof createControllableHospital>;

export const putDailyRecord = (
  env: ControllableHospitalEnv,
  date: string,
  overrides: Record<string, unknown> = {}
) =>
  env.put(`hospitals/hanga_roa/dailyRecords/${date}`, {
    date,
    lastUpdated: `${date}T23:00:00.000Z`,
    beds: {},
    discharges: [],
    transfers: [],
    cma: [],
    ...overrides,
  });

export const buildBedOccupant = (
  clinicalEpisodeId: string,
  overrides: Record<string, unknown> = {}
) => ({
  bedId: 'R1',
  patientName: 'Paciente Prueba',
  rut: '11.111.111-1',
  documentType: 'RUT',
  clinicalEpisodeId,
  bedMode: 'Cama',
  admissionDate: '2026-08-01',
  admissionTime: '08:00',
  ...overrides,
});

export const putCudyrObservation = (
  env: ControllableHospitalEnv,
  id: string,
  data: {
    censusDate: string;
    eventKey?: string;
    firstCapturedAt?: string;
    lastVerifiedAt?: string;
    firstCapturedBy?: string;
    firstCaptureRunId?: string;
    lastVerifiedRunId?: string;
    captureCensusDate?: string;
    captureContexts?: unknown[];
    evaluation: Record<string, unknown>;
    [key: string]: unknown;
  }
) => {
  const {
    censusDate,
    eventKey = `ev-${id}`,
    firstCapturedAt = `${censusDate}T23:30:00.000Z`,
    lastVerifiedAt = firstCapturedAt,
    firstCapturedBy = 'n@example.com',
    firstCaptureRunId = 'run-1',
    lastVerifiedRunId = firstCaptureRunId,
    captureCensusDate = censusDate,
    captureContexts = [],
    evaluation,
    ...rest
  } = data;
  env.put(`hospitals/hanga_roa/cudyrHistory/${id}`, {
    schemaVersion: 1,
    id,
    eventKey,
    censusDate,
    attributionRule: 'hhr-night-v1',
    firstCapturedAt,
    lastVerifiedAt,
    firstCapturedBy,
    firstCaptureRunId,
    lastVerifiedRunId,
    captureCensusDate,
    captureContexts,
    evaluation,
    ...rest,
  });
};

export const putCudyrCapture = (
  env: ControllableHospitalEnv,
  id: string,
  data: {
    censusDate: string;
    observationIds: string[];
    receivedAt: string;
    receivedBy?: string;
    verifiedRunId?: string;
    captureContexts?: unknown[];
    capture: Record<string, unknown>;
    minimal?: boolean;
    [key: string]: unknown;
  }
) => {
  const {
    censusDate,
    observationIds,
    receivedAt,
    receivedBy = 'n@example.com',
    verifiedRunId = 'run-1',
    captureContexts = [],
    capture,
    minimal = false,
    ...rest
  } = data;
  const doc = minimal
    ? { id, censusDate, observationIds, receivedAt, captureContexts, capture, ...rest }
    : {
        schemaVersion: 1,
        id,
        censusDate,
        observationIds,
        receivedAt,
        receivedBy,
        verifiedRunId,
        captureContexts,
        capture,
        ...rest,
      };
  env.put(`hospitals/hanga_roa/cudyrCaptures/${id}`, doc);
};

export const readControlMonth = (
  hospital: ControllableHospitalEnv['hospital'],
  month: string,
  now: Date | (() => Date)
) => readMonthProjection(hospital, { month, detail: 'control' }, now);

export const readFullMonth = (
  hospital: ControllableHospitalEnv['hospital'],
  month: string,
  now: Date | (() => Date)
) => readMonthProjection(hospital, { month, detail: 'full' }, now);

export interface CudyrTestActor {
  uid: string;
  email: string;
  name: string;
  role: string;
}

export interface MonthIndexDayEntry extends Record<string, unknown> {
  date?: string;
  revision?: number;
  fingerprint?: string;
  state?: string;
  eligible?: number;
  categorized?: number;
  review?: number;
  excluded?: number;
  approvable?: boolean;
  needsEloisa?: boolean;
  contentDigest?: string;
  summaryDigest?: string;
  dirty?: Record<string, unknown>;
  approved?: Record<string, unknown>;
}

export interface MonthIndexDoc extends Record<string, unknown> {
  month: string;
  revision: number;
  official?: Record<string, unknown>;
  days: Record<string, MonthIndexDayEntry | null>;
}

export const HOSPITAL_PATH = 'hospitals/hanga_roa';
export const NURSE_ACTOR: CudyrTestActor = {
  uid: 'u1',
  email: 'n@example.com',
  name: 'Nurse',
  role: 'nurse_hospital',
};
export const ADMIN_ACTOR: CudyrTestActor = {
  uid: 'admin-1',
  email: 'a@example.com',
  name: 'Admin',
  role: 'admin',
};

export const dailyRecordPath = (date: string) => `${HOSPITAL_PATH}/dailyRecords/${date}`;
export const monthIndexPath = (month: string) => `${HOSPITAL_PATH}/cudyrMonths/${month}`;
export const dayRevisionPath = (month: string, date: string, revision: number) =>
  `${HOSPITAL_PATH}/cudyrMonths/${month}/days/${date}_r${revision}`;
export const observationPath = (id: string) => `${HOSPITAL_PATH}/cudyrHistory/${id}`;
export const capturePath = (id: string) => `${HOSPITAL_PATH}/cudyrCaptures/${id}`;
export const verifiedContextPath = (month: string) =>
  `${HOSPITAL_PATH}/cudyrVerifiedContexts/${month}`;
export const officialReportPath = (month: string) =>
  `${HOSPITAL_PATH}/cudyrOfficialReports/${month}`;
export const monthGuardPath = (month: string) =>
  `${HOSPITAL_PATH}/cudyrArchiveVersions/monthGuard_${month}`;

export const daysInMonth = (month: string): number => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
};

export const formatMonthDate = (month: string, day: number) =>
  `${month}-${String(day).padStart(2, '0')}`;

export const findDocPath = (env: ControllableHospitalEnv, substring: string): string => {
  const found = [...env.docs.keys()].find(k => k.includes(substring));
  if (!found) throw new Error(`Missing test doc matching "${substring}"`);
  return found;
};

export const runHospitalTx = <T = unknown>(
  env: ControllableHospitalEnv,
  fn: (tx: unknown) => Promise<T>
): Promise<T> => env.hospital.firestore.runTransaction(fn) as Promise<T>;

export const seedEmptyMonthDays = (
  env: ControllableHospitalEnv,
  month: string,
  opts: {
    from?: number;
    to?: number;
    skip?: number[];
    overridesByDate?: Record<string, Record<string, unknown>>;
  } = {}
) => {
  const skipSet = new Set(opts.skip ?? []);
  for (let d = opts.from ?? 1, end = opts.to ?? daysInMonth(month); d <= end; d += 1) {
    if (skipSet.has(d)) continue;
    const date = formatMonthDate(month, d);
    putDailyRecord(env, date, opts.overridesByDate?.[date]);
  }
};

export const seedFullMonth = (
  env: ControllableHospitalEnv,
  month: string,
  episodeId: string,
  opts: { from?: number; to?: number; category?: string; observedAt?: string } = {}
) => {
  for (let d = opts.from ?? 1, end = opts.to ?? daysInMonth(month); d <= end; d += 1) {
    seedDay(
      env,
      formatMonthDate(month, d),
      episodeId,
      opts.category ?? 'C2',
      opts.observedAt ?? '2026-10-05T18:00:00.000Z'
    );
  }
};

export const seedIntegrityBedDay = (
  env: ControllableHospitalEnv,
  date: string,
  episodeId: string,
  category: string,
  observedAt: string,
  recordedAt = `${date}T21:00:00-05:00`
) =>
  seedObservedBedDay(env, date, episodeId, category, observedAt, {
    recordedAt,
    source: 'gestion_camas',
    patientNamePrefix: 'Pac',
    admissionDate: date,
    includeSourceEvaluationId: true,
    includeClinicalMetadata: true,
    includeBedCaptureContext: false,
  });

export const seedObservedMonth = (
  env: ControllableHospitalEnv,
  month: string,
  episodeId: string,
  observedAt: string,
  opts: { category?: string; mode?: 'standard' | 'integrity' | 'day'; recordedAt?: string } = {}
) => {
  const firstDate = `${month}-01`;
  const category = opts.category ?? 'C2';
  if (opts.mode === 'integrity') {
    seedIntegrityBedDay(env, firstDate, episodeId, category, observedAt, opts.recordedAt);
  } else if (opts.mode === 'day') {
    seedDay(env, firstDate, episodeId, category, observedAt);
  } else {
    seedObservedBedDay(env, firstDate, episodeId, category, observedAt, {
      recordedAt: opts.recordedAt,
    });
  }
  seedEmptyMonthDays(env, month, { from: 2 });
};

export const seedSingleBedDay = (
  env: ControllableHospitalEnv,
  date: string,
  clinicalEpisodeId: string,
  occupantOverrides: Record<string, unknown> = {},
  recordOverrides: Record<string, unknown> = {}
) => {
  const bedId = String(occupantOverrides.bedId ?? 'R1');
  putDailyRecord(env, date, {
    beds: { [bedId]: buildBedOccupant(clinicalEpisodeId, { bedId, ...occupantOverrides }) },
    ...recordOverrides,
  });
};

export const seedEpisodeAcrossDays = (
  env: ControllableHospitalEnv,
  dates: string[],
  clinicalEpisodeId: string,
  occupantOverrides: Record<string, unknown> = {}
) => {
  for (const date of dates) seedSingleBedDay(env, date, clinicalEpisodeId, occupantOverrides);
};

export const patchDailyRecord = (
  env: ControllableHospitalEnv,
  date: string,
  patch: Record<string, unknown>
) => {
  const existing = env.docs.get(dailyRecordPath(date))?.data;
  if (existing) env.put(dailyRecordPath(date), { ...existing, ...patch });
  else putDailyRecord(env, date, patch);
};

export const buildDischarge = (
  clinicalEpisodeId: string,
  movementDate: string,
  time: string,
  overrides: Record<string, unknown> = {}
) => ({
  id: `dis-${clinicalEpisodeId}-${movementDate}`,
  bedId: 'R1',
  bedName: 'R1',
  patientName: 'Paciente Prueba',
  rut: '11.111.111-1',
  time,
  movementDate,
  clinicalEpisodeId,
  ...overrides,
});

export const setDayDischarges = (
  env: ControllableHospitalEnv,
  recordDate: string,
  discharges: Record<string, unknown>[],
  lastUpdated?: string
) => patchDailyRecord(env, recordDate, { ...(lastUpdated ? { lastUpdated } : {}), discharges });

export const setSingleDischarge = (
  env: ControllableHospitalEnv,
  recordDate: string,
  clinicalEpisodeId: string,
  movementDate: string,
  time: string,
  overrides: Record<string, unknown> = {},
  lastUpdated?: string
) =>
  setDayDischarges(
    env,
    recordDate,
    [buildDischarge(clinicalEpisodeId, movementDate, time, overrides)],
    lastUpdated
  );

export const buildCudyrEvalScore = (
  category: string,
  recordedAt: string,
  overrides: Record<string, unknown> = {}
) => ({
  cudyr: {
    category,
    source: 'Eloísa · Gestión de Camas',
    recordedAt,
    recordedDate: recordedAt.slice(0, 10),
    author: 'Enf',
    ...overrides,
  },
});

export interface PutTestObservationOptions {
  censusDate: string;
  clinicalEpisodeId: string;
  recordedAt: string;
  category?: string;
  source?: string;
  sourceEvaluationId?: string;
  captureCensusDate?: string;
  capturedAt?: string;
  capturedBy?: string;
  runId?: string;
  author?: string;
  isDeleted?: boolean;
  eventKey?: string;
  captureContexts?: unknown[];
  idOverride?: string | null;
  omitId?: boolean;
  minimal?: boolean;
}

export const putTestObservation = (
  env: ControllableHospitalEnv,
  id: string,
  o: PutTestObservationOptions
) => {
  const evaluation: Record<string, unknown> = {
    clinicalEpisodeId: o.clinicalEpisodeId,
    source: o.source ?? 'gestion_camas',
    ...(o.sourceEvaluationId ? { sourceEvaluationId: o.sourceEvaluationId } : {}),
    category: o.category ?? 'C2',
    recordedAt: o.recordedAt,
    author: o.author ?? 'Enf',
    ...(o.isDeleted !== undefined ? { isDeleted: o.isDeleted } : {}),
  };
  if (o.minimal || o.omitId || o.idOverride !== undefined) {
    const doc: Record<string, unknown> = {
      ...(o.omitId ? {} : { id: o.idOverride !== undefined ? o.idOverride : id }),
      eventKey: o.eventKey ?? `ev-${id}`,
      censusDate: o.censusDate,
      captureCensusDate: o.captureCensusDate ?? o.censusDate,
      ...(o.capturedAt ? { firstCapturedAt: o.capturedAt, lastVerifiedAt: o.capturedAt } : {}),
      captureContexts: o.captureContexts ?? [],
      evaluation,
    };
    env.put(observationPath(id), doc);
    return;
  }
  putCudyrObservation(env, id, {
    eventKey: o.eventKey ?? `ev-${id}`,
    censusDate: o.censusDate,
    captureCensusDate: o.captureCensusDate ?? o.censusDate,
    ...(o.capturedAt ? { firstCapturedAt: o.capturedAt } : {}),
    ...(o.capturedBy ? { firstCapturedBy: o.capturedBy } : {}),
    ...(o.runId ? { firstCaptureRunId: o.runId } : {}),
    captureContexts: o.captureContexts ?? [],
    evaluation: {
      sourceEvaluationId: o.sourceEvaluationId ?? `src-${id}`,
      ...evaluation,
    },
  });
};

export interface PutCompleteCaptureOptions {
  censusDate: string;
  clinicalEpisodeId: string;
  observedAt: string;
  receivedAt?: string;
  observationIds?: string[];
  runId?: string;
  captureId?: string;
  status?: string;
  metadataStatus?: string;
  part?: number;
  totalParts?: number;
  totalEvaluations?: number;
  receivedBy?: string;
  captureContexts?: unknown[];
  minimal?: boolean;
  extraCapture?: Record<string, unknown>;
}

export const putCompleteCapture = (
  env: ControllableHospitalEnv,
  id: string,
  o: PutCompleteCaptureOptions
) => {
  const observationIds = o.observationIds ?? [];
  const runId = o.runId ?? 'run-1';
  putCudyrCapture(env, id, {
    censusDate: o.censusDate,
    observationIds,
    receivedAt: o.receivedAt ?? o.observedAt,
    receivedBy: o.receivedBy ?? 'n@example.com',
    verifiedRunId: runId,
    captureContexts: o.captureContexts ?? [],
    minimal: o.minimal ?? false,
    capture: {
      id: o.captureId ?? `${id}-grp`,
      clinicalEpisodeId: o.clinicalEpisodeId,
      ...(o.minimal ? {} : { sourceRunId: runId }),
      observedAt: o.observedAt,
      status: o.status ?? 'observed',
      metadataStatus: o.metadataStatus ?? 'complete',
      part: o.part ?? 0,
      totalParts: o.totalParts ?? 1,
      totalEvaluations: o.totalEvaluations ?? observationIds.length,
      ...o.extraCapture,
    },
  });
};

export const seedEpisodeObsAndCapture = (
  env: ControllableHospitalEnv,
  o: {
    suffix: string;
    censusDate: string;
    clinicalEpisodeId: string;
    recordedAt: string;
    observedAt: string;
    category?: string;
    source?: string;
    captureCensusDate?: string;
    capturedAt?: string;
    runId?: string;
    receivedBy?: string;
    obsCaptureContexts?: unknown[];
    capCaptureContexts?: unknown[];
  }
) => {
  const obsId = `obs-${o.suffix}`;
  const capId = `cap-${o.suffix}`;
  const runId = o.runId ?? `run-${o.suffix}`;
  putTestObservation(env, obsId, {
    censusDate: o.censusDate,
    clinicalEpisodeId: o.clinicalEpisodeId,
    recordedAt: o.recordedAt,
    category: o.category,
    source: o.source,
    sourceEvaluationId: `src-${o.suffix}`,
    captureCensusDate: o.captureCensusDate ?? o.censusDate,
    capturedAt: o.capturedAt ?? o.observedAt,
    capturedBy: o.receivedBy ?? 'n@example.com',
    runId,
    eventKey: `ev-${o.suffix}`,
    captureContexts: o.obsCaptureContexts ?? [],
  });
  putCompleteCapture(env, capId, {
    censusDate: o.captureCensusDate ?? o.censusDate,
    clinicalEpisodeId: o.clinicalEpisodeId,
    observationIds: [obsId],
    observedAt: o.observedAt,
    runId,
    captureId: `cg-${o.suffix}`,
    receivedBy: o.receivedBy ?? 'n@example.com',
    captureContexts: o.capCaptureContexts ?? [],
  });
  return { obsId, capId };
};

export const markDatesDirty = (
  env: ControllableHospitalEnv,
  dates: string[],
  opts: { kind: string; operationId: string; onlyMutable: boolean; now?: string }
) =>
  runHospitalTx(env, async tx => {
    const monthMap = await readMonthIndicesForDatesInTx(tx, env.hospital, dates);
    applyDirtyMarksToMonthsInTx(tx, monthMap, { dates, ...opts });
  });

export const putRawDailyExclusion = (
  env: ControllableHospitalEnv,
  id: string,
  o: {
    month: string;
    date: string;
    clinicalEpisodeId: string;
    operationId: string;
    reason?: string;
    note?: string;
    revision?: number;
    updatedAt?: string;
    updatedBy?: CudyrTestActor;
  }
) =>
  env.put(`${HOSPITAL_PATH}/cudyrDailyExclusions/${id}`, {
    id,
    month: o.month,
    date: o.date,
    clinicalEpisodeId: o.clinicalEpisodeId,
    revision: o.revision ?? 1,
    operationId: o.operationId,
    reason: o.reason ?? 'under_eight_hours',
    note: o.note ?? 'Menos de 8h',
    source: 'manual',
    updatedAt: o.updatedAt ?? '2026-09-05T19:00:00.000Z',
    updatedBy: o.updatedBy ?? NURSE_ACTOR,
  });

const txCtx = (env: ControllableHospitalEnv, actor: CudyrTestActor) => ({
  hospital: env.hospital,
  runTransaction: (fn: (tx: unknown) => Promise<unknown>) => runHospitalTx(env, fn),
  actor,
});

export const saveTestExclusion = (
  env: ControllableHospitalEnv,
  o: {
    date: string;
    clinicalEpisodeId: string;
    reason: string | null;
    note: string;
    operationId: string;
    expectedRevision?: number;
    actor?: CudyrTestActor;
  }
) =>
  saveCudyrExclusion({
    ...txCtx(env, o.actor ?? NURSE_ACTOR),
    data: {
      kind: 'save-daily-exclusion',
      schemaVersion: 1,
      confirmed: true,
      expectedRevision: o.expectedRevision ?? 0,
      date: o.date,
      clinicalEpisodeId: o.clinicalEpisodeId,
      operationId: o.operationId,
      reason: o.reason,
      note: o.note,
    },
  });

export const saveTestDischargeCorrection = (
  env: ControllableHospitalEnv,
  o: {
    clinicalEpisodeId: string;
    authorityDate: string;
    actualDischarge: { date: string; time: string; timeZone?: string };
    reason: string;
    operationId: string;
    expectedRevision?: number;
    actor?: CudyrTestActor;
  }
) =>
  saveDischargeCorrection({
    ...txCtx(env, o.actor ?? NURSE_ACTOR),
    data: {
      kind: 'correct-discharge',
      schemaVersion: 1,
      confirmed: true,
      expectedRevision: o.expectedRevision ?? 0,
      clinicalEpisodeId: o.clinicalEpisodeId,
      authorityDate: o.authorityDate,
      actualDischarge: { timeZone: 'Pacific/Easter', ...o.actualDischarge },
      reason: o.reason,
      operationId: o.operationId,
    },
  });

export const saveTestSupplement = async (
  env: ControllableHospitalEnv,
  o: {
    operationId: string;
    patientName?: string;
    document?: string;
    cells?: Record<string, string>;
    observedAt?: string;
    importedAt?: string;
    fileName?: string;
    actor?: CudyrTestActor;
    extraPatients?: Array<{ patientName: string; document: string; cells: Record<string, string> }>;
  }
) => {
  const base = supplementRequest();
  const tpl = base.report.patients[0]!;
  const mapDays = (cellMap: Record<string, string>) =>
    tpl.days.map(d =>
      cellMap[d.sourceDate]
        ? {
            ...d,
            originalValue: cellMap[d.sourceDate],
            category: cellMap[d.sourceDate],
            state: 'category' as const,
          }
        : { ...d, originalValue: '', category: null, state: 'blank' as const }
    );
  const extraPatients = o.extraPatients ?? [];
  const report = {
    ...base.report,
    patients: [
      {
        ...tpl,
        ...(o.patientName ? { patientName: o.patientName } : {}),
        ...(o.document ? { document: o.document } : {}),
        ...(o.cells ? { days: mapDays(o.cells) } : {}),
      },
      ...extraPatients.map((p, idx) => ({
        ...tpl,
        sourceRow: tpl.sourceRow + idx + 1,
        ordinal: tpl.ordinal + idx + 1,
        patientName: p.patientName,
        document: p.document,
        days: mapDays(p.cells),
      })),
    ],
  };
  const customized = Boolean(
    o.patientName || o.document || o.cells || extraPatients.length > 0 || o.fileName
  );
  const saved = (await saveCudyrSupplement({
    ...txCtx(env, o.actor ?? NURSE_ACTOR),
    data: {
      ...base,
      operationId: o.operationId,
      file: customized
        ? { name: o.fileName ?? base.file.name, base64: supplementBytes(report) }
        : base.file,
      report,
      capture: {
        source: 'extension_monthly_report' as const,
        observedAt: o.observedAt ?? '2026-10-05T18:00:00Z',
      },
    },
  })) as { id: string };
  const path = `${HOSPITAL_PATH}/cudyrMonthlySupplements/${saved.id}`;
  if (o.importedAt) env.put(path, { ...env.docs.get(path)!.data, importedAt: o.importedAt });
  return { id: saved.id, path, doc: env.docs.get(path)!.data };
};

export const extractApprovalDays = (projection: {
  days: Record<string, { date: string; revision: number; fingerprint: string }>;
}) =>
  Object.values(projection.days)
    .map(d => ({ date: d.date, revision: d.revision, fingerprint: d.fingerprint }))
    .sort((a, b) => a.date.localeCompare(b.date));

export const extractKnownDays = (projection: { days: Record<string, { revision: number }> }) =>
  Object.fromEntries(Object.entries(projection.days).map(([date, v]) => [date, v.revision]));

export const saveTestCensusApproval = (
  env: ControllableHospitalEnv,
  o: {
    month: string;
    days: Array<{ date: string; revision?: number; fingerprint: string }>;
    operationId: string;
    reason: string;
    expectedRevision?: number;
    expectedMonthRevision?: number;
    policyVersion?: number;
    actor?: CudyrTestActor;
    now?: () => string;
  }
) =>
  saveCudyrCensusApproval({
    ...txCtx(env, o.actor ?? ADMIN_ACTOR),
    data: {
      schemaVersion: 1,
      action: 'approve_census',
      confirmed: true,
      policyVersion: o.policyVersion ?? 3,
      month: o.month,
      expectedRevision: o.expectedRevision ?? 0,
      ...(o.expectedMonthRevision !== undefined
        ? { expectedMonthRevision: o.expectedMonthRevision }
        : {}),
      operationId: o.operationId,
      reason: o.reason,
      days: o.days,
    },
    ...(o.now ? { now: o.now } : {}),
  });

export const approveMonthV3InTx = <T = unknown>(
  env: ControllableHospitalEnv,
  o: {
    month: string;
    days: Array<{ date: string; revision: number; fingerprint: string }>;
    expectedMonthRevision: number;
    operationId: string;
    reason: string;
    expectedRevision?: number;
    auditId?: string;
    requestHash?: string;
    actor?: CudyrTestActor;
    now?: string;
  }
): Promise<T> =>
  runHospitalTx<T>(env, tx =>
    approveCudyrMonthV3InTx({
      tx,
      hospital: env.hospital,
      input: {
        month: o.month,
        days: o.days,
        policyVersion: 3,
        expectedRevision: o.expectedRevision ?? 0,
        expectedMonthRevision: o.expectedMonthRevision,
        reason: o.reason,
        operationId: o.operationId,
      },
      reviewRef: env.hospital.collection('cudyrVerifiedContexts').doc(o.month),
      auditRef: env.hospital
        .collection('cudyrVerifiedContexts')
        .doc(o.month)
        .collection('revisions')
        .doc(o.auditId ?? o.operationId.padEnd(64, '0').slice(0, 64)),
      requestHash: o.requestHash ?? '2'.repeat(64),
      actor: o.actor ?? NURSE_ACTOR,
      now: o.now ?? '2026-10-05T20:00:00.000Z',
    })
  );

export const putTestContextEvidence = (
  env: ControllableHospitalEnv,
  content: string | Buffer | Record<string, unknown>,
  name = 'ev.json'
) => {
  const bytes = Buffer.isBuffer(content)
    ? content
    : Buffer.from(typeof content === 'string' ? content : JSON.stringify(content));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const path = `${HOSPITAL_PATH}/cudyrContextEvidence/${sha256}`;
  env.put(path, { name, base64: bytes.toString('base64'), sha256, byteLength: bytes.length });
  return { name, sha256, byteLength: bytes.length, path };
};

export const putTestVerifiedContext = (
  env: ControllableHospitalEnv,
  month: string,
  overrides: Record<string, unknown> = {}
) =>
  env.put(verifiedContextPath(month), {
    schemaVersion: 1,
    month,
    revision: 1,
    verification: 'reviewed_documentary_context',
    updatedAt: `${month}-05T10:00:00.000Z`,
    reviewedBy: NURSE_ACTOR,
    files: [],
    entries: [],
    reconstructedDays: [],
    ...overrides,
  });

export const buildVerifiedContextEntry = (
  date: string,
  clinicalEpisodeId: string,
  reportId: string,
  overrides: Record<string, unknown> = {}
) => ({
  date,
  reportId,
  sourceRow: 5,
  clinicalEpisodeId,
  admissionAt: '2026-09-25T08:00:00-05:00',
  dischargeAt: '2026-10-05T12:00:00-05:00',
  modality: 'hospitalizacion',
  group: 'intermedia',
  bedId: 'R1',
  bedName: 'R1',
  document: '11.111.111-1',
  documentType: 'RUT',
  basis: 'reviewed_report_cell',
  reason: 'Revisión documental de prueba.',
  evidenceHashes: [],
  ...overrides,
});

export const buildTestV2OfficialReport = async (
  env: ControllableHospitalEnv,
  month: string,
  o: {
    rows?: unknown[];
    coverage?: unknown[];
    issues?: string[];
    savedAt?: string;
    encoding?: string;
    episodes?: unknown[];
    sourceVersionOverride?: string;
    versionOverride?: string;
    tamperedPayload?: Record<string, unknown>;
    includePolicyVersionInPayload?: boolean;
    put?: boolean;
  } = {}
) => {
  const savedAt = o.savedAt ?? '2026-10-02T18:00:00.000Z';
  const payload: Record<string, unknown> = {
    schemaVersion: 1,
    ...(o.includePolicyVersionInPayload ? { policyVersion: 2 } : {}),
    from: `${month}-01`,
    to: formatMonthDate(month, daysInMonth(month)),
    generatedAt: savedAt,
    rows: o.rows ?? [],
    coverage: o.coverage ?? [],
    observations: [],
    captures: [],
    corrections: [],
    dischargeAudit: [],
    issues: o.issues ?? [],
  };
  const srcVer: string =
    o.sourceVersionOverride ??
    (o.episodes !== undefined
      ? await sourceVersion(env.hospital, month, o.episodes)
      : await sourceVersion(env.hospital, month));
  const version: string =
    o.versionOverride ??
    createHash('sha256')
      .update(JSON.stringify([srcVer, payload]))
      .digest('hex');
  const doc: Record<string, unknown> = {
    schemaVersion: 1,
    policyVersion: 2,
    month,
    version,
    sourceVersion: srcVer,
    savedAt,
    ...(o.episodes !== undefined ? { episodes: o.episodes } : {}),
    encoding: o.encoding ?? 'gzip-base64',
    report: gzipSync(Buffer.from(JSON.stringify(o.tamperedPayload ?? payload), 'utf8')).toString(
      'base64'
    ),
  };
  if (o.put !== false) env.put(officialReportPath(month), doc);
  return { doc, payload, sourceVersion: srcVer, version };
};

export const setupRayenSyncRecord = (
  env: ControllableHospitalEnv,
  date: string,
  runId: string,
  overrides: Record<string, unknown> = {},
  syncAt = `${date}T19:00:00.000Z`
) => {
  const policy = { schemaVersion: 2, mode: 'preview', clinicalBatchMode: 'enforced', revision: 1 };
  env.put(`${HOSPITAL_PATH}/settings/rayenImportPolicy`, policy);
  putDailyRecord(env, date, {
    lastUpdated: syncAt,
    rayenSync: { runId, at: syncAt, status: 'applied' },
    rayenSyncHistory: [{ id: runId, sourceDate: date, status: 'applied', policy }],
    ...overrides,
  });
};

export const archiveTestHistoryCapture = (
  env: ControllableHospitalEnv,
  o: {
    authorityDate: string;
    runId: string;
    clinicalEpisodeId: string;
    observedAt: string;
    captureId: string;
    status?: string;
    evaluations?: unknown[];
    sourcePlacements?: unknown[];
    actor?: CudyrTestActor;
  }
) => {
  const actor = o.actor ?? NURSE_ACTOR;
  const evaluations = o.evaluations ?? [];
  const fns = createCudyrHistoryFunctions({
    firestore: env.hospital.firestore,
    resolveRoleForEmail: async () => actor.role,
    hasCallableClinicalAccess: async () => true,
  });
  return fns.archiveCudyrHistorySantiago.run({
    data: {
      schemaVersion: 1,
      authorityDate: o.authorityDate,
      runId: o.runId,
      evaluations,
      capture: {
        id: o.captureId,
        clinicalEpisodeId: o.clinicalEpisodeId,
        sourceRunId: o.runId,
        observedAt: o.observedAt,
        status: o.status ?? 'not_observed',
        metadataStatus: 'complete',
        part: 0,
        totalParts: 1,
        totalEvaluations: evaluations.length,
        ...(o.sourcePlacements ? { sourcePlacements: o.sourcePlacements } : {}),
      },
    },
    auth: { uid: actor.uid, token: { email: actor.email, name: actor.name, role: actor.role } },
  });
};

export const getMonthIndex = (env: ControllableHospitalEnv, month: string): MonthIndexDoc =>
  env.docs.get(monthIndexPath(month))!.data as MonthIndexDoc;

export const patchMonthIndex = (
  env: ControllableHospitalEnv,
  month: string,
  mutator: (idx: MonthIndexDoc) => void
) => {
  const clone = structuredClone(getMonthIndex(env, month));
  mutator(clone);
  env.put(monthIndexPath(month), clone);
};

export const patchMonthDay = (
  env: ControllableHospitalEnv,
  month: string,
  date: string,
  patch: Record<string, unknown> | ((day: MonthIndexDayEntry) => void)
) =>
  patchMonthIndex(env, month, idx => {
    const day = idx.days[date];
    if (!day) throw new Error(`Missing day ${date} in month ${month}`);
    if (typeof patch === 'function') patch(day);
    else Object.assign(day, patch);
  });

export const tamperDoc = (
  env: ControllableHospitalEnv,
  path: string,
  patch: Record<string, unknown> | ((doc: Record<string, unknown>) => void)
) => {
  const clone = structuredClone(env.docs.get(path)!.data);
  if (typeof patch === 'function') patch(clone);
  else Object.assign(clone, patch);
  env.put(path, clone);
};

export const tamperDayRevisionPayload = (
  env: ControllableHospitalEnv,
  month: string,
  date: string,
  revision: number,
  payload: Buffer | Record<string, unknown> | ((unpacked: Record<string, unknown>) => void)
): Record<string, unknown> | undefined => {
  const path = dayRevisionPath(month, date, revision);
  const existing = env.docs.get(path)!.data;
  if (Buffer.isBuffer(payload)) {
    env.put(path, { ...existing, payload });
    return undefined;
  }
  const decoded =
    typeof payload === 'function'
      ? (JSON.parse(gunzipSync(existing.payload as Buffer).toString('utf8')) as Record<
          string,
          unknown
        >)
      : payload;
  if (typeof payload === 'function') payload(decoded);
  env.put(path, {
    ...existing,
    payload: gzipSync(Buffer.from(JSON.stringify(decoded), 'utf8')),
  });
  return decoded;
};

export const interceptRunTransaction = (
  env: ControllableHospitalEnv,
  beforeTx: () => void | Promise<void>
) => {
  const original = env.hospital.firestore.runTransaction;
  env.hospital.firestore.runTransaction = (async (fn: (tx: unknown) => Promise<unknown>) => {
    await beforeTx();
    return original(fn);
  }) as typeof original;
  return () => {
    env.hospital.firestore.runTransaction = original;
  };
};

export const onDailyRecordFullRead = (
  env: ControllableHospitalEnv,
  date: string,
  handler: (readCount: number) => void
) => {
  const original = env.hospital.firestore.getAll;
  const suffix = `/dailyRecords/${date}`;
  let reads = 0;
  env.hospital.firestore.getAll = (async (...args: unknown[]) => {
    const last = args[args.length - 1];
    const isFieldMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
    if (!isFieldMask && args.some(r => (r as { path?: string })?.path?.endsWith(suffix))) {
      reads += 1;
      handler(reads);
    }
    return original(...args);
  }) as typeof original;
  return () => {
    env.hospital.firestore.getAll = original;
  };
};
