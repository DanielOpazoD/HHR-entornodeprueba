import { isDirectCliEntry } from './cliEntry.mjs';
import { createSourceCache, resolveSpecifier } from './sourceModules.mjs';

const ROOTS = ['src', 'functions/lib', 'netlify/functions'];

const buildRuntimeImportGraph = (files, cache) => {
  const fileSet = new Set(files);
  const graph = new Map();
  for (const file of files) {
    const targets = new Set();
    for (const reference of cache.getClassifiedReferences(file)) {
      if (reference.kind !== 'value') continue;
      const target = resolveSpecifier(file, reference.specifier, fileSet);
      if (target) targets.add(target);
    }
    graph.set(file, targets);
  }
  return graph;
};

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

export const checkImportCycles = (
  root = process.cwd(),
  { cache = createSourceCache(root) } = {}
) => {
  const files = ROOTS.flatMap(dir => cache.listProduction(dir));
  const graph = buildRuntimeImportGraph(files, cache);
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
