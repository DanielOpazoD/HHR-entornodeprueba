import { utils, write } from 'xlsx';
import { createRequire } from 'node:module';
import { describe, it, expect } from 'vitest';
const require = createRequire(import.meta.url);
const {
  parseCensusSource,
  readCudyrCensusSources,
  censusAttestationHash,
} = require('../../../functions/lib/cudyr/cudyrCensusSourceStore.js');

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
const book = utils.book_new();
utils.book_append_sheet(
  book,
  utils.aoa_to_sheet([
    ['CENSO DIARIO DE PACIENTES'],
    ['Fecha: 01-08-2026'],
    ['N°', 'NOMBRES Y APELLIDOS', 'ALTA', 'TRASLADO', 'FALLECIDO'],
    [1, 'Paciente sintético', 'NO', 'NO', 'NO'],
  ]),
  'Censo'
);
const input = () => ({
  confirmed: true,
  observedAt: '2026-09-02T18:00:00Z',
  base64: write(book, { bookType: 'biff8', type: 'base64' }),
  source: {
    date: '2026-08-01',
    patients: [
      { name: 'Paciente sintético', discharged: false, transferred: false, deceased: false },
    ],
  },
});
describe('historical census archive boundary', () => {
  it('accepts a structurally valid zero-patient census but rejects missing movement headers', () => {
    const emptyBook = utils.book_new();
    const rows = [
      ['CENSO DIARIO DE PACIENTES'],
      ['Fecha: 01-08-2026'],
      ['N°', 'NOMBRES Y APELLIDOS', 'ALTA', 'TRASLADO', 'FALLECIDO'],
    ];
    utils.book_append_sheet(emptyBook, utils.aoa_to_sheet(rows), 'Censo');
    const data = {
      ...input(),
      source: { date: '2026-08-01', patients: [] },
      base64: write(emptyBook, { bookType: 'biff8', type: 'base64' }),
    };
    expect(parseCensusSource(data).source.patients).toEqual([]);
    rows[2] = rows[2].filter(column => column !== 'TRASLADO');
    emptyBook.Sheets.Censo = utils.aoa_to_sheet(rows);
    data.base64 = write(emptyBook, { bookType: 'biff8', type: 'base64' });
    expect(() => parseCensusSource(data)).toThrow();
  });
  it('accepts text ordinals and rejects malformed nonempty rows instead of archiving an empty census', () => {
    const data = input();
    const fixture = (ordinal: string, name: string) => {
      const book = utils.book_new();
      utils.book_append_sheet(
        book,
        utils.aoa_to_sheet([
          ['CENSO DIARIO DE PACIENTES'],
          ['Fecha: 01-08-2026'],
          ['N°', 'NOMBRES Y APELLIDOS', 'ALTA', 'TRASLADO', 'FALLECIDO'],
          [ordinal, name, 'NO', 'NO', 'NO'],
          ['', 'TOTALES', 0, 0, 0],
        ]),
        'Censo'
      );
      return write(book, { bookType: 'biff8', type: 'base64' });
    };
    data.base64 = fixture('1', 'Paciente sintético');
    expect(parseCensusSource(data).source.patients).toHaveLength(1);
    data.base64 = fixture('unexpected', 'Paciente sintético');
    data.source.patients = [];
    expect(() => parseCensusSource(data)).toThrow();
  });
  it('rejects corrupted archived census projections and missing original bytes', async () => {
    const raw = input(),
      parsed = parseCensusSource(raw);
    const report = { ...parsed, date: parsed.source.date };
    let exists = true;
    interface FakeQuery {
      where: () => FakeQuery;
      orderBy: () => FakeQuery;
      limit: () => FakeQuery;
      get: () => Promise<{ size: number; docs: Array<{ data: () => unknown }> }>;
    }
    const q: FakeQuery = {
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      get: async () => ({ size: 1, docs: [{ data: () => report }] }),
    };
    const hospital = {
      collection: (name: string) =>
        name === 'cudyrCensusSources'
          ? q
          : {
              doc: () => ({ get: async () => ({ exists, data: () => ({ base64: raw.base64 }) }) }),
            },
    };
    expect((await readCudyrCensusSources(hospital, { month: '2026-08' })).reports).toHaveLength(1);
    exists = false;
    await expect(readCudyrCensusSources(hospital, { month: '2026-08' })).rejects.toThrow();
    exists = true;
    report.source.patients[0].name = 'Tampered';
    await expect(readCudyrCensusSources(hospital, { month: '2026-08' })).rejects.toThrow();
  });
  it('skips raw binary re-parsing when canonical attestation matches (even with Firestore-sorted keys), while honoring verifyBytes', async () => {
    const raw = input(),
      parsed = parseCensusSource(raw);
    const report = {
      ...parsed,
      date: parsed.source.date,
      sourceHash: censusAttestationHash({
        id: parsed.id,
        date: parsed.source.date,
        source: parsed.source,
        fileHash: parsed.fileHash,
        observedAt: parsed.observedAt,
      }),
      bytesVerified: true,
      bytesVerifiedHash: parsed.fileHash,
    };
    let fileReads = 0;
    const q = {
      where: () => q,
      orderBy: () => q,
      limit: () => q,
      get: async () => ({
        size: 1,
        docs: [{ data: () => sortObjectKeys(structuredClone(report)) }],
      }),
    };
    const hospital = {
      collection: (name: string) =>
        name === 'cudyrCensusSources'
          ? q
          : name === 'cudyrSupplementFiles'
            ? {
                doc: () => ({
                  get: async () => {
                    fileReads += 1;
                    return { exists: true, data: () => ({ base64: raw.base64 }) };
                  },
                }),
              }
            : {
                doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }),
              },
    };
    expect((await readCudyrCensusSources(hospital, { month: '2026-08' })).reports).toHaveLength(1);
    expect(fileReads).toBe(0);
    expect(
      (await readCudyrCensusSources(hospital, { month: '2026-08', verifyBytes: true })).reports
    ).toHaveLength(1);
    expect(fileReads).toBe(1);
    report.source.patients[0].name = 'Tampered';
    await expect(readCudyrCensusSources(hospital, { month: '2026-08' })).rejects.toThrow();
    expect(fileReads).toBe(1);
  });
  it('retains source and file identity without giving it a clinical episode', () => {
    const parsed = parseCensusSource(input());
    expect(parsed.id).toHaveLength(64);
    expect(parsed.source.patients[0]).not.toHaveProperty('clinicalEpisodeId');
    expect(parseCensusSource(input()).id).toBe(parsed.id);
  });
  it.each([
    'hospital',
    'confirmation',
    'date',
    'timestamp',
    'flags',
    'file',
    'mismatched name',
    'mismatched flag',
  ])('rejects invalid %s', kind => {
    const data: Record<string, unknown> & ReturnType<typeof input> = input();
    if (kind === 'hospital') data.hospitalId = 'other';
    if (kind === 'confirmation') data.confirmed = false;
    if (kind === 'date') data.source.date = '2026-02-30';
    if (kind === 'timestamp') data.observedAt = 'bad';
    if (kind === 'flags') Reflect.set(data.source.patients[0], 'discharged', 'NO');
    if (kind === 'mismatched name') data.source.patients[0].name = 'Another';
    if (kind === 'mismatched flag') data.source.patients[0].discharged = true;
    if (kind === 'file') data.base64 = 'AA==';
    expect(() => parseCensusSource(data)).toThrow();
  });
});
