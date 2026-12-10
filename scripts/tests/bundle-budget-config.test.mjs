import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { evaluateBundleBudget } from '../check-bundle-budget.mjs';
import { ONLINE_ONLY_PRECACHE_PATTERNS } from '../config/onlineOnlyAssets.mjs';

const readBundleBudgetConfig = () =>
  JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'scripts/config/bundle-budget.json'), 'utf8')
  );

const findBudget = (config, pattern) =>
  config.chunkPatternBudgets.find(budget => budget.pattern === pattern);

const assertPositiveByteCeiling = (value, label) => {
  assert.equal(Number.isInteger(value) && (value ?? 0) > 0, true, label);
};

describe('bundle budget config', () => {
  it('declares valid, deduplicated regex patterns and positive ceilings across all budget groups', () => {
    const config = readBundleBudgetConfig();

    assertPositiveByteCeiling(config.entryMaxBytes, 'entryMaxBytes');
    assertPositiveByteCeiling(config.chunkMaxBytes, 'chunkMaxBytes');
    assertPositiveByteCeiling(config.precacheMaxBytes, 'precacheMaxBytes');

    const chunkPatterns = config.chunkPatternBudgets.map(budget => budget.pattern);
    assert.equal(new Set(chunkPatterns).size, chunkPatterns.length);

    for (const budget of [
      ...config.assetPatternBudgets,
      ...config.chunkPatternBudgets,
      ...config.startupChunkBudgets,
    ]) {
      assertPositiveByteCeiling(budget.maxBytes, budget.pattern ?? 'startup');
      const { pattern } = budget;
      if (pattern) {
        assert.doesNotThrow(() => new RegExp(pattern));
      }
    }

    for (const pattern of config.forbiddenAssetPatterns) {
      assert.doesNotThrow(() => new RegExp(pattern));
    }
  });

  it('keeps explicit ceilings for heavy runtime assets and vendor chunks without micro-budgeting lazy feature chunks', () => {
    const config = readBundleBudgetConfig();

    const excelAsset = config.assetPatternBudgets.find(
      budget => budget.pattern === '^vendor/exceljs\\.bare\\.min\\.js$'
    );
    assertPositiveByteCeiling(excelAsset?.maxBytes, 'exceljs.bare.min.js');
    assert.equal(findBudget(config, '^exceljs\\.min-.*\\.js$'), undefined);

    for (const pattern of [
      '^pdf-.*\\.js$',
      '^vendor-pdf-.*\\.js$',
      '^vendor-pdfjs-.*\\.js$',
      '^pdf\\.worker-.*\\.mjs$',
      '^vendor-heic2any-.*\\.js$',
      '^vendor-zod-.*\\.js$',
      '^vendor-firebase-firestore-.*\\.js$',
      '^vendor-firebase-aux-.*\\.js$',
      '^vendor-firebase-functions-.*\\.js$',
      '^vendor-excel-(?!core-).*\\.js$',
    ]) {
      const budget = findBudget(config, pattern);
      assert.notEqual(budget, undefined, pattern);
      assertPositiveByteCeiling(budget?.maxBytes, pattern);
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
      assert.equal(budget?.severity, 'error', label);
      assertPositiveByteCeiling(budget?.maxBytes, label);
      assert.ok(budget.maxBytes < config.chunkMaxBytes);
    }
  });

  it('keeps the install-time precache policy focused on critical runtime files', () => {
    const config = readBundleBudgetConfig();

    assertPositiveByteCeiling(config.precacheMaxBytes, 'precacheMaxBytes');
    assert.equal(
      ONLINE_ONLY_PRECACHE_PATTERNS.some(pattern => /sessionActivity|auth/i.test(pattern)),
      false
    );
    assert.equal(
      ONLINE_ONLY_PRECACHE_PATTERNS.some(pattern => /upc/i.test(pattern)),
      false
    );
    for (const expectedPattern of [
      '^docs/',
      '^vendor/exceljs\\.bare\\.min\\.js$',
      '^assets/exceljs\\.min-.*\\.js$',
      '^assets/pdf\\.worker-.*\\.mjs$',
      '^assets/vendor-pdfjs-.*\\.js$',
      '^assets/pdf-.*\\.js$',
      '^assets/vendor-pdf-.*\\.js$',
      '^assets/LineChart-.*\\.js$',
      '^assets/vendor-excel-.*\\.js$',
      '^assets/terminologyService-.*\\.js$',
      '^assets/fonasaDatabase-.*\\.js$',
      '^assets/vendor-heic2any-.*\\.js$',
      '^assets/RayenImportButton-.*\\.js$',
      '^assets/PatientDocumentManagerDialog-.*\\.js$',
      '^assets/ClinicalPanelDrawer-.*\\.js$',
    ]) {
      assert.ok(ONLINE_ONLY_PRECACHE_PATTERNS.includes(expectedPattern), expectedPattern);
    }
  });

  it('blocks duplicate bundled ExcelJS runtime assets', () => {
    const config = readBundleBudgetConfig();
    assert.ok(config.forbiddenAssetPatterns.includes('^assets/exceljs\\.min-.*\\.js$'));
  });
});

describe('bundle budget messages', () => {
  const roots = [];
  afterEach(() => {
    roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true }));
  });

  const createBudgetFixture = (size, category, severity = 'error') => {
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

  const runBudget = (size, category, severity = 'error') =>
    evaluateBundleBudget(createBudgetFixture(size, category, severity));

  const runBudgetCli = root =>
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

  for (const [category, key] of categories) {
    it(`reports exact small and large excess for ${category}`, () => {
      for (const excess of [1, 100000]) {
        const result = runBudget(635136 + excess, category);
        assert.equal(result.status, 1);
        assert.ok(result.stderr.includes(`${635136 + excess} B`));
        assert.ok(result.stderr.includes('635136 B'));
        assert.ok(result.stderr.includes(`+${excess} B`));
        const line = result.stderr.split('\n').find(l => l.includes(`+${excess} B`));
        assert.ok(line?.includes(category === 'precache' ? 'service-worker.js' : 'entry.js'));
        assert.ok(line?.includes(`${635136 + excess} B`));
        assert.ok(line?.includes('635136 B'));
        assert.ok(line?.includes(`scripts/config/bundle-budget.json.${key}`));
        assert.ok(result.stderr.includes('Do not raise limits without the responsible owner'));
      }
    });
  }

  it('preserves the CLI success output and exit code below the limits', () => {
    const result = runBudgetCli(createBudgetFixture(1024, 'entry'));
    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes('[chunk-graph] ✅'));
    assert.equal(
      result.stderr,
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
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('+1 B'));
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
    const padTo = (content, totalBytes) =>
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

    assert.equal(result.status, 0);
    assert.ok(result.stderr.includes('[bundle-budget] Pre-login static JS: 7.0 KB (3 files)'));
  });

  for (const [category] of categories) {
    it(`accepts equality for ${category}`, () => {
      const result = runBudget(635136, category);
      assert.equal(result.status, 0);
      assert.ok(result.stderr.includes('near'));
      assert.ok(!result.stderr.includes('+0 B'));
    });

    it(`accepts one byte below the limit for ${category}`, () => {
      assert.equal(runBudget(635135, category).status, 0);
    });
  }

  it('reports a one-byte forbidden asset against its implicit zero-byte allowance', () => {
    const result = runBudget(1, 'forbidden');
    assert.equal(result.status, 1);
    const line = result.stderr.split('\n').find(l => l.includes('Forbidden'));
    assert.ok(line?.includes('assets/entry.js'));
    assert.ok(line?.includes('actual 1 B, limit 0 B, excess +1 B'));
    assert.ok(line?.includes('scripts/config/bundle-budget.json.forbiddenAssetPatterns[0]'));
  });

  it('still rejects an empty forbidden asset because the policy forbids its presence', () => {
    assert.equal(runBudget(0, 'forbidden').status, 1);
  });

  it('keeps startup warn severity successful while explaining the excess', () => {
    const result = runBudget(635137, 'startup', 'warn');
    assert.equal(result.status, 0);
    assert.ok(result.stderr.includes('+1 B'));
  });

  it('enforces chunk pattern budgets on .mjs worker chunks as well as .js chunks', () => {
    const root = createBudgetFixture(1024, 'entry');
    const configPath = path.join(root, 'scripts/config/bundle-budget.json');
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    config.chunkPatternBudgets = [{ pattern: '^pdf\\.worker-.*\\.mjs$', maxBytes: 4096 }];
    fs.writeFileSync(configPath, JSON.stringify(config));
    fs.writeFileSync(path.join(root, 'dist/assets/pdf.worker-abc.mjs'), Buffer.alloc(4097));

    const result = evaluateBundleBudget(root);
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('pdf.worker-abc.mjs'));
    assert.ok(result.stderr.includes('+1 B'));
  });
});
