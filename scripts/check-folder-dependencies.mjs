#!/usr/bin/env node

/**
 * Single AST dependency and architecture boundary check over `src/` and `netlify/functions/`.
 *
 * Enforces unconditionally (zero-exception policy):
 * 1. Top-level folder layer direction (`scripts/folder-dependency-matrix.json`): value & deferred
 *    references point only to the same or lower layers (`import type` may cross any direction).
 * 2. Shared UI (`components/`) opens no data service (Firestore, Storage, Dexie, IndexedDB).
 * 3. Netlify Functions import only Layer 0 (pure core) from `src/`.
 * 4. Controllers and hooks never import component implementations (`.tsx`/`.jsx` under `/components/`),
 *    and feature-restricted layers (`controllers`, `hooks`, `domain`, `types`) never cross features.
 * 5. Domain modules (`src/domain/` and `src/features/<feature>/domain/`) stay pure: no browser/storage/network
 *    globals (`window`, `document`, `localStorage`, `sessionStorage`, `fetch`) and no runtime imports
 *    from impure layers (`services`, `hooks`, `context`, `components`, `views`, `app-shell`, or
 *    same-feature `services`, `hooks`, `bridge`, `workflow`, `components`).
 *
 * `--ownership` prints shared modules reached by a single feature (informational report).
 */

import fs from 'node:fs';
import path from 'node:path';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import { checkDeclaredDependencies } from './lib/declaredDependenciesCheck.mjs';
import { checkImportCycles } from './lib/importCyclesCheck.mjs';
import {
  createSourceCache,
  findUsedGlobals,
  parseSourceFile,
  resolveSpecifier,
} from './lib/sourceModules.mjs';
import { checkUnreachableModules } from './lib/unreachableModulesCheck.mjs';

export const POLICY_PATH = 'scripts/folder-dependency-matrix.json';
const ENTRY_POINTS_PATH = 'scripts/config/unreachable-modules.json';
const NETLIFY_DIR = 'netlify/functions';
export const ROOT_FOLDER = '(raíz)';
const KIND_LABEL = { value: 'valor', deferred: 'carga diferida', type: 'tipo' };
const BOUND_KINDS = new Set(['value', 'deferred']);
const FEATURE_RESTRICTED_CROSS_IMPORT_LAYERS = new Set([
  'controllers',
  'hooks',
  'domain',
  'types',
  'workflow',
]);
const DOMAIN_FORBIDDEN_GLOBALS = ['window', 'document', 'localStorage', 'sessionStorage', 'fetch'];
const DOMAIN_FORBIDDEN_TOP_LEVEL_FOLDERS = new Set([
  'services',
  'hooks',
  'context',
  'components',
  'views',
  'app-shell',
  ROOT_FOLDER,
]);
const DOMAIN_FORBIDDEN_FEATURE_SUBLAYERS = [
  '/services/',
  '/hooks/',
  '/bridge/',
  '/workflow/',
  '/components/',
];

const isFeatureDomainFile = relativePath => /^src\/features\/[^/]+\/domain\//.test(relativePath);
const isDomainFile = relativePath =>
  relativePath.startsWith('src/domain/') || isFeatureDomainFile(relativePath);

const relationKey = ({ from, to, kind }) => `${from}|${to}|${kind}`;

const readJson = (root, relativePath, fallback) => {
  const absolute = path.join(root, relativePath);
  return fs.existsSync(absolute) ? JSON.parse(fs.readFileSync(absolute, 'utf8')) : fallback;
};

/** `src/services/x.ts` → `services`; `src/App.tsx` → `(raíz)`; null outside `src/`. */
export const folderOf = file => {
  const parts = file.split('/');
  if (parts[0] !== 'src') return null;
  return parts.length > 2 ? parts[1] : ROOT_FOLDER;
};

const resolveFeatureLayer = relativePath => {
  if (relativePath.includes('/controllers/')) return 'controllers';
  if (relativePath.includes('/hooks/')) return 'hooks';
  if (relativePath.includes('/domain/')) return 'domain';
  if (relativePath.includes('/types/')) return 'types';
  if (relativePath.includes('/components/')) return 'components';
  return null;
};

const resolveFeatureName = relativePath => {
  const match = relativePath.match(/^src\/features\/([^/]+)\//);
  return match ? match[1] : null;
};

const readPolicy = root => {
  const policy = readJson(root, POLICY_PATH, null);
  const problems = [];
  if (!policy || !Array.isArray(policy.layers) || policy.layers.length === 0) {
    return { problems: [`${POLICY_PATH} no define "layers".`] };
  }
  const layerOf = new Map();
  const nameOf = new Map();
  for (const entry of policy.layers) {
    if (!Number.isInteger(entry?.layer) || !Array.isArray(entry.folders)) {
      problems.push(`Cada capa de ${POLICY_PATH} necesita "layer" (entero) y "folders".`);
      continue;
    }
    nameOf.set(entry.layer, entry.name ?? `capa ${entry.layer}`);
    for (const folder of entry.folders) {
      if (layerOf.has(folder)) problems.push(`La carpeta «${folder}» figura en dos capas.`);
      layerOf.set(folder, entry.layer);
    }
  }
  const dataAccess = policy.dataAccess ?? {};
  const netlifyBoundary = policy.netlifyBoundary ?? null;
  if (!Array.isArray(dataAccess.from) || !Array.isArray(dataAccess.packages)) {
    problems.push(`${POLICY_PATH} necesita "dataAccess" con "from" y "packages".`);
  }
  if (netlifyBoundary !== null && !Number.isInteger(netlifyBoundary.allowedMaxLayer)) {
    problems.push(`${POLICY_PATH} necesita "netlifyBoundary.allowedMaxLayer" (entero).`);
  }
  return { problems, layerOf, nameOf, dataAccess, netlifyBoundary, policy };
};

const readGraph = (root, dataGlobals = [], cache = createSourceCache(root)) => {
  const appFiles = cache.listProduction('src');
  const netlifyFiles = cache.listProduction(NETLIFY_DIR);
  const known = new Set([...appFiles, ...netlifyFiles]);
  const edges = [];
  const packageReferences = [];
  const domainGlobalViolations = [];
  const domainGlobalsToCheck = [...new Set([...dataGlobals, ...DOMAIN_FORBIDDEN_GLOBALS])];
  for (const from of [...appFiles, ...netlifyFiles]) {
    const source = cache.readText(from);
    const domainFile = isDomainFile(from);
    const globalsToCheck = domainFile ? domainGlobalsToCheck : dataGlobals;
    let tree;
    if (globalsToCheck.some(name => source.includes(name))) {
      tree = parseSourceFile(from, source, true);
      const usedGlobals = findUsedGlobals(from, source, globalsToCheck, tree);
      for (const name of dataGlobals) {
        if (usedGlobals.has(name)) {
          packageReferences.push({ from, specifier: name, kind: 'global' });
        }
      }
      if (domainFile) {
        for (const globalName of DOMAIN_FORBIDDEN_GLOBALS) {
          if (usedGlobals.has(globalName)) {
            domainGlobalViolations.push({ file: from, global: globalName });
          }
        }
      }
    }
    for (const reference of cache.getClassifiedReferences(from, tree)) {
      const to = resolveSpecifier(from, reference.specifier, known);
      if (to && to !== from) edges.push({ from, to, ...reference });
      else if (!to && !/^[./@]/.test(reference.specifier) && reference.kind !== 'type')
        packageReferences.push({ from, ...reference });
    }
  }
  return { appFiles, edges, packageReferences, domainGlobalViolations };
};

const computeConsumers = (root, appFiles, edges, layerOf, featureLayer) => {
  const declaredEntries = new Map(
    (readJson(root, ENTRY_POINTS_PATH, {}).entryPoints ?? []).map(entry => [
      entry.file,
      `entrada: ${entry.declaredIn}`,
    ])
  );
  const importers = new Map();
  for (const edge of edges) {
    if (!importers.has(edge.to)) importers.set(edge.to, new Set());
    importers.get(edge.to).add(edge.from);
  }
  const ownLabel = file => {
    const folder = folderOf(file);
    if (folder === null) return 'Netlify Functions';
    if (folder === 'features') return `features/${file.split('/')[2]}`;
    if (layerOf.get(folder) > featureLayer) return 'composición';
    return null;
  };
  const consumersOf = new Map();
  for (const file of appFiles) {
    if (ownLabel(file) !== null) continue;
    const labels = new Set();
    const visited = new Set([file]);
    const pending = [file];
    while (pending.length > 0) {
      const current = pending.pop();
      if (declaredEntries.has(current)) labels.add(declaredEntries.get(current));
      for (const importer of importers.get(current) ?? []) {
        if (visited.has(importer)) continue;
        visited.add(importer);
        const label = ownLabel(importer);
        if (label) labels.add(label);
        else pending.push(importer);
      }
    }
    consumersOf.set(file, labels);
  }
  return consumersOf;
};

const findDataServices = (
  appFiles,
  edges,
  packageReferences,
  { packages, globals = [], modules = [] }
) => {
  const opensData = specifier =>
    globals.find(name => specifier === name) ??
    packages.find(name => specifier === name || specifier.startsWith(`${name}/`));
  const isService = file => folderOf(file) === 'services';
  const reasons = new Map();
  for (const file of appFiles) {
    const listed = modules.find(entry =>
      entry.endsWith('/') ? file.startsWith(entry) : file === entry
    );
    if (listed && isService(file)) reasons.set(file, { package: listed, declared: true });
  }
  for (const reference of packageReferences) {
    const name = opensData(reference.specifier);
    if (name && isService(reference.from) && !reasons.has(reference.from))
      reasons.set(reference.from, { package: name });
  }
  const runtimeEdges = edges.filter(
    edge => edge.kind !== 'type' && isService(edge.from) && isService(edge.to)
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const edge of runtimeEdges) {
      if (reasons.has(edge.from) || !reasons.has(edge.to)) continue;
      reasons.set(edge.from, { package: reasons.get(edge.to).package, via: edge.to });
      grew = true;
    }
  }
  return reasons;
};

const collectIntraLayerViolations = edges => {
  const seen = new Set();
  const violations = [];
  const pushUnique = (rule, importer, imported) => {
    const key = `${rule}\0${importer}\0${imported}`;
    if (seen.has(key)) return;
    seen.add(key);
    violations.push({ rule, importer, imported });
  };

  for (const edge of edges) {
    const importer = edge.from;
    const imported = edge.to;
    if (!importer.startsWith('src/') || !imported.startsWith('src/')) continue;

    const importedExt = path.extname(imported);
    const importedIsComponentImplementation =
      imported.includes('/components/') && (importedExt === '.tsx' || importedExt === '.jsx');

    if (importer.includes('/controllers/') && importedIsComponentImplementation) {
      pushUnique('controllers-must-not-import-component-implementation', importer, imported);
    }
    if (importer.includes('/hooks/') && importedIsComponentImplementation) {
      pushUnique('hooks-must-not-import-component-implementation', importer, imported);
    }

    const importerFeature = resolveFeatureName(importer);
    const importedFeature = resolveFeatureName(imported);
    const importerLayer = resolveFeatureLayer(importer);
    if (
      importerFeature &&
      importedFeature &&
      importerFeature !== importedFeature &&
      importerLayer &&
      FEATURE_RESTRICTED_CROSS_IMPORT_LAYERS.has(importerLayer)
    ) {
      pushUnique('feature-restricted-layers-must-not-cross-import', importer, imported);
    }

    if (BOUND_KINDS.has(edge.kind) && isFeatureDomainFile(importer)) {
      const importedFolder = folderOf(imported);
      const isImpureTopLevel =
        importedFolder !== null && DOMAIN_FORBIDDEN_TOP_LEVEL_FOLDERS.has(importedFolder);
      const isImpureFeatureSublayer =
        importedFolder === 'features' &&
        DOMAIN_FORBIDDEN_FEATURE_SUBLAYERS.some(sublayer => imported.includes(sublayer));
      if (isImpureTopLevel || isImpureFeatureSublayer) {
        pushUnique('domain-must-not-import-impure-layer', importer, imported);
      }
    }
  }

  return violations;
};

export const analyzeFolderDependencies = (root = process.cwd(), { cache } = {}) => {
  const policy = readPolicy(root);
  if (policy.problems.length > 0) return { problems: policy.problems };
  const { layerOf, nameOf, dataAccess, netlifyBoundary } = policy;
  const featureLayer = layerOf.get('features');
  const { appFiles, edges, packageReferences, domainGlobalViolations } = readGraph(
    root,
    dataAccess.globals ?? [],
    cache
  );
  const problems = [];
  const unknownFolders = [
    ...new Set(appFiles.map(folderOf).filter(folder => !layerOf.has(folder))),
  ].sort();
  for (const folder of unknownFolders) {
    problems.push(
      `src/${folder === ROOT_FOLDER ? '' : `${folder}/`} no tiene capa: agrégala a una de las capas de ${POLICY_PATH}.`
    );
  }
  if (problems.length > 0) return { problems };

  const counts = { value: 0, deferred: 0, type: 0 };
  const upward = new Map();
  const upwardTypes = new Set();
  for (const edge of edges) {
    const fromFolder = folderOf(edge.from);
    const toFolder = folderOf(edge.to);
    if (fromFolder === null || toFolder === null || fromFolder === toFolder) continue;
    counts[edge.kind] += 1;
    if (layerOf.get(toFolder) <= layerOf.get(fromFolder)) continue;
    if (!BOUND_KINDS.has(edge.kind)) {
      upwardTypes.add(`${edge.from}|${edge.to}`);
      continue;
    }
    const relation = { from: edge.from, to: edge.to, kind: edge.kind };
    if (!upward.has(relationKey(relation)))
      upward.set(relationKey(relation), { ...relation, edge });
  }

  const dataServices = findDataServices(appFiles, edges, packageReferences, dataAccess);
  const dataReads = new Map();
  for (const edge of edges) {
    if (!dataAccess.from.includes(folderOf(edge.from)) || !BOUND_KINDS.has(edge.kind)) continue;
    if (!dataServices.has(edge.to)) continue;
    const relation = { from: edge.from, to: edge.to, kind: edge.kind };
    if (!dataReads.has(relationKey(relation)))
      dataReads.set(relationKey(relation), { ...relation, edge, data: dataServices.get(edge.to) });
  }

  const netlifyCrossings = new Map();
  if (netlifyBoundary !== null) {
    for (const edge of edges) {
      if (!edge.from.startsWith(`${NETLIFY_DIR}/`) || !BOUND_KINDS.has(edge.kind)) continue;
      const toFolder = folderOf(edge.to);
      if (toFolder === null || layerOf.get(toFolder) <= netlifyBoundary.allowedMaxLayer) continue;
      const relation = { from: edge.from, to: edge.to, kind: edge.kind };
      if (!netlifyCrossings.has(relationKey(relation)))
        netlifyCrossings.set(relationKey(relation), { ...relation, edge });
    }
  }

  const layerViolations = collectIntraLayerViolations(edges);
  let cachedConsumersOf = null;
  const describe = file => {
    const folder = folderOf(file);
    return { folder, layer: layerOf.get(folder), name: nameOf.get(layerOf.get(folder)) };
  };
  return {
    problems,
    counts,
    upward: [...upward.values()],
    upwardTypeRelations: upwardTypes.size,
    dataReads: [...dataReads.values()],
    dataServiceCount: dataServices.size,
    netlifyCrossings: [...netlifyCrossings.values()],
    netlifyAllowedMaxLayer: netlifyBoundary?.allowedMaxLayer ?? null,
    layerViolations,
    domainGlobalViolations,
    policy: policy.policy,
    get consumersOf() {
      cachedConsumersOf ??= computeConsumers(root, appFiles, edges, layerOf, featureLayer);
      return cachedConsumersOf;
    },
    describe,
  };
};

const ownerOf = (consumersOf, file) => {
  const labels = [...(consumersOf.get(file) ?? [])];
  return labels.length === 1 && labels[0].startsWith('features/') ? labels[0] : null;
};

const formatUpward = (analysis, relation) => {
  const { describe, consumersOf } = analysis;
  const from = describe(relation.from);
  const to = describe(relation.to);
  const owner = to.folder === 'features' ? ownerOf(consumersOf, relation.from) : null;
  const targetFeature = to.folder === 'features' ? `features/${relation.to.split('/')[2]}` : null;
  const advice =
    owner && owner === targetFeature
      ? `${relation.from} solo lo usa ${owner}: muévelo a src/${owner}/.`
      : `mueve hacia abajo lo que comparten (lo que ${relation.from} usa de ${relation.to}, a la capa ${from.layer} o menor), o lleva a su feature lo que solo usa una feature. Si basta el tipo, usa «import type».`;
  return [
    `- ${relation.from}:${relation.edge.line} → ${relation.to} (${KIND_LABEL[relation.kind]}, «${relation.edge.specifier}»)`,
    `  ${from.folder} está en la capa ${from.layer} (${from.name}) y ${to.folder} en la capa ${to.layer} (${to.name}): una capa depende solo de la suya o de las de abajo.`,
    `  Qué hacer: ${advice}`,
  ];
};

const formatDataRead = (analysis, relation) => {
  const { package: name, via, declared } = relation.data;
  const source = declared ? `${name} (en "dataAccess.modules")` : name;
  const how = via
    ? `llega a ${source} por ${via}`
    : declared
      ? `figura en "dataAccess.modules"`
      : `usa ${name}`;
  const from = analysis.describe(relation.from);
  return [
    `- ${relation.from}:${relation.edge.line} → ${relation.to} (${KIND_LABEL[relation.kind]}, «${relation.edge.specifier}»)`,
    `  ${from.folder} es ${from.name} sin acceso a datos, y ${relation.to} abre datos: ${how}.`,
    `  Qué hacer: sube la lectura o la escritura a un hook o contexto (capa 3) o a la feature que la usa, y entrega al componente los datos y las acciones por props. Si basta el tipo, usa «import type».`,
  ];
};

const formatNetlifyCrossing = (analysis, relation) => {
  const to = analysis.describe(relation.to);
  return [
    `- ${relation.from}:${relation.edge.line} → ${relation.to} (${KIND_LABEL[relation.kind]}, «${relation.edge.specifier}»)`,
    `  Las funciones de Netlify solo pueden importar capa ${analysis.netlifyAllowedMaxLayer} desde src/, y ${to.folder} está en la capa ${to.layer} (${to.name}).`,
    `  Qué hacer: mueve el contrato o la regla pura a la capa ${analysis.netlifyAllowedMaxLayer} (domain/, shared/, utils/, constants/, schemas/ o types/). Si basta el tipo, usa «import type».`,
  ];
};

const formatOwnership = analysis => {
  const byFeature = new Map();
  for (const [file] of analysis.consumersOf) {
    const owner = ownerOf(analysis.consumersOf, file);
    if (!owner) continue;
    if (!byFeature.has(owner)) byFeature.set(owner, []);
    byFeature.get(owner).push(file);
  }
  const total = [...byFeature.values()].reduce((sum, files) => sum + files.length, 0);
  const lines = [
    `Informe de pertenencia (no es una regla): ${total} módulos compartidos que alcanza una sola feature.`,
    'Cada uno abre una revisión de su dueño; muévelo a la feature solo si el dueño lo confirma.',
  ];
  for (const [owner, files] of [...byFeature].sort((a, b) => b[1].length - a[1].length)) {
    lines.push('', `${owner} (${files.length}):`, ...files.sort().map(file => `- ${file}`));
  }
  return `${lines.join('\n')}\n`;
};

export const checkFolderDependencies = (root = process.cwd(), options = {}) => {
  const analysis = analyzeFolderDependencies(root, options);
  if (analysis.problems.length > 0) {
    return { status: 1, stdout: '', stderr: `${analysis.problems.join('\n')}\n` };
  }
  const { counts, upward, dataReads, netlifyCrossings, layerViolations, domainGlobalViolations } =
    analysis;
  const lines = [];
  if (upward.length > 0) {
    lines.push(`\nDependencias hacia arriba prohibidas (regla en ${POLICY_PATH}):`);
    for (const relation of upward) lines.push(...formatUpward(analysis, relation));
  }
  if (dataReads.length > 0) {
    lines.push(`\nInterfaz compartida que abre datos (regla "dataAccess" en ${POLICY_PATH}):`);
    for (const relation of dataReads) lines.push(...formatDataRead(analysis, relation));
  }
  if (netlifyCrossings.length > 0) {
    lines.push(
      `\nFunciones de Netlify importando capas no puras de src/ (regla "netlifyBoundary" en ${POLICY_PATH}):`
    );
    for (const relation of netlifyCrossings)
      lines.push(...formatNetlifyCrossing(analysis, relation));
  }
  if (layerViolations.length > 0) {
    lines.push('\nViolaciones de capa interna:');
    for (const { rule, importer, imported } of layerViolations) {
      lines.push(`- [${rule}] ${importer} -> ${imported}`);
    }
  }
  if (domainGlobalViolations.length > 0) {
    lines.push(
      `\nMódulos de dominio usando globales impuros (${DOMAIN_FORBIDDEN_GLOBALS.join(', ')}):`
    );
    for (const { file, global: globalName } of domainGlobalViolations) {
      lines.push(`- [domain-must-not-use-browser-globals] ${file} usa global «${globalName}»`);
    }
  }
  if (lines.length > 0) return { status: 1, stdout: '', stderr: `${lines.join('\n')}\n` };
  const netlifySummary =
    analysis.netlifyAllowedMaxLayer !== null
      ? ` 0 cruces de Netlify fuera de capa ${analysis.netlifyAllowedMaxLayer}.`
      : '';
  const summary =
    `Folder dependency checks passed: ${counts.value} referencias de valor, ${counts.deferred} diferidas y ${counts.type} de tipo entre carpetas; ` +
    `0 relaciones hacia arriba (${analysis.upwardTypeRelations} de tipo permitidas); ` +
    `0 lecturas de datos desde la interfaz compartida (${analysis.dataServiceCount} módulos de services abren datos); ` +
    `0 violaciones de capa interna.${netlifySummary}`;
  return { status: 0, stdout: `${summary}\n`, stderr: '' };
};

export const runBoundaryChecks = (root = process.cwd()) => {
  const cache = createSourceCache(root);
  const checks = [
    checkFolderDependencies(root, { cache }),
    checkImportCycles(root, { cache }),
    checkDeclaredDependencies(root, { cache }),
    checkUnreachableModules(root, { cache }),
  ];
  return {
    status: checks.some(result => result.status !== 0) ? 1 : 0,
    stdout: checks.map(result => result.stdout).join(''),
    stderr: checks.map(result => result.stderr).join(''),
  };
};

if (isDirectCliEntry(import.meta.url)) {
  if (process.argv.includes('--ownership')) {
    const analysis = analyzeFolderDependencies();
    if (analysis.problems.length > 0) {
      process.stderr.write(`${analysis.problems.join('\n')}\n`);
      process.exitCode = 1;
    } else process.stdout.write(formatOwnership(analysis));
  } else {
    const { status, stdout, stderr } = runBoundaryChecks(process.cwd());
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    process.exitCode = status;
  }
}
