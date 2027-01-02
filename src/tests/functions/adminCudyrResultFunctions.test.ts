import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const {
  createAdminCudyrResultFunctions,
} = require('../../../functions/lib/cudyr/adminCudyrResultFunctions.js');

const now = {
  seconds: 20,
  nanoseconds: 0,
  toDate: () => new Date('2026-08-27T00:00:20.000Z'),
};

const makeRemoteRecord = () => ({
  date: '2026-08-26',
  lastUpdated: '2026-08-26T22:30:00.000Z',
  meta: { revision: 5 },
  beds: {
    H3C2: {
      patientName: 'Paciente prueba',
      clinicalEpisodeId: 'episode-1',
      evaluationScores: {
        braden: { code: 'BRADEN', total: 15 },
        downton: { code: 'DOWNTON', total: 2 },
        cudyr: {
          category: 'C1',
          recordedDate: '2026-08-26',
          source: 'Eloísa · Gestión de Camas',
        },
      },
      clinicalCrib: {
        patientName: 'RN prueba',
        clinicalEpisodeId: 'crib-episode-1',
        evaluationScores: {
          cudyr: {
            category: 'D2',
            recordedDate: '2026-08-26',
            source: 'Eloísa · Gestión de Camas',
          },
        },
      },
    },
  },
});

const makeContext = () => ({
  auth: { uid: 'admin-uid', token: { email: 'admin@example.com' } },
});

const containsUndefined = (value: unknown): boolean => {
  if (value === undefined) return true;
  if (Array.isArray(value)) return value.some(containsUndefined);
  if (value && typeof value === 'object') {
    return Object.values(value).some(containsUndefined);
  }
  return false;
};

const createHarness = ({ role = 'admin', remote = makeRemoteRecord() } = {}) => {
  const set = vi.fn((_ref: unknown, value: unknown) => {
    if (containsUndefined(value)) throw new Error('Firestore payload contains undefined.');
  });
  const recordRef = {
    id: '2026-08-26',
    collection: vi.fn(() => ({ doc: vi.fn(() => ({ id: 'history-1', kind: 'history' })) })),
  };
  const auditRef = { id: 'audit-1', kind: 'audit' };
  const dailyRecords = { doc: vi.fn(() => recordRef) };
  const auditLogs = { doc: vi.fn(() => auditRef) };
  const hospitalRef = {
    collection: vi.fn((name: string) => (name === 'auditLogs' ? auditLogs : dailyRecords)),
  };
  const firestore = {
    collection: vi.fn(() => ({ doc: vi.fn(() => hospitalRef) })),
    runTransaction: vi.fn(async callback =>
      callback({
        get: vi.fn(async () => ({ exists: true, data: () => remote })),
        set,
      })
    ),
  };
  const functionsApi = createAdminCudyrResultFunctions({
    firestore,
    Timestamp: { now: vi.fn(() => now) },
    resolveRoleForEmail: vi.fn().mockResolvedValue(role),
  });
  const payload = {
    date: '2026-08-26',
    bedId: 'H3C2',
    clinicalCrib: false,
    clinicalEpisodeId: 'episode-1',
    category: 'B2',
    expectedLastUpdated: '2026-08-26T22:30:00.000Z',
  };

  return { functionsApi, payload, set, recordRef, auditRef };
};

const findRecordWrite = (set: ReturnType<typeof vi.fn>, recordRef: object) =>
  set.mock.calls.find(([ref]) => ref === recordRef)?.[1];

const runAdjust = (
  functionsApi: ReturnType<typeof createAdminCudyrResultFunctions>,
  data: unknown,
  context = makeContext()
) => functionsApi.setAdminCudyrResultSantiago.run({ data, ...context });

describe('setAdminCudyrResultSantiago', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-08-27T00:00:20.000Z') });
  });
  afterEach(() => vi.useRealTimers());

  it('updates from the controlled category set and preserves adjacent clinical scales', async () => {
    const { functionsApi, payload, set, recordRef, auditRef } = createHarness();

    await expect(runAdjust(functionsApi, payload)).resolves.toMatchObject({
      success: true,
      previousCategory: 'C1',
      category: 'B2',
      revision: 6,
    });

    const written = findRecordWrite(set, recordRef);
    expect(written.beds.H3C2.evaluationScores).toMatchObject({
      braden: { code: 'BRADEN', total: 15 },
      downton: { code: 'DOWNTON', total: 2 },
      cudyr: {
        category: 'B2',
        recordedDate: '2026-08-26',
        author: 'admin@example.com',
        authorRole: 'Administrador',
        source: 'HHR · ajuste administrativo',
      },
    });
    expect(set).toHaveBeenCalledWith(
      auditRef,
      expect.objectContaining({
        action: 'CUDYR_MODIFIED',
        userId: 'admin@example.com',
        timestamp: '2026-08-27T00:00:20.000Z',
      })
    );
  });

  it('removes only imported CUDYR while preserving Braden, Downton and the local score', async () => {
    const baseline = makeRemoteRecord();
    const remote = {
      ...baseline,
      beds: {
        ...baseline.beds,
        H3C2: { ...baseline.beds.H3C2, cudyr: { changeClothes: 2 } },
      },
    };
    const { functionsApi, payload, set, recordRef } = createHarness({ remote });

    await runAdjust(functionsApi, { ...payload, category: null });

    const written = findRecordWrite(set, recordRef);
    expect(written.beds.H3C2.evaluationScores.cudyr).toBeUndefined();
    expect(written.beds.H3C2.evaluationScores.braden.total).toBe(15);
    expect(written.beds.H3C2.evaluationScores.downton.total).toBe(2);
    expect(written.beds.H3C2.cudyr).toEqual({ changeClothes: 2 });
  });

  it('supports the clinical crib only when its exact episode still matches', async () => {
    const { functionsApi, payload, set, recordRef } = createHarness();

    await runAdjust(functionsApi, {
      ...payload,
      clinicalCrib: true,
      clinicalEpisodeId: 'crib-episode-1',
      category: 'A3',
    });

    expect(
      findRecordWrite(set, recordRef).beds.H3C2.clinicalCrib.evaluationScores.cudyr.category
    ).toBe('A3');
  });

  it('removes several imported results in one revision, history snapshot and audit entry', async () => {
    const { functionsApi, payload, set, recordRef, auditRef } = createHarness();

    await expect(
      runAdjust(functionsApi, {
        date: payload.date,
        expectedLastUpdated: payload.expectedLastUpdated,
        adjustments: [
          {
            bedId: 'H3C2',
            clinicalCrib: false,
            clinicalEpisodeId: 'episode-1',
            category: null,
          },
          {
            bedId: 'H3C2',
            clinicalCrib: true,
            clinicalEpisodeId: 'crib-episode-1',
            category: null,
          },
        ],
      })
    ).resolves.toMatchObject({
      success: true,
      changed: true,
      changedCount: 2,
      revision: 6,
      changes: [
        { bedId: 'H3C2', clinicalCrib: false, previousCategory: 'C1', category: null },
        { bedId: 'H3C2', clinicalCrib: true, previousCategory: 'D2', category: null },
      ],
    });

    const written = findRecordWrite(set, recordRef);
    expect(written.beds.H3C2.evaluationScores.cudyr).toBeUndefined();
    expect(written.beds.H3C2.clinicalCrib.evaluationScores).toBeUndefined();
    expect(written.beds.H3C2.evaluationScores.braden.total).toBe(15);
    expect(written.beds.H3C2.evaluationScores.downton.total).toBe(2);
    expect(written.meta.revision).toBe(6);
    expect(written.meta.lastChangedPaths).toHaveLength(2);
    expect(set).toHaveBeenCalledTimes(3);
    expect(set).toHaveBeenCalledWith(
      auditRef,
      expect.objectContaining({
        details: expect.objectContaining({ changedCount: 2 }),
      })
    );
  });

  it('rejects a repeated batch target before opening a transaction', async () => {
    const { functionsApi, payload, set } = createHarness();
    const adjustment = {
      bedId: 'H3C2',
      clinicalCrib: false,
      clinicalEpisodeId: 'episode-1',
      category: null,
    };

    await expect(
      runAdjust(functionsApi, {
        date: payload.date,
        expectedLastUpdated: payload.expectedLastUpdated,
        adjustments: [adjustment, adjustment],
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(set).not.toHaveBeenCalled();
  });

  it('rejects the complete batch when one clinical episode changed', async () => {
    const { functionsApi, payload, set } = createHarness();

    await expect(
      runAdjust(functionsApi, {
        date: payload.date,
        expectedLastUpdated: payload.expectedLastUpdated,
        adjustments: [
          {
            bedId: 'H3C2',
            clinicalCrib: false,
            clinicalEpisodeId: 'episode-1',
            category: null,
          },
          {
            bedId: 'H3C2',
            clinicalCrib: true,
            clinicalEpisodeId: 'stale-crib-episode',
            category: null,
          },
        ],
      })
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(set).not.toHaveBeenCalled();
  });

  it('rejects the complete batch when a selected CUDYR snapshot changed', async () => {
    const { functionsApi, payload, set } = createHarness();

    await expect(
      runAdjust(functionsApi, {
        date: payload.date,
        expectedLastUpdated: payload.expectedLastUpdated,
        adjustments: [
          {
            bedId: 'H3C2',
            clinicalCrib: false,
            clinicalEpisodeId: 'episode-1',
            category: null,
            expectedCurrentCategory: 'B2',
            expectedRecordedDate: '2026-08-26',
            expectedSource: 'Eloísa · Gestión de Camas',
          },
        ],
      })
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(set).not.toHaveBeenCalled();
  });

  it('rejects free text instead of accepting an arbitrary result', async () => {
    const { functionsApi, payload, set } = createHarness();

    await expect(
      runAdjust(functionsApi, { ...payload, category: 'CRITICO' })
    ).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    expect(set).not.toHaveBeenCalled();

    await expect(
      runAdjust(functionsApi, { ...payload, category: 'A1anything' })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(set).not.toHaveBeenCalled();
  });

  it('does not create history or a revision when the selected result is unchanged', async () => {
    const { functionsApi, payload, set } = createHarness();

    await expect(runAdjust(functionsApi, { ...payload, category: 'C1' })).resolves.toMatchObject({
      success: true,
      changed: false,
      revision: 5,
    });
    expect(set).not.toHaveBeenCalled();
  });

  it('rejects stale census versions and changed clinical episodes', async () => {
    const stale = createHarness();
    await expect(
      runAdjust(stale.functionsApi, {
        ...stale.payload,
        expectedLastUpdated: '2026-08-26T22:00:00.000Z',
      })
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(stale.set).not.toHaveBeenCalled();

    const changedEpisode = createHarness();
    await expect(
      runAdjust(changedEpisode.functionsApi, {
        ...changedEpisode.payload,
        clinicalEpisodeId: 'different-episode',
      })
    ).rejects.toMatchObject({ code: 'aborted' });
    expect(changedEpisode.set).not.toHaveBeenCalled();
  });

  it('rejects a record whose remote version is absent or malformed', async () => {
    const baseline = makeRemoteRecord();
    const withoutVersion = { ...baseline, lastUpdated: '' };
    const missing = createHarness({ remote: withoutVersion });

    await expect(
      runAdjust(missing.functionsApi, {
        ...missing.payload,
        expectedLastUpdated: '1970-01-01T00:00:00.000Z',
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(missing.set).not.toHaveBeenCalled();
  });

  it('persists justified outage contingency reason and evidence when Eloísa has no result and rejects overwriting Eloísa or malformed values', async () => {
    const outageRemote = makeRemoteRecord();
    delete (outageRemote.beds.H3C2.evaluationScores as { cudyr?: unknown }).cudyr;
    const { functionsApi, payload, set, recordRef, auditRef } = createHarness({
      remote: outageRemote,
    });

    await expect(
      runAdjust(functionsApi, {
        ...payload,
        category: 'D1',
        adjustmentReason: 'Caída temporal del portal Eloísa',
        adjustmentEvidence: 'ticket/outage-2026-08-26',
      })
    ).resolves.toMatchObject({
      success: true,
      changed: true,
      category: 'D1',
      revision: 6,
    });

    const written = findRecordWrite(set, recordRef);
    expect(written.beds.H3C2.evaluationScores.cudyr).toMatchObject({
      category: 'D1',
      source: 'HHR · ajuste administrativo',
      adjustmentReason: 'Caída temporal del portal Eloísa',
      adjustmentEvidence: 'ticket/outage-2026-08-26',
      adjustmentRecordedAt: '2026-08-27T00:00:20.000Z',
    });
    expect(set).toHaveBeenCalledWith(
      auditRef,
      expect.objectContaining({
        details: expect.objectContaining({
          changes: [
            expect.objectContaining({
              adjustmentReason: 'Caída temporal del portal Eloísa',
              adjustmentEvidence: 'ticket/outage-2026-08-26',
            }),
          ],
        }),
      })
    );

    await expect(
      runAdjust(functionsApi, { ...payload, adjustmentReason: '   ' })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    await expect(
      runAdjust(functionsApi, { ...payload, adjustmentEvidence: 'x'.repeat(501) })
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    // Half-justified new contingency (reason without evidence) is rejected (P1-8).
    await expect(
      runAdjust(functionsApi, {
        ...payload,
        category: 'D2',
        adjustmentReason: 'Solo motivo sin respaldo',
      })
    ).rejects.toMatchObject({ code: 'invalid-argument' });

    // Any contingency write over an existing Eloísa snapshot (same OR different category) is rejected.
    const eloisaHarness = createHarness();
    await expect(
      runAdjust(eloisaHarness.functionsApi, {
        ...eloisaHarness.payload,
        category: 'C1',
        adjustmentReason: 'Motivo',
        adjustmentEvidence: 'ticket/1',
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    await expect(
      runAdjust(eloisaHarness.functionsApi, {
        ...eloisaHarness.payload,
        category: 'D1',
        adjustmentReason: 'Caída temporal',
        adjustmentEvidence: 'ticket/2',
      })
    ).rejects.toMatchObject({ code: 'failed-precondition' });
    expect(eloisaHarness.set).not.toHaveBeenCalled();

    // Reason-only edit on an existing admin contingency preserves its stored evidence (P1-8).
    const adminRemote = makeRemoteRecord();
    adminRemote.beds.H3C2.evaluationScores.cudyr = {
      category: 'D1',
      recordedDate: '2026-08-26',
      source: 'HHR · ajuste administrativo',
      adjustmentReason: 'Motivo inicial',
      adjustmentEvidence: 'ticket/original',
    } as never;
    const adminHarness = createHarness({ remote: adminRemote });
    await expect(
      runAdjust(adminHarness.functionsApi, {
        ...adminHarness.payload,
        category: 'D1',
        adjustmentReason: 'Motivo aclarado',
      })
    ).resolves.toMatchObject({ success: true, changed: true, revision: 6 });
    expect(
      findRecordWrite(adminHarness.set, adminHarness.recordRef).beds.H3C2.evaluationScores.cudyr
    ).toMatchObject({
      category: 'D1',
      adjustmentReason: 'Motivo aclarado',
      adjustmentEvidence: 'ticket/original',
    });
  });

  it('is restricted to administrators', async () => {
    const { functionsApi, payload, set } = createHarness({ role: 'nurse_hospital' });

    await expect(runAdjust(functionsApi, payload)).rejects.toMatchObject({
      code: 'permission-denied',
    });
    expect(set).not.toHaveBeenCalled();
  });

  it('rejects frozen historical dates (>60 days or before 2026-11-15) even for administrators', async () => {
    vi.setSystemTime(new Date('2027-01-02T15:00:00.000Z'));
    const frozenFloor = createHarness({
      remote: {
        ...makeRemoteRecord(),
        date: '2026-11-14',
        lastUpdated: '2026-11-14T22:30:00.000Z',
      },
    });

    await expect(
      runAdjust(frozenFloor.functionsApi, {
        ...frozenFloor.payload,
        date: '2026-11-14',
        expectedLastUpdated: '2026-11-14T22:30:00.000Z',
      })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringContaining('Registro histórico congelado'),
    });
    expect(frozenFloor.set).not.toHaveBeenCalled();

    vi.setSystemTime(new Date('2027-02-01T15:00:00.000Z'));
    const frozenRolling = createHarness({
      remote: {
        ...makeRemoteRecord(),
        date: '2026-12-02',
        lastUpdated: '2026-12-02T22:30:00.000Z',
      },
    });
    await expect(
      runAdjust(frozenRolling.functionsApi, {
        ...frozenRolling.payload,
        date: '2026-12-02',
        expectedLastUpdated: '2026-12-02T22:30:00.000Z',
      })
    ).rejects.toMatchObject({
      code: 'failed-precondition',
      message: expect.stringContaining('Registro histórico congelado'),
    });
    expect(frozenRolling.set).not.toHaveBeenCalled();
  });
});
