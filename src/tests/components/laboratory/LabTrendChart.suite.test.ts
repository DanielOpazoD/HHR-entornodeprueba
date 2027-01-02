import {
  formatLabTrendAxisDate,
  formatLabTrendValue,
  groupVariablesByScale,
  resolveSharedReferenceBand,
} from '@/features/laboratory/components/LabTrendChartHelpers';
import { buildLabTrendChartModel } from '@/features/laboratory/components/LabTrendChartRenderers';
import type { LabTrendPoint } from '@/types/domain/labAnalyticsTypes';
import { describe, expect, it } from 'vitest';

describe('LabTrendChartHelpers', () => {
  const point = (value: number, refMin: number, refMax: number): LabTrendPoint => ({
    date: '11/07/2026 00:09',
    isoDate: '2026-07-11',
    value,
    unit: 'U/L',
    refMin,
    refMax,
  });

  describe('LabTrendChartHelpers clinical presentation', () => {
    it('uses compact readable date labels on the chart axis', () => {
      expect(formatLabTrendAxisDate('19/08/2026 12:56')).toBe('8/26');
      expect(formatLabTrendAxisDate('6/4/2026')).toBe('4/26');
    });

    it('formats thousands and decimals using the clinical locale', () => {
      expect(formatLabTrendValue(1071)).toBe('1.071');
      expect(formatLabTrendValue(42.4)).toBe('42,4');
      expect(formatLabTrendValue(0.004)).toBe('0,004');
      expect(formatLabTrendValue(0.125)).toBe('0,125');
    });

    it('does not paint one analyte reference band over another analyte', () => {
      expect(
        resolveSharedReferenceBand({
          GGT: [point(1720, 10, 71)],
          'Fosfatasa Alcalina': [point(1071, 40, 129)],
        })
      ).toBeNull();
    });

    it('keeps the reference band when all variables share the same range', () => {
      expect(
        resolveSharedReferenceBand({
          first: [point(12, 4, 14)],
          second: [point(9, 4, 14)],
        })
      ).toEqual({ min: 4, max: 14 });
    });

    it('omits the band when a later point changes or loses its reference range', () => {
      expect(
        resolveSharedReferenceBand({
          changing: [point(12, 4, 14), point(13, 5, 15)],
        })
      ).toBeNull();
      expect(
        resolveSharedReferenceBand({
          incomplete: [point(12, 4, 14), { ...point(13, 4, 14), refMax: undefined }],
        })
      ).toBeNull();
    });

    it('splits each analyte by the unit of every point without converting values or ranges', () => {
      const first = { ...point(1, 0, 0.5), unit: 'mg/dL', rawValue: '1' };
      const second = { ...point(10, 0, 5), unit: 'mg/L', rawValue: '10' };
      const groups = groupVariablesByScale({ PCR: [first, second] });
      expect(groups).toEqual([
        { unit: 'mg/dL', vars: { PCR: [first] } },
        { unit: 'mg/L', vars: { PCR: [second] } },
      ]);
    });

    it('groups cached delimiter artifacts while preserving different units and source points', () => {
      const first = { ...point(1, 0, 5), unit: 'mg/dL |' };
      const second = { ...point(2, 0, 5), unit: 'mg/dL' };
      const other = { ...point(20, 0, 50), unit: 'mg/L' };
      const groups = groupVariablesByScale({ Creatinina: [first, second, other] });
      expect(groups).toEqual([
        { unit: 'mg/dL', vars: { Creatinina: [first, second] } },
        { unit: 'mg/L', vars: { Creatinina: [other] } },
      ]);
      expect(first.unit).toBe('mg/dL |');
    });

    it('keeps missing units separate while tolerating case and spacing aliases', () => {
      const first = { ...point(12, 0, 20), unit: 'U/L' };
      const alias = { ...point(13, 0, 20), unit: ' u/l ' };
      const unknown = { ...point(14, 0, 20), unit: '' };
      expect(groupVariablesByScale({ enzyme: [first, alias, unknown], empty: [] })).toEqual([
        { unit: 'U/L', vars: { enzyme: [first, alias] } },
        { unit: '', vars: { enzyme: [unknown] } },
      ]);
    });
  });
});

describe('labTrendChartModel', () => {
  const point = (value: number, date = '22/10/2026 10:00'): LabTrendPoint => ({
    value,
    date,
    isoDate: '2026-10-22',
    unit: 'mg/dL',
  });

  describe('laboratory chart data integrity', () => {
    it('preserves small decimals and contains negative values without integer rounding', () => {
      const small = buildLabTrendChartModel({
        value: [point(0.004), point(0.006, '22/10/2026 11:00')],
      });
      expect(small.domain[1]).toBeLessThan(0.01);
      expect(small.chartData[0].values.value).toBe(0.004);
      const negative = buildLabTrendChartModel({ value: [point(-10), point(-5)] });
      expect(negative.domain[0]).toBeLessThan(-10);
      expect(negative.domain[1]).toBeGreaterThan(-5);
    });
    it('keeps data keys with punctuation independent from chart metadata', () => {
      const model = buildLabTrendChartModel({ date: [point(1)], 'A.B': [point(2)] });
      expect(model.chartData[0].date).toBe('22/10/2026 10:00');
      expect(model.chartData[0].values['A.B']).toBe(2);
    });
    it('keeps every measurement in dense charts while omitting overlapping labels', () => {
      const points = Array.from({ length: 80 }, (_, i) =>
        point(i, `22/10/2026 10:${String(i).padStart(2, '0')}`)
      );
      const model = buildLabTrendChartModel({ value: points });
      expect(model.chartData).toHaveLength(80);
      expect(model.showPointLabels).toBe(false);
      expect(buildLabTrendChartModel({ value: points.slice(0, 2) }).showPointLabels).toBe(true);
    });
    it('labels each month once while retaining all timestamps and points', () => {
      const model = buildLabTrendChartModel({
        value: [
          point(1, '01/05/2025 08:00'),
          point(2, '02/05/2025 10:00'),
          point(3, '01/05/2026 08:00'),
        ],
      });
      expect(model.axisTicks).toEqual(['01/05/2025 08:00', '01/05/2026 08:00']);
      expect(model.chartData).toHaveLength(3);
    });
    it('handles empty and invalid series without infinite SVG coordinates', () => {
      expect(buildLabTrendChartModel({ value: [point(NaN), point(Infinity)] }).domain).toEqual([
        0, 1,
      ]);
    });
    it('keeps separate orders and sorts dates across months chronologically', () => {
      const model = buildLabTrendChartModel({
        value: [
          point(3, '01/11/2026 10:00'),
          point(2, '22/10/2026 10:00 #2'),
          point(1, '22/10/2026 10:00 #1'),
        ],
      });
      expect(model.chartData.map(row => row.values.value)).toEqual([1, 2, 3]);
    });
  });
});
