import fs from 'node:fs';
import { builtinModules } from 'node:module';
import path from 'node:path';
import { isDirectCliEntry } from './cliEntry.mjs';

const AREAS = ['src', 'netlify', 'e2e', 'scripts'];
const EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const SPECIFIER =
  /(?:^|[\s;])(?:import|export)\s+(?:[^'"]*?\sfrom\s+)?['"]([^'"]+)['"]|(?:^|[^'"`\w.])import\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[^'"`\w.])require\s*\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[^'"`\w.])vi\.mock\s*\(\s*['"]([^'"]+)['"]/g;

const toPosix = value => value.split(path.sep).join('/');

const walk = (root, relativeDir) => {
  const absoluteDir = path.join(root, relativeDir);
  if (!fs.existsSync(absoluteDir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(absoluteDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const relativePath = toPosix(path.join(relativeDir, entry.name));
    if (entry.isDirectory()) files.push(...walk(root, relativePath));
    else if (EXTENSIONS.has(path.extname(entry.name))) files.push(relativePath);
  }
  return files;
};

const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));

const packageNameOf = specifier => {
  if (
    /^(?:\.|\/|@\/|~\/|node:|virtual:|data:|https?:)/.test(specifier) ||
    specifier.startsWith('\0')
  )
    return null;
  const [first, second] = specifier.split('/');
  const name = first.startsWith('@') ? `${first}/${second}` : first;
  return builtins.has(name) || builtins.has(specifier) ? null : name;
};

const lineOf = (source, index) => source.slice(0, index).split('\n').length;

export const checkDeclaredDependencies = (root = process.cwd()) => {
  const rootConfigs = fs
    .readdirSync(root)
    .filter(name => /\.config\.(?:ts|js|mjs|cjs)$/.test(name) || name === 'eslint.config.js');

  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const declared = new Set([
    manifest.name,
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);

  const violations = [];
  for (const file of [...AREAS.flatMap(area => walk(root, area)), ...rootConfigs]) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const match of source.matchAll(SPECIFIER)) {
      const specifier = match[1] ?? match[2] ?? match[3] ?? match[4];
      const name = packageNameOf(specifier);
      if (name && !declared.has(name)) {
        const keywordIndex = match.index + match[0].search(/import|export|require|vi\.mock/);
        violations.push(`${file}:${lineOf(source, keywordIndex)} imports undeclared "${name}"`);
      }
    }
  }

  if (violations.length === 0) {
    return {
      status: 0,
      stdout: 'Declared dependency check passed (every imported package is in package.json).\n',
      stderr: '',
    };
  }

  return {
    status: 1,
    stdout: '',
    stderr:
      '\nUndeclared dependencies (declare them in package.json at the installed version):\n' +
      violations.map(violation => `- ${violation}`).join('\n') +
      '\n',
  };
};

if (isDirectCliEntry(import.meta.url)) {
  const { status, stdout, stderr } = checkDeclaredDependencies(process.cwd());
  if (stdout) process.stdout.write(stdout);
  if (stderr) process.stderr.write(stderr);
  process.exit(status);
}
