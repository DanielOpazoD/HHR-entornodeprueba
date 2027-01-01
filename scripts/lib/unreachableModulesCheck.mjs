import fs from 'node:fs';
import path from 'node:path';
import { isDirectCliEntry } from './cliEntry.mjs';
import { createSourceCache, resolveSpecifier } from './sourceModules.mjs';

const CONFIG_PATH = 'scripts/config/unreachable-modules.json';
const HTML_ENTRY = 'index.html';
const FUNCTIONS_DIR = 'netlify/functions';
const CLOUD_FUNCTIONS_ENTRY = 'functions/index.js';
const CLOUD_FUNCTIONS_LIB_DIR = 'functions/lib';
const CLOUD_FUNCTIONS_SCRIPTS_DIR = 'functions/scripts';
const HTML_MODULE_SOURCE = /<script\b[^>]*\bsrc=["']\/(src\/[^"']+)["']/g;

export const checkUnreachableModules = (
  root = process.cwd(),
  { cache = createSourceCache(root) } = {}
) => {
  const exists = relativePath => fs.existsSync(path.join(root, relativePath));

  const config = exists(CONFIG_PATH) ? JSON.parse(cache.readText(CONFIG_PATH)) : {};
  const declaredEntries = (config.entryPoints ?? []).map(entry => entry.file);
  const retained = (config.retained ?? []).flatMap(group => group.files);

  const appModules = cache.listProduction('src');
  const functionModules = cache.listProduction(FUNCTIONS_DIR);
  const cloudFunctionEntry = exists(CLOUD_FUNCTIONS_ENTRY) ? [CLOUD_FUNCTIONS_ENTRY] : [];
  const cloudFunctionLibModules = cache.listProduction(CLOUD_FUNCTIONS_LIB_DIR);
  const cloudFunctionScriptModules = cache.listProduction(CLOUD_FUNCTIONS_SCRIPTS_DIR);
  const modules = new Set([
    ...appModules,
    ...functionModules,
    ...cloudFunctionEntry,
    ...cloudFunctionLibModules,
    ...cloudFunctionScriptModules,
  ]);

  const importsOf = file =>
    cache
      .getClassifiedReferences(file)
      .map(reference => resolveSpecifier(file, reference.specifier, modules))
      .filter(Boolean);

  const htmlEntries = exists(HTML_ENTRY)
    ? [...cache.readText(HTML_ENTRY).matchAll(HTML_MODULE_SOURCE)].map(match => match[1])
    : [];
  const entries = [
    ...htmlEntries,
    ...functionModules,
    ...cloudFunctionEntry,
    ...cloudFunctionScriptModules,
    ...declaredEntries,
  ];

  const reached = new Set();
  const pending = entries.filter(entry => modules.has(entry));
  while (pending.length > 0) {
    const file = pending.pop();
    if (reached.has(file)) continue;
    reached.add(file);
    pending.push(...importsOf(file));
  }

  const retainedSet = new Set(retained);
  const checkedModules = [...appModules, ...cloudFunctionLibModules];
  const missingEntries = declaredEntries.filter(entry => !modules.has(entry));
  const unreachable = checkedModules
    .filter(file => !reached.has(file) && !retainedSet.has(file))
    .sort();
  const staleRetained = retained.filter(file => !modules.has(file) || reached.has(file)).sort();

  if (missingEntries.length + unreachable.length + staleRetained.length === 0) {
    return {
      status: 0,
      stdout: `Unreachable module check passed (${checkedModules.length} modules, ${entries.length} entry points, ${retained.length} retained on purpose).\n`,
      stderr: '',
    };
  }

  const stderrLines = [];
  const report = (title, files, fix) => {
    if (files.length === 0) return;
    stderrLines.push('', title);
    for (const file of files) stderrLines.push(`- ${file}`);
    stderrLines.push(fix);
  };

  report(
    'Modules no entry point of the app reaches:',
    unreachable,
    `Delete each one with the tests that only test it, or import it from the app. If the owner keeps it on purpose, list it under "retained" in ${CONFIG_PATH} with the reason.`
  );
  report(
    'Listed as retained, but reachable again or no longer there:',
    staleRetained,
    `Remove these entries from "retained" in ${CONFIG_PATH}.`
  );
  report(
    'Declared entry points that do not exist:',
    missingEntries,
    `Fix or remove these under "entryPoints" in ${CONFIG_PATH}.`
  );
  return { status: 1, stdout: '', stderr: `${stderrLines.join('\n')}\n` };
};

if (isDirectCliEntry(import.meta.url)) {
  const { status, stdout, stderr } = checkUnreachableModules(process.cwd());
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exit(status);
}
