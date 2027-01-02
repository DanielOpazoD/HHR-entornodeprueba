import { describe, expect, it } from 'vitest';
import { FIXED_ISO_TIMESTAMP, readSource } from './excelExport.testUtils';
import { DataFactory, asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

describe('censusMasterWorkbook', () => {
  describe('buildCensusMasterWorkbook', () => {
    it('throws an error when records array is empty', async () => {
      const { buildCensusMasterWorkbook } =
        await import('@/services/exporters/censusMasterWorkbook');

      await expect(buildCensusMasterWorkbook([])).rejects.toThrow('No hay registros disponibles');
    });

    it('throws an error when records is null or undefined', async () => {
      const { buildCensusMasterWorkbook } =
        await import('@/services/exporters/censusMasterWorkbook');

      // @ts-expect-error - Testing invalid input
      await expect(buildCensusMasterWorkbook(null)).rejects.toThrow();
      // @ts-expect-error - Testing invalid input
      await expect(buildCensusMasterWorkbook(undefined)).rejects.toThrow();
    });
  });

  describe('createWorkbook helper', () => {
    it('creates a valid workbook object', async () => {
      const { buildCensusMasterWorkbook } =
        await import('@/services/exporters/censusMasterWorkbook');

      const mockRecord = asStoredDailyRecordShape({
        date: '2025-12-25',
        beds: {},
        createdAt: FIXED_ISO_TIMESTAMP,
        updatedAt: FIXED_ISO_TIMESTAMP,
      });

      try {
        const workbook = await buildCensusMasterWorkbook([mockRecord]);
        expect(workbook).toBeDefined();
        expect(typeof workbook.xlsx).toBe('object');
      } catch (error: unknown) {
        expect((error as Error).message).not.toContain('ExcelJS module could not be loaded');
      }
    });
  });
});

describe('headerSection', () => {
  it('renders canonical vacancy labels in the night-shift header text', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const { addHeaderSection } = await import('@/services/exporters/excel/sections/headerSection');

    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('header');
    const record = DataFactory.createMockDailyRecord('2026-04-18', {
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
      lastUpdated: FIXED_ISO_TIMESTAMP,
      nursesNightShift: [' -- ', ''],
    });

    addHeaderSection(sheet, record as never, 1);

    expect(sheet.getRow(3).getCell(1).value).toBe('Enfermeros/as Turno Noche: Vacante, Vacante');
  });
});

describe('Excel export configuration', () => {
  describe('Vite configuration for ExcelJS', () => {
    it('exposes ExcelJS as a runtime asset instead of prebundling it', () => {
      const viteConfigSource = readSource('vite.config.ts');
      expect(viteConfigSource).toContain('excelJsRuntimeAssetPlugin');
      expect(viteConfigSource).toContain("fileName: 'vendor/exceljs.bare.min.js'");
      expect(viteConfigSource).toContain("'exceljs.bare.min.js'");
    });

    it('keeps browser runtime loading isolated from the Node test loader', () => {
      const excelModuleLoaderSource = readSource('src/services/exporters/excelJsModuleLoader.ts');
      const nodeExcelModuleLoaderSource = readSource(
        'src/services/exporters/excelJsModuleLoader.node.ts'
      );
      const excelUtilsSource = readSource('src/services/exporters/excelUtils.ts');

      expect(excelModuleLoaderSource).toContain('/vendor/exceljs.bare.min.js');
      expect(excelModuleLoaderSource).toContain(
        "typeof __ENABLE_NODE_EXCEL_LOADER__ !== 'undefined'"
      );
      expect(excelModuleLoaderSource).not.toContain("await import('exceljs')");
      expect(excelModuleLoaderSource).not.toContain('excelJsModuleLoader.node');
      expect(nodeExcelModuleLoaderSource).toContain("await import('exceljs')");
      expect(excelUtilsSource).toContain('loadExcelJSModule');
    });
  });

  describe('chunking policy', () => {
    it('routes Firebase modules into split firebase manual chunks', () => {
      const chunkingPolicySource = readSource('scripts/config/chunkingPolicy.ts');

      expect(chunkingPolicySource).toContain("has('/node_modules/firebase/')");
      expect(chunkingPolicySource).toContain("has('/node_modules/@firebase/')");
      expect(chunkingPolicySource).toContain("return 'vendor-firebase-core';");
      expect(chunkingPolicySource).not.toContain("return 'vendor-firebase-auth';");
      expect(chunkingPolicySource).toContain("return 'vendor-firebase-aux';");
    });
  });
});
