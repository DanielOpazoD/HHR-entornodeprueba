import { describe, expect, it } from 'vitest';
import { utils, write } from 'xlsx';
import {
  parseCudyrSupplementBinary,
  readCudyrWorkbookMatrix,
} from '@/services/cudyr/cudyrSupplementBinary';
const book = () => {
  const b = utils.book_new();
  utils.book_append_sheet(
    b,
    utils.aoa_to_sheet([
      ['MINISTERIO DE SALUD', 'Fecha Hora Impresión: 07-10-2026 02:35'],
      ['Hospital Hanga Roa (Isla De Pascua)', 'Categorización Riesgo Dependencia'],
      ['Mes consultado: Octubre de 2026'],
      [
        'N°',
        'Nombre Paciente',
        'Ficha Clínica',
        'RUN o Nro. Ident.',
        'Diagnóstico de Ingreso',
        'Días Hosp.',
        'Servicio Clínico',
        'Condición Alta',
        ...Array.from({ length: 31 }, (_, i) => `Día ${i + 1}`),
      ],
      [
        1,
        'Paciente Sintético',
        'FICHA-TEST',
        '11.111.111-1',
        '=texto literal',
        3,
        'MQ',
        'Vivo',
        'C2',
        '',
        'S/C',
      ],
    ]),
    'Synthetic'
  );
  return b;
};
describe('monthly binary reader and passive export', () => {
  it('keeps existing parser matrices relative to the used range, while source copies preserve absolute positions', () => {
    const source = utils.book_new();
    utils.book_append_sheet(
      source,
      { C3: { t: 's', v: 'Origen' }, D4: { t: 's', v: 'Dato' }, '!ref': 'C3:D4' },
      'Offset'
    );
    const bytes = write(source, { type: 'array', bookType: 'xlsx' });
    expect(readCudyrWorkbookMatrix(bytes).rows).toEqual([
      ['Origen', ''],
      ['', 'Dato'],
    ]);
    const copy = readCudyrWorkbookMatrix(bytes, true).rows;
    expect(copy[2][2]).toBe('Origen');
    expect(copy[3][3]).toBe('Dato');
  });
  it.each(['biff8', 'xlsx'] as const)(
    'reads real %s bytes with source cells and no fabricated hour',
    bookType => {
      const result = parseCudyrSupplementBinary(write(book(), { type: 'array', bookType }));
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.report.patients[0].days.slice(0, 3)).toMatchObject([
        { category: 'C2' },
        { state: 'blank' },
        { state: 'uncategorized' },
      ]);
      expect(result.report.patients[0]).not.toHaveProperty('recordedAt');
    }
  );
  it('rejects formulas and multiple data sheets instead of picking silently', () => {
    const b = book();
    b.Sheets.Synthetic.E5 = { t: 'n', f: '1+1', v: 2 };
    expect(() => parseCudyrSupplementBinary(write(b, { type: 'array', bookType: 'xlsx' }))).toThrow(
      /fórmulas/
    );
    const second = book();
    utils.book_append_sheet(second, utils.aoa_to_sheet([['unexpected']]), 'Other');
    expect(() =>
      parseCudyrSupplementBinary(write(second, { type: 'array', bookType: 'xlsx' }))
    ).toThrow(/sola hoja/);
  });
});
