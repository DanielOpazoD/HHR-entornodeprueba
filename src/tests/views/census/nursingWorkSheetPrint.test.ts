// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { REGULAR_BEDS, BEDS } from '@/constants/beds';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { buildNursingWorkSheet } from '@/features/census/controllers/nursingWorkSheetPrint';
import { buildCensusBedRows } from '@/features/census/controllers/censusTableViewController';

const guide = { date: '2026-12-31', shift: 'night' as const, nurses: 'Uno & Dos' };
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

describe('Nursing work sheet', () => {
  it('keeps all empty locations, blocked beds and separate crib rows without disclosing other data', () => {
    const beds = {
      R1: {
        ...createEmptyPatient('R1'),
        patientName: 'Persona <uno>',
        rut: 'private-doc',
        pathology: 'private-dx',
        clinicalCrib: { ...createEmptyPatient('R1'), patientName: 'Cuna de prueba' },
      },
      R2: { ...createEmptyPatient('R2'), isBlocked: true, patientName: 'previous-name' },
      BOX1: { ...createEmptyPatient('BOX1'), patientName: 'Paciente adicional' },
    };
    const before = JSON.stringify(beds);
    const visibleBeds = BEDS.filter(bed => !bed.isExtra || bed.id === 'BOX1');
    const html = buildNursingWorkSheet({
      ...guide,
      rows: buildCensusBedRows({ visibleBeds, beds }),
    });
    const doc = parse(html);
    const rows = doc.querySelectorAll('tbody tr');
    expect(rows).toHaveLength(22);
    expect(rows[0].textContent).toContain('Persona <uno>');
    expect(rows[1].textContent).toContain('Cuna de prueba');
    expect(rows[2].textContent).toContain('Bloqueada');
    expect(rows[3].querySelector('td')?.textContent).toBe('');
    expect(rows[18].textContent).toContain('H6C2');
    expect(rows[19].textContent).toContain('Paciente adicional');
    expect(doc.querySelectorAll('.task')).toHaveLength(10);
    expect(doc.querySelector('.shift')?.textContent).toContain('Uno & Dos');
    expect(html).not.toMatch(/private-doc|private-dx|previous-name|<uno>/);
    expect(JSON.stringify(beds)).toBe(before);
  });

  it('provides room for admissions in an empty census and paginates all extras without repeating shift tasks', () => {
    const regular = buildCensusBedRows({ visibleBeds: REGULAR_BEDS, beds: {} });
    const single = parse(buildNursingWorkSheet({ ...guide, rows: regular }));
    expect([...single.querySelectorAll('tbody th')].map(th => th.textContent)).toEqual([
      ...REGULAR_BEDS.map(bed => bed.name),
      '',
      '',
      '',
      '',
    ]);
    const rows = buildCensusBedRows({ visibleBeds: BEDS, beds: {} });
    const all = parse(buildNursingWorkSheet({ ...guide, rows }));
    expect(all.querySelectorAll('.sheet')).toHaveLength(2);
    expect(all.querySelectorAll('.tasks')).toHaveLength(1);
    expect([...all.querySelectorAll('tbody th')].map(th => th.textContent).filter(Boolean)).toEqual(
      BEDS.map(bed => bed.name)
    );
  });
});
