import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

const GUARD = path.resolve('scripts/lib/unreachableModulesCheck.mjs');
const CONFIG = 'scripts/config/unreachable-modules.json';
const INDEX_HTML = '<script type="module" src="/src/index.tsx"></script>\n';
const roots = [];

const runGuard = files => {
  const root = mkdtempSync(path.join(tmpdir(), 'hhr-unreachable-modules-'));
  roots.push(root);
  for (const [relativePath, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, relativePath)), { recursive: true });
    writeFileSync(path.join(root, relativePath), content);
  }
  const result = spawnSync(process.execPath, [GUARD], { cwd: root, encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('check-unreachable-modules', () => {
  it('reports a module that only its own test imports', () => {
    const { status, output } = runGuard({
      'index.html': INDEX_HTML,
      'src/index.tsx': "import { used } from './used';\nused();\n",
      'src/used.ts': 'export const used = () => 1;\n',
      'src/orphan.ts': 'export const orphan = () => 2;\n',
      'src/tests/orphan.test.ts': "import { orphan } from '../orphan';\norphan();\n",
      'src/orphan.stories.tsx': "import { orphan } from './orphan';\nexport default orphan;\n",
    });

    assert.equal(status, 1);
    assert.ok(output.includes('- src/orphan.ts'));
    assert.ok(!output.includes('- src/used.ts'));
    assert.ok(output.includes('Delete each one with the tests that only test it'));
  });

  it('follows lazy imports, type-only imports, re-exports and worker URLs', () => {
    const { status, output } = runGuard({
      'index.html': INDEX_HTML,
      'src/index.tsx': [
        "import type { Model } from '@/model';",
        "export { helper } from './barrel';",
        'const view = () => import(/* webpackChunkName: "view" */ \'@/view\');',
        "const worker = new Worker(new URL('./parse.worker.ts', import.meta.url));",
        'export const start = (model: Model) => [view, worker, model];',
        '',
      ].join('\n'),
      'src/model.ts': 'export interface Model { id: string }\n',
      'src/barrel/index.ts': "export * from './helper';\n",
      'src/barrel/helper.ts': 'export const helper = 1;\n',
      'src/view.tsx': 'export const View = () => null;\n',
      'src/parse.worker.ts': 'export {};\n',
    });

    assert.ok(output.includes('Unreachable module check passed (6 modules'));
    assert.equal(status, 0);
  });

  it('treats Netlify functions and declared entry points as roots', () => {
    const { status } = runGuard({
      'index.html': INDEX_HTML,
      'src/index.tsx': 'export {};\n',
      'netlify/functions/report.ts': "import { build } from '../../src/server/report';\nbuild();\n",
      'src/server/report.ts': 'export const build = () => 1;\n',
      'src/service-worker.ts': "import { cache } from './pwa/cache';\ncache();\n",
      'src/pwa/cache.ts': 'export const cache = () => 1;\n',
      [CONFIG]: JSON.stringify({
        entryPoints: [{ file: 'src/service-worker.ts', declaredIn: 'vite.config.ts' }],
      }),
    });

    assert.equal(status, 0);
  });

  it('accepts a module retained on purpose and names every stale entry of that list', () => {
    const files = {
      'index.html': INDEX_HTML,
      'src/index.tsx': "import './used';\n",
      'src/used.ts': 'export {};\n',
      'src/kept.ts': 'export const kept = 1;\n',
    };
    const config = kept =>
      JSON.stringify({ retained: [{ reason: 'owner decision pending', files: kept }] });

    assert.equal(runGuard({ ...files, [CONFIG]: config(['src/kept.ts']) }).status, 0);

    const stale = runGuard({
      ...files,
      [CONFIG]: config(['src/kept.ts', 'src/used.ts', 'src/gone.ts']),
    });
    assert.equal(stale.status, 1);
    assert.ok(stale.output.includes('Listed as retained, but reachable again or no longer there:'));
    assert.ok(stale.output.includes('- src/gone.ts'));
    assert.ok(stale.output.includes('- src/used.ts'));
    assert.ok(!stale.output.includes('- src/kept.ts'));
  });

  it('checks reachability in functions/lib from functions/index.js and functions/scripts', () => {
    const { status, output } = runGuard({
      'index.html': INDEX_HTML,
      'src/index.tsx': 'export {};\n',
      'functions/index.js': "const { handler } = require('./lib/used');\nexports.fn = handler;\n",
      'functions/scripts/verify.js': "require('../lib/scriptHelper');\n",
      'functions/lib/used.js':
        "const { nested } = require('./nested');\nmodule.exports = { handler: nested };\n",
      'functions/lib/nested/index.js': 'module.exports = { nested: () => 1 };\n',
      'functions/lib/scriptHelper.js': 'module.exports = { ok: true };\n',
      'functions/lib/orphan.js': 'module.exports = { dead: true };\n',
    });

    assert.equal(status, 1);
    assert.ok(output.includes('- functions/lib/orphan.js'));
    assert.ok(!output.includes('- functions/lib/used.js'));
    assert.ok(!output.includes('- functions/lib/nested/index.js'));
    assert.ok(!output.includes('- functions/lib/scriptHelper.js'));
  });

  it('fails when a declared entry point does not exist', () => {
    const { status, output } = runGuard({
      'index.html': INDEX_HTML,
      'src/index.tsx': 'export {};\n',
      [CONFIG]: JSON.stringify({
        entryPoints: [{ file: 'src/missing-entry.ts', declaredIn: 'nowhere' }],
      }),
    });

    assert.equal(status, 1);
    assert.ok(output.includes('Declared entry points that do not exist:'));
    assert.ok(output.includes('- src/missing-entry.ts'));
  });
});
