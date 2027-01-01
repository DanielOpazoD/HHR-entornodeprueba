import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { checkChunkGraph } from '../lib/chunkGraphCheck.mjs';
import {
  extractAssetChunkImports,
  extractDynamicRelativeJsImports,
  extractStaticRelativeJsImports,
} from '../lib/staticChunkImports.mjs';

const roots = [];

afterEach(() => {
  roots.splice(0).forEach(root => fs.rmSync(root, { recursive: true, force: true }));
});

const createChunkGraphFixture = (assets, entryChunk = 'entry.js') => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'chunk-graph-check-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'dist', 'assets'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'dist', 'index.html'),
    `<script type="module" src="/assets/${entryChunk}"></script>`
  );
  for (const [name, content] of Object.entries(assets)) {
    fs.writeFileSync(path.join(root, 'dist', 'assets', name), content);
  }
  return root;
};

const runChunkGraph = (assets, entryChunk = 'entry.js') =>
  checkChunkGraph(createChunkGraphFixture(assets, entryChunk));

describe('staticChunkImports extractor', () => {
  it('captures both from-imports and bare side-effect imports while excluding dynamic import()', () => {
    const chunk = [
      'import"./vendor-side-effect.js";',
      'import { a } from "./vendor-named.js";',
      "export * from './vendor-reexport.js';",
      'const lazy = () => import("./feature-lazy.js");',
      'const lazySpaced = () => import( "../outside.js" );',
    ].join('\n');

    assert.deepEqual(extractStaticRelativeJsImports(chunk), [
      './vendor-side-effect.js',
      './vendor-named.js',
      './vendor-reexport.js',
    ]);
    assert.deepEqual(extractDynamicRelativeJsImports(chunk), [
      './feature-lazy.js',
      '../outside.js',
    ]);
    assert.deepEqual(extractAssetChunkImports(chunk), {
      static: ['vendor-side-effect.js', 'vendor-named.js', 'vendor-reexport.js'],
      dynamic: ['feature-lazy.js'],
    });
  });

  it('ignores fake import/export strings and comments inside bundled vendor code', () => {
    const chunk = [
      '/* import "./feature-comment.js"; */',
      "const doc = \"export * from './feature-string.js'; import('./feature-dynamic-string.js')\";",
      'import { real } from "./vendor-real.js";',
      'export const out = [doc, real];',
    ].join('\n');

    assert.deepEqual(extractAssetChunkImports(chunk), {
      static: ['vendor-real.js'],
      dynamic: [],
    });
  });
});

describe('check-chunk-graph.mjs', () => {
  it('fails on a synthetic mutual side-effect cycle between vendor chunks', () => {
    const result = runChunkGraph({
      'entry.js': 'import"./vendor-a.js";',
      'vendor-a.js': 'import"./vendor-b.js";export const a=1;',
      'vendor-b.js': 'import"./vendor-a.js";export const b=2;',
    });

    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('Circular dependencies between vendor chunks'));
    assert.ok(result.stderr.includes('vendor-a.js'));
    assert.ok(result.stderr.includes('vendor-b.js'));
  });

  it('fails on a mixed named-import and bare side-effect cycle between vendor chunks', () => {
    const result = runChunkGraph({
      'entry.js': 'import{a}from"./vendor-a.js";console.log(a);',
      'vendor-a.js': 'import{b}from"./vendor-b.js";export const a=b;',
      'vendor-b.js': 'import"./vendor-a.js";export const b=1;',
    });

    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('Circular dependencies between vendor chunks'));
  });

  it('fails when a vendor chunk performs a bare side-effect import of a feature or app chunk', () => {
    const result = runChunkGraph({
      'entry.js': 'import"./vendor-core.js";',
      'vendor-core.js': 'import"./CensusRouteView-abc.js";',
      'CensusRouteView-abc.js': 'export const ok=true;',
    });

    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes('Vendor → Feature import violations'));
    assert.ok(result.stderr.includes('vendor-core.js --[static]--> CensusRouteView-abc.js'));
  });

  it('allows vendor chunks to dynamically import explicit _unused-* optional stubs', () => {
    const result = runChunkGraph({
      'entry.js': 'import"./vendor-pdf-core.js";',
      'vendor-pdf-core.js': 'export const load=()=>import("./_unused-jspdf-optional_canvg.js");',
      '_unused-jspdf-optional_canvg.js': 'export default {};',
    });

    assert.equal(result.status, 0);
  });

  it('passes on an acyclic chain of static side-effect vendor imports', () => {
    const result = runChunkGraph({
      'entry.js': 'import"./vendor-a.js";',
      'vendor-a.js': 'import"./vendor-b.js";',
      'vendor-b.js': 'import"./vendor-c.js";',
      'vendor-c.js': 'export const c=3;',
    });

    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes('3 vendor chunks acyclic'));
    assert.ok(result.stdout.includes('Startup loads 4 chunks'));
  });

  it('does not treat a dynamic import() as a static vendor cycle or pre-login startup load', () => {
    const result = runChunkGraph({
      'entry.js':
        'import"./vendor-a.js";export const load=()=>import("./app-authenticated-shell-1.js");',
      'vendor-a.js': 'import"./vendor-b.js";',
      'vendor-b.js': 'export const loadA=()=>import("./vendor-a.js");',
      'app-authenticated-shell-1.js': 'export const shell=true;',
    });

    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes('2 vendor chunks acyclic'));
    assert.ok(result.stdout.includes('Startup loads 3 chunks'));
  });

  for (const chunk of [
    'vendor-firebase-firestore-1.js',
    'vendor-localdb-1.js',
    'vendor-query-1.js',
    'vendor-icons-workspace-1.js',
  ]) {
    it(`rejects a static startup import of ${chunk}`, () => {
      const result = runChunkGraph({
        'entry.js': 'import"./boot.js";',
        'boot.js': `import "./${chunk}";`,
        [chunk]: 'export const db={};',
      });

      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes(chunk));
    });
  }

  for (const chunk of [
    'app-authenticated-shell-1.js',
    'vendor-localdb-1.js',
    'vendor-firebase-firestore-1.js',
  ]) {
    it(`rejects ${chunk} imported statically by the public App chunk`, () => {
      const result = runChunkGraph({
        'entry.js': 'const app=()=>import("./App-1.js");',
        'App-1.js': 'import"./shared-1.js";',
        'shared-1.js': `import"./${chunk}";`,
        [chunk]: 'export const shell=true;',
      });

      assert.equal(result.status, 1);
      assert.ok(result.stderr.includes(chunk));
    });
  }

  it('exposes the same result through the CLI entrypoint', () => {
    const root = createChunkGraphFixture({
      'entry.js': 'import"./vendor-a.js";',
      'vendor-a.js': 'export const a=1;',
    });
    const result = spawnSync(process.execPath, [path.resolve('scripts/lib/chunkGraphCheck.mjs')], {
      cwd: root,
      encoding: 'utf8',
    });

    assert.equal(result.status, 0);
    assert.ok(result.stdout.includes('1 vendor chunks acyclic'));
  });
});
