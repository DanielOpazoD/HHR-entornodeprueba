import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readMonthProjection } = require('../../../functions/lib/cudyr/cudyrMonthStore.js');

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
