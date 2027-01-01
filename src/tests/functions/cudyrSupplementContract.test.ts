import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { supplementRequest, supplementBytes } from '@/tests/fixtures/cudyrSupplementFixture';
const require = createRequire(import.meta.url);
const {
  saveCudyrSupplement,
  readCudyrSupplements,
  readCudyrSupplementFile,
  supplementAttestationHash,
} = require('../../../functions/lib/cudyr/cudyrSupplementStore.js');
const {
  parseSupplementImport,
} = require('../../../functions/lib/cudyr/cudyrSupplementContract.js');

const sortObjectKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortObjectKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map(key => [key, sortObjectKeys((value as Record<string, unknown>)[key])])
    );
  }
  return value;
};
describe('documentary supplement boundary', () => {
  it('keeps the committed server parser equal to its shared source before deployment', () => {
    expect(() =>
      execFileSync(process.execPath, ['scripts/build-cudyr-source-parser.mjs', '--check'], {
        cwd: process.cwd(),
        stdio: 'pipe',
      })
    ).not.toThrow();
  });
  it('revalidates old archived reports against their stored bytes on read', async () => {
    const request = supplementRequest();
    const parsed = parseSupplementImport(request);
    const report = {
      id: parsed.versionId,
      report: request.report,
      file: { sha256: parsed.fileHash },
    };
    interface FakeQuery {
      where: () => FakeQuery;
      orderBy: () => FakeQuery;
      limit: () => FakeQuery;
      get: () => Promise<{ size: number; docs: Array<{ data: () => unknown }> }>;
    }
    const query: FakeQuery = {
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      get: async () => ({ size: 1, docs: [{ data: () => ({ ...report }) }] }),
    };
    const hospital = {
      collection: (name: string) =>
        name === 'cudyrMonthlySupplements'
          ? query
          : {
              doc: () => ({
                get: async () => ({ exists: true, data: () => ({ base64: request.file.base64 }) }),
              }),
            },
    };
    expect(
      (await readCudyrSupplements(hospital, { month: '2026-10' })).reports[0].bytesVerified
    ).toBe(true);
    const originalHospital = {
      collection: (name: string) => ({
        doc: () => ({
          get: async () => ({
            exists: true,
            data: () =>
              name === 'cudyrMonthlySupplements' ? report : { base64: request.file.base64 },
          }),
        }),
      }),
    };
    expect(await readCudyrSupplementFile(originalHospital, { id: parsed.versionId })).toMatchObject(
      { sha256: parsed.fileHash, base64: request.file.base64 }
    );
    await expect(
      readCudyrSupplementFile(originalHospital, { id: parsed.versionId, hospitalId: 'other' })
    ).rejects.toThrow();
    await expect(readCudyrSupplementFile(originalHospital, { id: '../other' })).rejects.toThrow();
    report.report.patients[0].days[0].category = 'A1';
    report.report.patients[0].days[0].originalValue = 'A1';
    await expect(readCudyrSupplements(hospital, { month: '2026-10' })).rejects.toThrow();
    await expect(
      readCudyrSupplementFile(originalHospital, { id: parsed.versionId })
    ).rejects.toThrow();
  });
  it('skips raw binary re-parsing when canonical attestation matches (even with Firestore-sorted keys), catches tampered report/contentId, and supports verifyBytes', async () => {
    const capture = { source: 'extension_monthly_report', observedAt: '2026-11-02T18:00:00Z' };
    const request = { ...supplementRequest(), capture };
    const parsed = parseSupplementImport(request);
    const report = {
      id: parsed.versionId,
      contentId: parsed.contentId,
      month: parsed.report.month,
      capture: parsed.capture,
      report: structuredClone(parsed.report),
      reportHash: supplementAttestationHash({
        id: parsed.versionId,
        contentId: parsed.contentId,
        month: parsed.report.month,
        fileSha256: parsed.fileHash,
        capture: parsed.capture,
        report: parsed.report,
      }),
      bytesVerified: true,
      bytesVerifiedHash: parsed.fileHash,
      file: { sha256: parsed.fileHash },
    };
    let fileReads = 0;
    let metaMaskChecks = 0;
    const query = {
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      get: async () => ({
        size: 1,
        docs: [{ data: () => sortObjectKeys(structuredClone(report)) }],
      }),
    };
    const hospital = {
      firestore: {
        getAll: async (...args: unknown[]) => {
          const last = args.at(-1);
          const hasMask = Boolean(last && typeof last === 'object' && 'fieldMask' in last);
          const refs = hasMask ? args.slice(0, -1) : args;
          if (hasMask) {
            metaMaskChecks += 1;
            return refs.map(() => ({
              exists: true,
              data: () => ({ sha256: parsed.fileHash }),
            }));
          }
          return Promise.all(
            refs.map(ref =>
              typeof (ref as { get?: () => Promise<unknown> })?.get === 'function'
                ? (ref as { get: () => Promise<unknown> }).get()
                : { exists: false, data: () => undefined }
            )
          );
        },
      },
      collection: (name: string) =>
        name === 'cudyrMonthlySupplements'
          ? query
          : name === 'cudyrSupplementFiles'
            ? {
                doc: () => ({
                  get: async () => {
                    fileReads += 1;
                    return { exists: true, data: () => ({ base64: request.file.base64 }) };
                  },
                }),
              }
            : {
                doc: () => ({
                  get: async () => ({ exists: false, data: () => undefined }),
                }),
              },
    };
    const fast = await readCudyrSupplements(hospital, { month: '2026-10' });
    expect(fast.reports[0].bytesVerified).toBe(true);
    expect(fileReads).toBe(0);
    expect(metaMaskChecks).toBe(1);

    const audited = await readCudyrSupplements(hospital, { month: '2026-10', verifyBytes: true });
    expect(audited.reports[0].bytesVerified).toBe(true);
    expect(fileReads).toBe(1);

    // Corrupted contentId, id, month, or removed contentId must fail immediately (never re-receipted).
    for (const mutate of [
      () => {
        report.contentId = '0'.repeat(64);
      },
      () => {
        delete (report as { contentId?: string }).contentId;
      },
      () => {
        report.id = 'f'.repeat(64);
      },
      () => {
        report.month = '2026-11';
      },
      () => {
        report.capture = { ...report.capture!, observedAt: '2026-11-15T12:00:00Z' };
      },
    ]) {
      const snapshot = structuredClone(report);
      mutate();
      await expect(readCudyrSupplements(hospital, { month: '2026-10' })).rejects.toThrow();
      await expect(
        readCudyrSupplements(hospital, { month: '2026-10', verifyBytes: true })
      ).rejects.toThrow();
      Object.assign(report, snapshot);
    }

    report.report.patients[0].days[0].category = 'A1';
    report.report.patients[0].days[0].originalValue = 'A1';
    await expect(readCudyrSupplements(hospital, { month: '2026-10' })).rejects.toThrow();
  });
  it('verifies legacy unattested reports once and reuses the side-collection receipt without mutating the archive doc', async () => {
    const request = supplementRequest();
    const parsed = parseSupplementImport(request);
    const report = {
      id: parsed.versionId,
      report: structuredClone(parsed.report),
      file: { sha256: parsed.fileHash },
    };
    let fileReads = 0;
    const receipts = new Map<string, unknown>();
    const query = {
      where: () => query,
      orderBy: () => query,
      limit: () => query,
      get: async () => ({ size: 1, docs: [{ data: () => structuredClone(report) }] }),
    };
    const hospital = {
      collection: (name: string) => {
        if (name === 'cudyrMonthlySupplements') return query;
        if (name === 'cudyrSupplementFiles') {
          return {
            doc: () => ({
              get: async () => {
                fileReads += 1;
                return { exists: true, data: () => ({ base64: request.file.base64 }) };
              },
            }),
          };
        }
        return {
          doc: (id: string) => ({
            get: async () => ({
              exists: receipts.has(id),
              data: () => receipts.get(id),
            }),
            set: async (value: unknown) => {
              receipts.set(id, value);
            },
          }),
        };
      },
    };
    await readCudyrSupplements(hospital, { month: '2026-10' });
    expect(fileReads).toBe(1);
    expect(receipts.size).toBe(1);
    await readCudyrSupplements(hospital, { month: '2026-10' });
    expect(fileReads).toBe(1);
  });
  it('preserves extension capture provenance separately from clinical completeness', () => {
    const capture = { source: 'extension_monthly_report', observedAt: '2026-08-01T18:00:00Z' };
    const parsed = parseSupplementImport({ ...supplementRequest(), capture });
    expect(parsed.capture).toEqual(capture);
    expect(parsed).not.toHaveProperty('complete');
    expect(parsed.versionId).not.toBe(parseSupplementImport(supplementRequest()).versionId);
  });
  it.each(['invalid', '2999-01-01T00:00:00Z', '2026-08-01T18:00:00'])(
    'rejects unverifiable capture timestamps %s',
    observedAt => {
      expect(() =>
        parseSupplementImport({
          ...supplementRequest(),
          capture: { source: 'extension_monthly_report', observedAt },
        })
      ).toThrow();
    }
  );
  it('identifies exact versions separately from equivalent monthly content', () => {
    const request = supplementRequest();
    const first = parseSupplementImport(request);
    request.report.generatedLabel = 'Fecha Hora Impresión: 08-10-2026 02:35';
    request.file.base64 = supplementBytes(request.report);
    const later = parseSupplementImport(request);
    expect(later.contentId).toBe(first.contentId);
    expect(later.versionId).not.toBe(first.versionId);
    request.report.patients[0].days[0].category = 'B1';
    request.report.patients[0].days[0].originalValue = 'B1';
    request.file.base64 = supplementBytes(request.report);
    expect(parseSupplementImport(request).contentId).not.toBe(first.contentId);
  });
  it('rejects a valid-looking category that differs from the archived bytes', () => {
    const r = supplementRequest();
    r.report.patients[0].days[0].category = 'A1';
    r.report.patients[0].days[0].originalValue = 'A1';
    expect(() => parseSupplementImport(r)).toThrow();
  });
  it.each([
    'unconfirmed',
    'hospital',
    'oversized',
    'signature',
    'date',
    'category',
    'duplicate day',
    'duplicate row',
    'foreign',
    'period',
    'formula',
    'missing name',
  ])('rejects %s before storage', kind => {
    const r = supplementRequest();
    if (kind === 'unconfirmed') r.confirmed = false;
    if (kind === 'hospital') Object.assign(r, { hospitalId: 'other' });
    if (kind === 'oversized') r.file.base64 = 'A'.repeat(350000);
    if (kind === 'signature') r.file.base64 = 'AAAAAAAAAAA=';
    if (kind === 'date') r.report.patients[0].days[0].sourceDate = '2026-09-30';
    if (kind === 'category') r.report.patients[0].days[0].category = 'D3';
    if (kind === 'duplicate day') r.report.patients[0].days[1] = r.report.patients[0].days[0];
    if (kind === 'duplicate row') r.report.patients.push(r.report.patients[0]);
    if (kind === 'foreign') r.report.establishment = 'Hospital Distinto';
    if (kind === 'period') r.report.month = '2026-13';
    if (kind === 'formula') Object.assign(r.report.patients[0], { diagnosis: { formula: 'x' } });
    if (kind === 'missing name') r.report.patients[0].patientName = '';
    expect(() => parseSupplementImport(r)).toThrow();
  });

  it('keeps external readCudyrSupplements limit capped at 25 while allowing internal batch reads up to maxLimit', async () => {
    const emptyQuery = {
      where: () => emptyQuery,
      orderBy: () => emptyQuery,
      startAfter: () => emptyQuery,
      limit: () => emptyQuery,
      get: async () => ({ size: 0, docs: [] }),
    };
    const hospital = {
      collection: () => emptyQuery,
    };
    await expect(readCudyrSupplements(hospital, { month: '2026-10', limit: 26 })).rejects.toThrow();
    await expect(
      readCudyrSupplements(hospital, { month: '2026-10', limit: 100 }, { maxLimit: 100 })
    ).resolves.toEqual({ reports: [], nextCursor: null });
  });

  it('reuses an identical-content latest extension supplement within the same cutoff window, persists A->B->A reversals, and persists after the next cutoff', async () => {
    const store = new Map<string, Record<string, unknown>>();
    const makeDocRef = (col: string, id: string) => ({ path: `${col}/${id}`, col, id });
    const hospital = {
      collection: (col: string) => ({
        doc: (id: string) => makeDocRef(col, id),
      }),
    };
    const tx = {
      get: async (target: { path: string }) => {
        const doc = store.get(target.path);
        return { exists: Boolean(doc), data: () => (doc ? structuredClone(doc) : undefined) };
      },
      create: (ref: { path: string }, data: Record<string, unknown>) => {
        if (store.has(ref.path)) throw new Error('already exists');
        store.set(ref.path, structuredClone(data));
      },
      set: (ref: { path: string }, data: Record<string, unknown>) => {
        store.set(ref.path, structuredClone(data));
      },
    };
    const actor = { uid: 'u1', email: 'u1@example.com', role: 'nurse_hospital' };
    const runTransaction = async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx);
    const supplementCount = () =>
      [...store.keys()].filter(path => path.startsWith('cudyrMonthlySupplements/')).length;

    const reqA1 = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000000101',
      capture: { source: 'extension_monthly_report', observedAt: '2026-10-15T19:00:00Z' },
    };
    const first = await saveCudyrSupplement({ hospital, data: reqA1, actor, runTransaction });
    expect(first.status).toBe('recorded');

    // A -> A (same cutoff window, newer print timestamp) -> reused without storing a duplicate.
    const reqA2 = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000000102',
      capture: { source: 'extension_monthly_report', observedAt: '2026-10-15T19:30:00Z' },
    };
    reqA2.report.generatedLabel = 'Fecha Hora Impresión: 15-10-2026 14:30';
    reqA2.file.base64 = supplementBytes(reqA2.report);
    const second = await saveCudyrSupplement({ hospital, data: reqA2, actor, runTransaction });
    expect(second).toMatchObject({ status: 'already-recorded', id: first.id, captureStored: true });
    expect(supplementCount()).toBe(1);

    // A -> B -> A within the same cutoff window -> returning to A MUST be recorded (never masked by old A).
    const reqB = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000000103',
      capture: { source: 'extension_monthly_report', observedAt: '2026-10-15T20:00:00Z' },
    };
    reqB.report.patients[0].days[0].category = 'B1';
    reqB.report.patients[0].days[0].originalValue = 'B1';
    reqB.file.base64 = supplementBytes(reqB.report);
    const mid = await saveCudyrSupplement({ hospital, data: reqB, actor, runTransaction });
    expect(mid.status).toBe('recorded');
    expect(supplementCount()).toBe(2);

    const reqA3 = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000000104',
      capture: { source: 'extension_monthly_report', observedAt: '2026-10-15T20:30:00Z' },
    };
    reqA3.report.generatedLabel = 'Fecha Hora Impresión: 15-10-2026 15:30';
    reqA3.file.base64 = supplementBytes(reqA3.report);
    const reverted = await saveCudyrSupplement({ hospital, data: reqA3, actor, runTransaction });
    expect(reverted.status).toBe('recorded');
    expect(reverted.id).not.toBe(first.id);
    expect(supplementCount()).toBe(3);

    // Next Rapa Nui cutoff window (next day past 12:00 local) -> must store a new document.
    const reqNextCutoff = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000000105',
      capture: { source: 'extension_monthly_report', observedAt: '2026-10-16T19:00:00Z' },
    };
    reqNextCutoff.report.generatedLabel = 'Fecha Hora Impresión: 16-10-2026 14:00';
    reqNextCutoff.file.base64 = supplementBytes(reqNextCutoff.report);
    const nextDay = await saveCudyrSupplement({
      hospital,
      data: reqNextCutoff,
      actor,
      runTransaction,
    });
    expect(nextDay.status).toBe('recorded');
    expect(supplementCount()).toBe(4);

    // Same semantic contentId with swapped patient sourceRow/ordinal MUST NOT reuse the older
    // report ID so downstream evidence row numbers always match the archived workbook.
    const twoPatientReq = {
      ...supplementRequest(),
      operationId: '00000000-0000-4000-8000-000000000106',
      capture: { source: 'extension_monthly_report', observedAt: '2026-10-16T19:15:00Z' },
    };
    const secondPatient = structuredClone(twoPatientReq.report.patients[0]);
    secondPatient.sourceRow = 6;
    secondPatient.ordinal = 2;
    secondPatient.patientName = 'Paciente Sintético Dos';
    secondPatient.document = 'ID-TEST-2';
    twoPatientReq.report.patients.push(secondPatient);
    twoPatientReq.file.base64 = supplementBytes(twoPatientReq.report);
    const twoPatientFirst = await saveCudyrSupplement({
      hospital,
      data: twoPatientReq,
      actor,
      runTransaction,
    });
    expect(twoPatientFirst.status).toBe('recorded');

    const swappedReq = structuredClone(twoPatientReq);
    swappedReq.operationId = '00000000-0000-4000-8000-000000000107';
    swappedReq.capture = {
      source: 'extension_monthly_report',
      observedAt: '2026-10-16T19:30:00Z',
    };
    swappedReq.report.patients = [
      { ...structuredClone(twoPatientReq.report.patients[1]), sourceRow: 5, ordinal: 1 },
      { ...structuredClone(twoPatientReq.report.patients[0]), sourceRow: 6, ordinal: 2 },
    ];
    swappedReq.file.base64 = supplementBytes(swappedReq.report);
    const swapped = await saveCudyrSupplement({
      hospital,
      data: swappedReq,
      actor,
      runTransaction,
    });
    expect(swapped.contentId).toBe(twoPatientFirst.contentId);
    expect(swapped.status).toBe('recorded');
    expect(swapped.id).not.toBe(twoPatientFirst.id);
    expect(supplementCount()).toBe(6);
  });
});
