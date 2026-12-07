#!/usr/bin/env node

/**
 * Post-build chunk graph validator.
 *
 * Ensures that vendor chunks never import feature/app chunks, which would
 * create circular load-order dependencies that can crash production when
 * module-scope calls like React.createContext() execute before their
 * dependency (vendor-react) is available.
 *
 * Rules enforced:
 * 1. vendor-* chunks may only import other vendor-* chunks.
 * 2. No circular dependency exists between vendor and feature/app chunks.
 *
 * Run after `npm run build`:
 *   node scripts/check-chunk-graph.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractAssetChunkImports } from './lib/staticChunkImports.mjs';

export const checkChunkGraph = (rootDir = process.cwd()) => {
  const stdoutLines = [];
  const stderrLines = [];
  const logOut = line => stdoutLines.push(line);
  const logErr = line => stderrLines.push(line);
  const finish = status => ({
    status,
    stdout: stdoutLines.length > 0 ? `${stdoutLines.join('\n')}\n` : '',
    stderr: stderrLines.length > 0 ? `${stderrLines.join('\n')}\n` : '',
  });

  const assetsDir = path.join(rootDir, 'dist', 'assets');

  if (!fs.existsSync(assetsDir)) {
    logErr('[chunk-graph] dist/assets not found. Run "npm run build" first.');
    return finish(1);
  }

  const jsFiles = fs.readdirSync(assetsDir).filter(f => f.endsWith('.js'));

  const isVendorChunk = name => name.startsWith('vendor-');
  const isFeatureChunk = name => name.startsWith('feature-');

  const violations = [];

  for (const file of jsFiles) {
    if (!isVendorChunk(file)) continue;

    const content = fs.readFileSync(path.join(assetsDir, file), 'utf8');
    const imports = extractAssetChunkImports(content);
    const allImports = [...new Set([...imports.static, ...imports.dynamic])];

    for (const dep of allImports) {
      if (isFeatureChunk(dep)) {
        violations.push({
          from: file,
          to: dep,
          type: imports.static.includes(dep) ? 'static' : 'dynamic',
        });
      }
    }
  }

  if (violations.length > 0) {
    logErr('[chunk-graph] ❌ Vendor → Feature import violations detected!\n');
    logErr(
      '  These create circular load-order dependencies that crash production\n' +
        '  (e.g. React.createContext() called before vendor-react is loaded).\n'
    );
    for (const v of violations) {
      logErr(`  ${v.from} --[${v.type}]--> ${v.to}`);
    }
    logErr(
      '\n  Fix: remove the app-level manual chunk that causes the cycle,\n' +
        '  or move the shared module to a vendor-safe chunk.\n'
    );
    return finish(1);
  }

  /* ── Additional: detect vendor ↔ vendor cycles ────────────────────────── */

  const vendorGraph = new Map();

  for (const file of jsFiles) {
    if (!isVendorChunk(file)) continue;

    const content = fs.readFileSync(path.join(assetsDir, file), 'utf8');
    const imports = extractAssetChunkImports(content);
    const vendorDeps = imports.static.filter(isVendorChunk);
    vendorGraph.set(file, vendorDeps);
  }

  /** DFS cycle detection among vendor chunks. */
  const detectCycles = graph => {
    const WHITE = 0,
      GRAY = 1,
      BLACK = 2;
    const color = new Map();
    const parent = new Map();
    const cycles = [];

    for (const node of graph.keys()) color.set(node, WHITE);

    const dfs = node => {
      color.set(node, GRAY);
      for (const neighbor of graph.get(node) || []) {
        if (color.get(neighbor) === GRAY) {
          // Reconstruct cycle
          const cycle = [neighbor, node];
          let cur = node;
          while (parent.has(cur) && parent.get(cur) !== neighbor) {
            cur = parent.get(cur);
            cycle.push(cur);
          }
          cycles.push(cycle.reverse());
        } else if (color.get(neighbor) === WHITE) {
          parent.set(neighbor, node);
          dfs(neighbor);
        }
      }
      color.set(node, BLACK);
    };

    for (const node of graph.keys()) {
      if (color.get(node) === WHITE) dfs(node);
    }
    return cycles;
  };

  const cycles = detectCycles(vendorGraph);
  if (cycles.length > 0) {
    logErr('[chunk-graph] ❌ Circular dependencies between vendor chunks!\n');
    for (const cycle of cycles) {
      logErr(`  ${cycle.join(' → ')}`);
    }
    logErr('');
    return finish(1);
  }

  /* ── The login screen paints before loading the clinical shell and its databases ── */

  const LOGIN_FORBIDDEN_CHUNKS = [
    'app-authenticated-shell-',
    'vendor-firebase-firestore-',
    'vendor-localdb-',
    'vendor-query-',
    'vendor-icons-workspace-',
  ];
  const collectStaticChunks = roots => {
    const chunks = new Set(roots);
    for (const file of chunks) {
      const filePath = path.join(assetsDir, file);
      if (!fs.existsSync(filePath)) continue;
      const content = fs.readFileSync(filePath, 'utf8');
      for (const dep of extractAssetChunkImports(content).static) {
        if (fs.existsSync(path.join(assetsDir, dep))) chunks.add(dep);
      }
    }
    return chunks;
  };
  const entryHtml = fs.readFileSync(path.join(rootDir, 'dist', 'index.html'), 'utf8');
  const startupChunks = collectStaticChunks(
    [...entryHtml.matchAll(/<script type="module"[^>]*src="\/assets\/([^"]+)"/g)].map(m => m[1])
  );
  const loginChunks = collectStaticChunks(jsFiles.filter(file => file.startsWith('App-')));
  // App can use local storage for authentication; the clinical workspace and Firestore load separately.
  const forbiddenStartup = new Set([
    ...[...startupChunks].filter(file =>
      LOGIN_FORBIDDEN_CHUNKS.some(prefix => file.startsWith(prefix))
    ),
    ...[...loginChunks].filter(file =>
      [
        'app-authenticated-shell-',
        'vendor-firebase-firestore-',
        'vendor-query-',
        'vendor-icons-workspace-',
      ].some(prefix => file.startsWith(prefix))
    ),
  ]);
  if (forbiddenStartup.size > 0) {
    logErr(
      `[chunk-graph] ❌ The login startup statically loads ${[...forbiddenStartup].join(', ')}.\n` +
        '  Import the module that pulls it with import() where the action happens, or keep the\n' +
        '  startup claim in scripts/config/chunkingPolicy.ts first so manual chunks cannot absorb it.\n'
    );
    return finish(1);
  }

  logOut(
    `[chunk-graph] ✅ No vendor→feature imports. ${vendorGraph.size} vendor chunks acyclic. ` +
      `Startup loads ${startupChunks.size} chunks before the authenticated shell, Firestore and Dexie.`
  );
  return finish(0);
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkChunkGraph(process.cwd());
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exit(result.status);
}
