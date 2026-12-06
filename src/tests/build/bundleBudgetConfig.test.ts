import {
  classifyBuildAssetBudget,
  resolveBuildAssetBudget,
} from '../../../scripts/bundleBudgetSupport.mjs';
import { evaluateBundleBudget } from '../../../scripts/check-bundle-budget.mjs';
import { ONLINE_ONLY_PRECACHE_PATTERNS } from '../../../scripts/config/onlineOnlyAssets.mjs';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

interface BundleBudgetConfig {
  entryMaxBytes: number;
  chunkMaxBytes: number;
  precacheMaxBytes: number;
  forbiddenAssetPatterns: string[];
  assetPatternBudgets: Array<{
    pattern: string;
    maxBytes: number;
  }>;
  startupChunkBudgets: Array<{
    label: string;
    pattern?: string;
    source?: string;
    maxBytes: number;
    severity?: string;
  }>;
  chunkPatternBudgets: Array<{
    pattern: string;
    maxBytes: number;
  }>;
}

const readBundleBudgetConfig = (): BundleBudgetConfig =>
  JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'scripts/config/bundle-budget.json'), 'utf8')
  ) as BundleBudgetConfig;

const findBudget = (config: BundleBudgetConfig, pattern: string) =>
  config.chunkPatternBudgets.find(budget => budget.pattern === pattern);

const expectPositiveByteCeiling = (value: number | undefined, label: string) => {
  expect(Number.isInteger(value) && (value ?? 0) > 0, label).toBe(true);
};

describe('bundle budget config', () => {
  it('declares valid, deduplicated regex patterns and positive ceilings across all budget groups', () => {
    const config = readBundleBudgetConfig();

    expectPositiveByteCeiling(config.entryMaxBytes, 'entryMaxBytes');
    expectPositiveByteCeiling(config.chunkMaxBytes, 'chunkMaxBytes');
    expectPositiveByteCeiling(config.precacheMaxBytes, 'precacheMaxBytes');

    const chunkPatterns = config.chunkPatternBudgets.map(budget => budget.pattern);
    expect(new Set(chunkPatterns).size).toBe(chunkPatterns.length);

    for (const budget of [
      ...config.assetPatternBudgets,
      ...config.chunkPatternBudgets,
      ...config.startupChunkBudgets,
    ]) {
      expectPositiveByteCeiling(budget.maxBytes, budget.pattern ?? 'startup');
      const { pattern } = budget;
      if (pattern) {
        expect(() => new RegExp(pattern)).not.toThrow();
      }
    }

    for (const pattern of config.forbiddenAssetPatterns) {
      expect(() => new RegExp(pattern)).not.toThrow();
    }
  });

  it('keeps explicit ceilings for heavy runtime assets and vendor chunks without micro-budgeting lazy feature chunks', () => {
    const config = readBundleBudgetConfig();

    const excelAsset = config.assetPatternBudgets.find(
      budget => budget.pattern === '^vendor/exceljs\\.bare\\.min\\.js$'
    );
    expectPositiveByteCeiling(excelAsset?.maxBytes, 'exceljs.bare.min.js');
    expect(findBudget(config, '^exceljs\\.min-.*\\.js$')).toBeUndefined();

    for (const pattern of [
      '^pdf-.*\\.js$',
      '^vendor-pdf-.*\\.js$',
      '^vendor-pdfjs-.*\\.js$',
      '^pdf\\.worker-.*\\.mjs$',
      '^vendor-heic2any-.*\\.js$',
      '^vendor-zod-.*\\.js$',
      '^vendor-firebase-core-.*\\.js$',
      '^vendor-firebase-firestore-.*\\.js$',
      '^vendor-firebase-aux-.*\\.js$',
      '^vendor-firebase-functions-.*\\.js$',
      '^vendor-excel-(?!core-).*\\.js$',
    ]) {
      const budget = findBudget(config, pattern);
      expect(budget, pattern).toBeDefined();
      expectPositiveByteCeiling(budget?.maxBytes, pattern);
    }
  });

  it('keeps startup chunk budgets blocking and below the generic chunk ceiling', () => {
    const config = readBundleBudgetConfig();

    for (const label of [
      'entry-app',
      'app-bootstrap',
      'firebase-core',
      'app-authenticated-shell',
    ]) {
      const budget = config.startupChunkBudgets.find(entry => entry.label === label);
      expect(budget, label).toMatchObject({ severity: 'error' });
      expectPositiveByteCeiling(budget?.maxBytes, label);
      expect(budget!.maxBytes).toBeLessThan(config.chunkMaxBytes);
    }
  });

  it('keeps the install-time precache policy focused on critical runtime files', () => {
    const config = readBundleBudgetConfig();

    expectPositiveByteCeiling(config.precacheMaxBytes, 'precacheMaxBytes');
    expect(
      ONLINE_ONLY_PRECACHE_PATTERNS.some(pattern => /sessionActivity|auth/i.test(pattern))
    ).toBe(false);
    expect(ONLINE_ONLY_PRECACHE_PATTERNS.some(pattern => /upc/i.test(pattern))).toBe(false);
    expect(ONLINE_ONLY_PRECACHE_PATTERNS).toEqual(
      expect.arrayContaining([
        '^docs/',
        '^templates/',
        '^images/forms/',
        '^vendor/exceljs\\.bare\\.min\\.js$',
        '^assets/exceljs\\.min-.*\\.js$',
        '^assets/pdf\\.worker-.*\\.mjs$',
        '^assets/vendor-pdfjs-.*\\.js$',
        '^assets/pdf-.*\\.js$',
        '^assets/vendor-pdf-.*\\.js$',
        '^assets/LineChart-.*\\.js$',
        '^assets/vendor-excel-.*\\.js$',
        '^assets/vendor-canvas-.*\\.js$',
        '^assets/terminologyService-.*\\.js$',
        '^assets/fonasaDatabase-.*\\.js$',
        '^assets/vendor-heic2any-.*\\.js$',
        '^assets/applyClinicalEnrichmentBatch-.*\\.js$',
        '^assets/applyHistoricalCudyr-.*\\.js$',
        '^assets/clinicalFillRunner-.*\\.js$',
        '^assets/RayenImportButton-.*\\.js$',
        '^assets/clinicalEnrichmentBatchPayload-.*\\.js$',
        '^assets/PatientDocumentManagerDialog-.*\\.js$',
        '^assets/ClinicalPanelDrawer-.*\\.js$',
        '^assets/RayenSyncHistoryModal-.*\\.js$',
        '^assets/perfAuditReport-.*\\.js$',
      ])
    );
  });

  it('blocks duplicate bundled ExcelJS runtime assets', () => {
    const config = readBundleBudgetConfig();

    expect(config.forbiddenAssetPatterns).toEqual(
      expect.arrayContaining(['^assets/exceljs\\.min-.*\\.js$'])
    );
  });
});

describe('bundleBudgetSupport', () => {
  const budgetConfig = {
    chunkMaxBytes: 1_250_000,
    startupChunkBudgets: [
      {
        label: 'app-authenticated-shell',
        pattern: '^app-authenticated-shell-.*\\.js$',
        maxBytes: 600_000,
        severity: 'error',
      },
    ],
    chunkPatternBudgets: [
      {
        label: 'vendor-heic2any',
        pattern: '^vendor-heic2any-.*\\.js$',
        maxBytes: 1_450_000,
      },
      {
        label: 'vendor-pdfjs',
        pattern: '^vendor-pdfjs-.*\\.js$',
        maxBytes: 520_000,
      },
      {
        label: 'vendor-pdf-lib',
        pattern: '^vendor-pdf-.*\\.js$',
        maxBytes: 430_000,
      },
    ],
  };

  it('uses dedicated chunk pattern budgets before the generic chunk ceiling', () => {
    expect(
      resolveBuildAssetBudget({
        file: 'dist/assets/vendor-heic2any-ClJ2fQYX.js',
        budgetConfig,
      })
    ).toMatchObject({
      maxBytes: 1_450_000,
      budgetLabel: 'vendor-heic2any',
      budgetSource: 'chunkPatternBudget',
    });
  });

  it('keeps unregistered chunks on the generic ceiling', () => {
    expect(
      classifyBuildAssetBudget({
        file: 'dist/assets/vendor-untracked-large.js',
        sizeBytes: 1_350_000,
        budgetConfig,
      })
    ).toMatchObject({
      maxBytes: 1_250_000,
      budgetLabel: 'chunkMaxBytes',
      budgetSource: 'chunkMaxBytes',
      status: 'blocking',
    });
  });

  it('surfaces HEIC as near-limit, not blocking, while it is inside its dedicated ledger budget', () => {
    expect(
      classifyBuildAssetBudget({
        file: 'dist/assets/vendor-heic2any-ClJ2fQYX.js',
        sizeBytes: 1_350_000,
        budgetConfig,
      })
    ).toMatchObject({
      maxBytes: 1_450_000,
      budgetLabel: 'vendor-heic2any',
      budgetSource: 'chunkPatternBudget',
      budgetUtilizationPct: 93.1,
      status: 'near-limit',
    });
  });

  it('classifies PDF and app shell surfaces against their dedicated budgets', () => {
    expect(
      classifyBuildAssetBudget({
        file: 'dist/assets/vendor-pdfjs-C4G2Lk1-.js',
        sizeBytes: 400_000,
        budgetConfig,
      })
    ).toMatchObject({
      maxBytes: 520_000,
      budgetLabel: 'vendor-pdfjs',
      budgetSource: 'chunkPatternBudget',
      status: 'ok',
    });

    expect(
      classifyBuildAssetBudget({
        file: 'dist/assets/vendor-pdf-lib-BrVFzLGn.js',
        sizeBytes: 440_000,
        budgetConfig,
      })
    ).toMatchObject({
      maxBytes: 430_000,
      budgetLabel: 'vendor-pdf-lib',
      budgetSource: 'chunkPatternBudget',
      status: 'blocking',
    });

    expect(
      classifyBuildAssetBudget({
        file: 'dist/assets/app-authenticated-shell-B_IbeW9R.js',
        sizeBytes: 550_000,
        budgetConfig,
      })
    ).toMatchObject({
      maxBytes: 600_000,
      budgetLabel: 'app-authenticated-shell',
      budgetSource: 'startupChunkBudget',
      status: 'near-limit',
    });
  });
});

describe('bundle budget messages', () => {
  const roots: string[] = [];
  afterEach(() => {
    roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true }));
  });

  const createBudgetFixture = (size: number, category: string, severity = 'error') => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-budget-message-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'scripts/config'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist/assets'), { recursive: true });
    const limit = 635136;
    const config = {
      entryMaxBytes: category === 'entry' ? limit : 2000000,
      chunkMaxBytes: category === 'chunk' ? limit : 2000000,
      precacheMaxBytes: category === 'precache' ? limit : 2000000,
      forbiddenAssetPatterns: [category === 'forbidden' ? '^assets/entry' : 'never-match'],
      startupChunkBudgets:
        category === 'startup'
          ? [{ label: 'shell', source: 'entry', maxBytes: limit, severity }]
          : [],
      chunkPatternBudgets:
        category === 'chunkPattern' ? [{ pattern: '^entry', maxBytes: limit }] : [],
      assetPatternBudgets:
        category === 'assetPattern' ? [{ pattern: '^assets/entry', maxBytes: limit }] : [],
    };
    fs.writeFileSync(path.join(root, 'scripts/config/bundle-budget.json'), JSON.stringify(config));
    fs.writeFileSync(
      path.join(root, 'dist/index.html'),
      '<script src="/assets/entry.js"></script>'
    );
    fs.writeFileSync(path.join(root, 'dist/assets/entry.js'), Buffer.alloc(size));
    fs.writeFileSync(path.join(root, 'dist/service-worker.js'), '{"url":"assets/entry.js"}');
    return root;
  };

  const runBudget = (size: number, category: string, severity = 'error') =>
    evaluateBundleBudget(createBudgetFixture(size, category, severity));

  const runBudgetCli = (root: string) =>
    spawnSync(process.execPath, [path.resolve('scripts/check-bundle-budget.mjs')], {
      cwd: root,
      encoding: 'utf8',
    });

  const categories = [
    ['entry', 'entryMaxBytes'],
    ['chunk', 'chunkMaxBytes'],
    ['precache', 'precacheMaxBytes'],
    ['startup', 'startupChunkBudgets[0].maxBytes'],
    ['chunkPattern', 'chunkPatternBudgets[0].maxBytes'],
    ['assetPattern', 'assetPatternBudgets[0].maxBytes'],
  ];

  it.each(categories)('reports exact small and large excess for %s', (category, key) => {
    for (const excess of [1, 100000]) {
      const result = runBudget(635136 + excess, category);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${635136 + excess} B`);
      expect(result.stderr).toContain('635136 B');
      expect(result.stderr).toContain(`+${excess} B`);
      const line = result.stderr.split('\n').find(line => line.includes(`+${excess} B`));
      expect(line).toContain(category === 'precache' ? 'service-worker.js' : 'entry.js');
      expect(line).toContain(`${635136 + excess} B`);
      expect(line).toContain('635136 B');
      expect(line).toContain(`scripts/config/bundle-budget.json.${key}`);
      expect(result.stderr).toContain('Do not raise limits without the responsible owner');
    }
  });

  it('preserves the CLI success output and exit code below the limits', () => {
    const result = runBudgetCli(createBudgetFixture(1024, 'entry'));
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe(
      '[bundle-budget] OK\n' +
        '[bundle-budget] Entry budget: 620.3 KB | Chunk budget: 1953.1 KB\n' +
        '[bundle-budget] Precache payload: 1.0 KB (1 files, limit 1953.1 KB)\n' +
        '[bundle-budget] Pre-login static JS: 1.0 KB (1 files)\n' +
        '[bundle-budget] Entry asset: entry.js (1.0 KB)\n' +
        '[bundle-budget] Largest chunk: entry.js (1.0 KB)\n'
    );
  });

  it('preserves non-zero CLI exit code on violation', () => {
    const result = runBudgetCli(createBudgetFixture(635137, 'entry'));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('+1 B');
  });

  it('reports transitive pre-login static JS bytes while excluding dynamic imports', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-budget-prelogin-'));
    roots.push(root);
    fs.mkdirSync(path.join(root, 'scripts/config'), { recursive: true });
    fs.mkdirSync(path.join(root, 'dist/assets'), { recursive: true });
    const config = {
      entryMaxBytes: 2000000,
      chunkMaxBytes: 2000000,
      precacheMaxBytes: 2000000,
      forbiddenAssetPatterns: ['never-match'],
      startupChunkBudgets: [],
      chunkPatternBudgets: [],
      assetPatternBudgets: [],
    };
    fs.writeFileSync(path.join(root, 'scripts/config/bundle-budget.json'), JSON.stringify(config));
    fs.writeFileSync(
      path.join(root, 'dist/index.html'),
      '<script type="module" src="/assets/entry.js"></script>'
    );
    const padTo = (content: string, totalBytes: number) =>
      content + ' '.repeat(Math.max(0, totalBytes - Buffer.byteLength(content)));
    fs.writeFileSync(
      path.join(root, 'dist/assets/entry.js'),
      padTo('import{a}from"./boot.js";import("./lazy.js");', 1024)
    );
    fs.writeFileSync(
      path.join(root, 'dist/assets/boot.js'),
      padTo('import"./vendor.js";export const a=1;', 2048)
    );
    fs.writeFileSync(path.join(root, 'dist/assets/vendor.js'), padTo('console.log(1);', 4096));
    fs.writeFileSync(path.join(root, 'dist/assets/lazy.js'), padTo('export const b=2;', 8192));
    fs.writeFileSync(path.join(root, 'dist/service-worker.js'), '{"url":"assets/entry.js"}');

    const result = evaluateBundleBudget(root);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain('[bundle-budget] Pre-login static JS: 7.0 KB (3 files)');
  });

  it.each(categories)('accepts equality for %s', category => {
    const result = runBudget(635136, category);
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('near');
    expect(result.stderr).not.toContain('+0 B');
  });

  it.each(categories)('accepts one byte below the limit for %s', category => {
    expect(runBudget(635135, category).status).toBe(0);
  });

  it('reports a one-byte forbidden asset against its implicit zero-byte allowance', () => {
    const result = runBudget(1, 'forbidden');
    expect(result.status).toBe(1);
    const line = result.stderr.split('\n').find(line => line.includes('Forbidden'));
    expect(line).toContain('assets/entry.js');
    expect(line).toContain('actual 1 B, limit 0 B, excess +1 B');
    expect(line).toContain('scripts/config/bundle-budget.json.forbiddenAssetPatterns[0]');
  });

  it('still rejects an empty forbidden asset because the policy forbids its presence', () => {
    expect(runBudget(0, 'forbidden').status).toBe(1);
  });

  it('keeps startup warn severity successful while explaining the excess', () => {
    const result = runBudget(635137, 'startup', 'warn');
    expect(result.status).toBe(0);
    expect(result.stderr).toContain('+1 B');
  });
});
