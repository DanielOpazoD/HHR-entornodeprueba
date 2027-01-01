import { describe, expect, it } from 'vitest';
import ExcelJS from 'exceljs';
import {
  buildCudyrWorkbook,
  type CudyrWorkbookSummary,
} from '@/features/cudyr/services/cudyrWorkbookBuilder';
import { CATEGORIES } from '@/features/cudyr/services/cudyrWorkbookSections';

const emptyCategories = () =>
  Object.fromEntries(CATEGORIES.map(category => [category, { intermedia: 0, media: 0 }]));

const sampleSummary = (): CudyrWorkbookSummary => {
  const categories = {
    ...emptyCategories(),
    A1: { intermedia: 2, media: 0 },
    B2: { intermedia: 0, media: 1 },
  };
  return {
    totals: { categories, eligible: 4, categorized: 3 },
    dailySummaries: [
      {
        date: '2025-01-01',
        totals: { categories, eligible: 4, categorized: 3 },
      },
    ],
  };
};

describe('cudyrWorkbookBuilder', () => {
  it('opens with the monthly summary using canonical INTERMEDIAS/MEDIAS headers and linked formulas', async () => {
    const { workbook, fileName } = await buildCudyrWorkbook({
      year: 2025,
      month: 1,
      endDate: '2025-01-01',
      monthlySummary: sampleSummary(),
    });

    expect(fileName).toBe(
      'CUDYR_Mensual_Enero_2025_hasta_el_último_registro_disponible_del_01-01-2025.xlsx'
    );
    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual([
      'Resumen CUDYR Mensual',
      '01-01-2025',
    ]);
    const summarySheet = workbook.getWorksheet('Resumen CUDYR Mensual');
    const dailySheet = workbook.getWorksheet('01-01-2025');
    expect(summarySheet?.getCell('A1').value).toContain('Resumen CUDYR mensual');
    expect(summarySheet?.getCell('B3').value).toBe('INTERMEDIAS');
    expect(summarySheet?.getCell('C3').value).toBe('MEDIAS');
    expect(dailySheet?.getCell('B3').value).toBe('INTERMEDIAS');
    expect(dailySheet?.getCell('C3').value).toBe('MEDIAS');
    expect(summarySheet?.getCell('B4').value).toMatchObject({
      formula: "'01-01-2025'!B4",
      result: 2,
    });
    expect(workbook.views[0]).toEqual(
      expect.objectContaining({
        activeTab: 0,
        firstSheet: 0,
        visibility: 'visible',
      })
    );
    expect(dailySheet?.views[0]).toMatchObject({
      state: 'frozen',
      xSplit: 2,
      ySplit: 3,
    });
  });

  it('serializes a reopenable CUDYR workbook with stable formulas and custom labels', async () => {
    const { workbook } = await buildCudyrWorkbook({
      year: 2025,
      month: 1,
      endDate: '2025-01-01',
      monthlySummary: sampleSummary(),
      labels: {
        intermediaHeader: 'Cama intermedia',
        mediaHeader: 'Cama media',
        emptyDenominatorBlank: true,
      },
    });
    const buffer = await workbook.xlsx.writeBuffer();
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(buffer);

    expect(reopened.worksheets.map(sheet => sheet.name)).toEqual([
      'Resumen CUDYR Mensual',
      '01-01-2025',
    ]);
    expect(reopened.getWorksheet('Resumen CUDYR Mensual')?.getCell('B3').value).toBe(
      'Cama intermedia'
    );
    expect(reopened.getWorksheet('Resumen CUDYR Mensual')?.getCell('B4').value).toMatchObject({
      formula: "'01-01-2025'!B4",
      result: 2,
    });
  });

  it('keeps the monthly summary navigable and explicit when the selected period has no CUDYR data', async () => {
    const monthlySummary: CudyrWorkbookSummary = {
      totals: { categories: emptyCategories(), eligible: 0, categorized: 0 },
      dailySummaries: [],
    };

    const { workbook } = await buildCudyrWorkbook({
      year: 2025,
      month: 1,
      endDate: '2025-01-31',
      monthlySummary,
    });
    const summarySheet = workbook.getWorksheet('Resumen CUDYR Mensual');

    expect(workbook.worksheets.map(sheet => sheet.name)).toEqual(['Resumen CUDYR Mensual']);
    expect(summarySheet?.views[0]).toMatchObject({ state: 'frozen', ySplit: 2 });
    expect(summarySheet?.getCell('A1').value).toContain('Resumen CUDYR mensual');
    expect(summarySheet?.getCell('A3').value).toBe('No hay datos para el periodo seleccionado.');

    const buffer = await workbook.xlsx.writeBuffer();
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(buffer);

    expect(reopened.worksheets.map(sheet => sheet.name)).toEqual(['Resumen CUDYR Mensual']);
    expect(reopened.getWorksheet('Resumen CUDYR Mensual')?.getCell('A3').value).toBe(
      'No hay datos para el periodo seleccionado.'
    );
  });
});
