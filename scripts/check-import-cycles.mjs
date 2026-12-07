#!/usr/bin/env node

/**
 * Blocks runtime import cycles in production code (`src/`, the Firebase Functions in `functions/lib`
 * and the Netlify Functions in `netlify/functions`; tests excluded).
 *
 * In a cycle of static value imports, module evaluation order depends on which file loads
 * first, so a module can read another one's exports before they exist (`undefined`, or a TDZ
 * error). That only shows up at runtime, and only from some entry points. Type-only imports
 * (`import type`, `export type`, or every named specifier marked `type`) are erased when
 * compiling, and dynamic `import()` loads lazily, so neither creates that hazard and neither
 * counts as an edge here. CommonJS is different: a `require()` placed inside a function is how
 * Functions code hides a cycle, and it still runs against a half-loaded module if the cycle is
 * entered from the other side, so every `require()` of a local file counts.
 *
 * The baseline is zero with no allowlist. The last such cycle (the sync runtime and the
 * session cleanup service) was broken when this check was added.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import { listProductionSources, resolveSpecifier } from './lib/sourceModules.mjs';

const ROOTS = ['src', 'functions/lib', 'netlify/functions'];
const STATEMENT =
  /^[ \t]*(?:import|export)[ \t]+([^;]*?)[ \t]*\bfrom[ \t]*['"]([^'"]+)['"]|^[ \t]*import[ \t]*['"]([^'"]+)['"]|\brequire\([ \t]*['"]([^'"]+)['"][ \t]*\)/gm;

/** True when the import or export clause only names types, so nothing remains at runtime. */
const isTypeOnly = clause => {
  if (/^type\b/.test(clause)) return true;
  const named = clause.match(/^\{([\s\S]*)\}$/);
  if (!named) return false;
  const specifiers = named[1]
    .split(',')
    .map(specifier => specifier.trim())
    .filter(Boolean);
  return specifiers.length > 0 && specifiers.every(specifier => /^type\b/.test(specifier));
};

/** Runtime import graph: file → files it imports by value at module evaluation. */
const buildRuntimeImportGraph = (root, files) => {
  const fileSet = new Set(files);
  const graph = new Map();
  for (const file of files) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    const targets = new Set();
    for (const match of source.matchAll(STATEMENT)) {
      const clause = (match[1] ?? '').trim();
      const specifier = match[2] ?? match[3] ?? match[4];
      if (match[2] && isTypeOnly(clause)) continue;
      const target = resolveSpecifier(file, specifier, fileSet);
      if (target) targets.add(target);
    }
    graph.set(file, targets);
  }
  return graph;
};

/** Strongly connected components with more than one file, or a file importing itself. */
const findCycles = graph => {
  let index = 0;
  const indexes = new Map();
  const lowLinks = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];

  const visit = node => {
    indexes.set(node, index);
    lowLinks.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);
    for (const target of graph.get(node) ?? []) {
      if (!indexes.has(target)) {
        visit(target);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(target)));
      } else if (onStack.has(target)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indexes.get(target)));
      }
    }
    if (lowLinks.get(node) !== indexes.get(node)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.push(member);
    } while (member !== node);
    if (component.length > 1 || graph.get(node)?.has(node)) cycles.push(component.sort());
  };

  for (const node of graph.keys()) if (!indexes.has(node)) visit(node);
  return cycles;
};

export const checkImportCycles = (root = process.cwd()) => {
  const files = ROOTS.flatMap(dir => listProductionSources(root, dir));
  const graph = buildRuntimeImportGraph(root, files);
  const cycles = findCycles(graph);

  if (cycles.length === 0) {
    const edges = [...graph.values()].reduce((total, targets) => total + targets.size, 0);
    return {
      status: 0,
      stdout: `Import cycle check passed (${files.length} files, ${edges} runtime imports, 0 cycles).\n`,
      stderr: '',
    };
  }

  const lines = [
    '\nRuntime import cycles (static value imports and require calls):',
    ...cycles.map(cycle => `- [${cycle.length} files] ${cycle.join(' ↔ ')}`),
    '\nBreak each cycle by moving the shared piece to the module that owns it or into a leaf module. In ESM code, import() also works; a require() inside a function does not.',
  ];
  return { status: 1, stdout: '', stderr: `${lines.join('\n')}\n` };
};

if (isDirectCliEntry(import.meta.url)) {
  const { status, stdout, stderr } = checkImportCycles();
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exit(status);
}
