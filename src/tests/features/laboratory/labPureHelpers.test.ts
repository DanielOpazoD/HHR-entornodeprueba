import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  COMPARISON_EXCLUDE,
  COMPARISON_ORDER,
} from '@/features/laboratory/constants/labComparisonCatalogConstants';
import { TREND_GROUPS } from '@/features/laboratory/constants/labTrendConstants';
import {
  buildComparisonGroups,
  filterComparisonVariableNames,
  resolveInitialPinnedVariables,
  resolveQualitativeComparisonAlert,
} from '@/features/laboratory/controllers/labComparisonTableController';
import { parseLabPatientBirthDateFromPdfText } from '@/features/laboratory/services/labPatientPdfMetadataService';

describe('labComparisonTableController', () => {
  it('retains only default pinned variables that exist in the dataset', () => {
    const pinned = resolveInitialPinnedVariables(['Hemoglobina', 'Sodio', 'Creatinina']);

    expect([...pinned]).toEqual(['Creatinina', 'Hemoglobina']);
  });

  it('groups rows by clinical section and keeps pinned rows first inside a group', () => {
    const groups = buildComparisonGroups(
      ['Calcio', 'Creatinina', 'Hemoglobina', 'TSH'],
      ['Hemoglobina', 'Calcio', 'TSH', 'Creatinina'],
      new Set(['Creatinina'])
    );

    expect(groups).toEqual([
      { label: 'Hemograma', rows: ['Hemoglobina'] },
      { label: 'Función renal / electrolitos', rows: ['Creatinina', 'Calcio'] },
      { label: 'Metabólico', rows: ['TSH'] },
    ]);
  });

  it('groups Hb glicosilada as metabolic variable', () => {
    const groups = buildComparisonGroups(['Hb glicosilada'], ['Hb glicosilada'], new Set());

    expect(groups).toEqual([{ label: 'Metabólico', rows: ['Hb glicosilada'] }]);
  });

  it('filters variable names case-insensitively', () => {
    const filtered = filterComparisonVariableNames(
      ['Hemoglobina', 'Creatinina', 'Proteina C Reactiva'],
      'crea'
    );

    expect(filtered).toEqual(['Creatinina']);
  });

  it('detects clinically relevant qualitative alerts', () => {
    expect(resolveQualitativeComparisonAlert('POSITIVO')).toBe(true);
    expect(resolveQualitativeComparisonAlert('No reactivo')).toBe(true);
    expect(resolveQualitativeComparisonAlert('Negativo')).toBe(false);
  });
});

describe('labConstants integrity', () => {
  it('COMPARISON_EXCLUDE has no duplicates', () => {
    const set = new Set(COMPARISON_EXCLUDE);
    expect(set.size).toBe(COMPARISON_EXCLUDE.length);
  });

  it('COMPARISON_ORDER has no duplicates', () => {
    const set = new Set(COMPARISON_ORDER);
    expect(set.size).toBe(COMPARISON_ORDER.length);
  });

  it('no overlap between COMPARISON_EXCLUDE and COMPARISON_ORDER', () => {
    const excludeSet = new Set(COMPARISON_EXCLUDE.map(e => e.toLowerCase()));
    const overlap = COMPARISON_ORDER.filter(o => excludeSet.has(o.toLowerCase()));
    expect(overlap).toEqual([]);
  });

  it('all TREND_GROUPS have unique labels', () => {
    const labels = TREND_GROUPS.map(g => g.label);
    const set = new Set(labels);
    expect(set.size).toBe(labels.length);
  });

  it('all TREND_GROUPS have non-empty patterns', () => {
    for (const group of TREND_GROUPS) {
      expect(group.patterns.length).toBeGreaterThan(0);
    }
  });
});

describe.each(['UTC', 'America/Santiago', 'Pacific/Auckland'])(
  'labPatientPdfMetadataService in %s',
  timezone => {
    beforeEach(() => vi.stubEnv('TZ', timezone));
    afterEach(() => vi.unstubAllEnvs());

    it.each([
      ['Fecha de Nacimiento: 12/04/1980', '1980-04-12'],
      ['F. Nac.: 03-11-1975', '1975-11-03'],
      ['Nacimiento: 2000-02-29', '2000-02-29'],
      ['Fecha Nac.: 1/2/80', '1980-02-01'],
      ['FECHA DE NACIMIENTO: 29/02/2004', '2004-02-29'],
    ])('preserves the calendar date in %s', (text, expected) => {
      expect(parseLabPatientBirthDateFromPdfText(text)).toBe(expected);
    });

    it.each([
      'Fecha de Nacimiento: 29/02/1900',
      'Fecha de Nacimiento: 29/02/2001',
      'Fecha de Nacimiento: 31/04/1980',
      'Fecha de Nacimiento: 00/04/1980',
      'Fecha de Nacimiento: 12/13/1980',
      'Nacimiento: 2000-02-30',
      'Fecha de examen: 12/04/1980',
    ])('rejects an invalid or unrelated date in %s', text => {
      expect(parseLabPatientBirthDateFromPdfText(text)).toBeNull();
    });
  }
);
