#!/usr/bin/env node
import fs from 'node:fs';
import { getChangedFiles } from './lib/changedFiles.mjs';
import {
  resolveCommandConcurrency,
  runCommandsWithConcurrency,
} from './lib/parallelCommandRunner.mjs';

const started = Date.now();
const reportOutcome = ({ task, status, error, stdout, stderr, durationMs }) => {
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  console.log(
    `[changed] ${task.command} ${task.args.join(' ')}: ${(durationMs / 1000).toFixed(1)} s`
  );
  if (status !== 0) {
    console.error(`[changed] ${task.repair}${error ? ` (${error.message})` : ''}`);
    process.exitCode = 1;
  }
};

try {
  const changed = getChangedFiles();
  console.log(`[changed] ${changed.size} archivos respecto de origin/main y cambios locales.`);
  const matches = pattern => [...changed].some(file => pattern.test(file));
  const checks = [
    [
      'source-patterns',
      /^src\//,
      'Corrige el patrón prohibido o conserva los datos conocidos y propaga el error de lectura.',
    ],
    [
      'secret-leaks',
      /./,
      'Retira secretos y artefactos prohibidos; revisa el diagnóstico anterior.',
    ],
    [
      'repo-hygiene',
      /^(?:Formularios\/|Hospital Salvador\/|printables\/|apps\/horas-extras\/|docs\/|[^/]+\.png$|AGENTS\.md$|\.nvmrc$|netlify\.toml$)/i,
      'Corrige higiene de repo, enlaces de runbooks o paridad de Node como indica el control.',
    ],
    [
      'folder-dependencies',
      /^(src\/|functions\/lib\/|netlify\/|e2e\/|scripts\/|[^/]+\.(?:[cm]?[jt]sx?|json)$)/,
      'Corrige dependencias entre capas, ciclos, paquetes no declarados o módulos inalcanzables como indica el control.',
    ],
    [
      'clinical-clock',
      /^(src\/|functions\/|netlify\/|e2e\/|playwright[\w.-]*\.config\.ts$)/,
      'Usa el reloj del hospital (src/utils/clinicalTimeZone.ts) como indica el control.',
    ],
    [
      'shared-functions-contracts',
      /^(src\/|functions\/)/,
      'Los contratos compartidos o el analizador CUDYR del servidor quedaron distintos de su fuente: regenera los bundles en functions/lib/generated/ y agrégalos al commit.',
    ],
  ];
  const tasks = [];
  for (const [name, pattern, repair] of checks) {
    if (matches(pattern) || matches(/^package(?:-lock)?\.json$/) || matches(/^scripts\//)) {
      tasks.push({ command: 'npm', args: ['run', '-s', `check:${name}`], repair });
    }
  }
  const files = [...changed].filter(file => fs.existsSync(file) && fs.statSync(file).isFile());
  for (let index = 0; index < files.length; index += 50) {
    const batch = files.slice(index, index + 50);
    tasks.push({
      command: './node_modules/.bin/prettier',
      args: ['--check', '--ignore-unknown', ...batch],
      repair: 'Ejecuta prettier --write sobre los archivos indicados.',
    });
    const code = batch.filter(file => /\.(?:[cm]?[jt]sx?)$/.test(file));
    if (code.length) {
      tasks.push({
        command: './node_modules/.bin/eslint',
        args: ['--max-warnings', '0', '--no-warn-ignored', ...code],
        repair: 'Corrige los errores ESLint indicados.',
      });
    }
  }
  const outcomes = await runCommandsWithConcurrency(tasks, {
    concurrency: resolveCommandConcurrency(4),
  });
  for (const outcome of outcomes) {
    reportOutcome(outcome);
  }
} catch (error) {
  console.error(`[changed] ${error.message}`);
  process.exitCode = 1;
}
console.log(`[changed] Total: ${((Date.now() - started) / 1000).toFixed(1)} s`);
