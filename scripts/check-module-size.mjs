#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const GLOBAL_MAX_LINES = 600;
// The app (`src/`), the Cloud Functions (`functions/lib/`) and the Netlify Functions
// (`netlify/functions/`), both deployed with real patient data, share one cap. A missing root is
// an error: an unscanned tree is unmeasured, not compliant.
const SOURCE_ROOTS = [
  { dir: 'src', extensions: new Set(['.ts', '.tsx']) },
  { dir: 'functions/lib', extensions: new Set(['.js']) },
  { dir: 'netlify/functions', extensions: new Set(['.ts', '.js']) },
];
const SPLIT_HINT =
  'split it by responsibility (pure logic in domain/controllers, I/O in services, UI in components)';

const toPosix = value => value.split(path.sep).join('/');

const isSourceFile = (filePath, extensions) => {
  if (!extensions.has(path.extname(filePath)) || filePath.endsWith('.d.ts')) {
    return false;
  }

  const normalized = toPosix(filePath);
  return !normalized.includes('/tests/') && !normalized.includes('.test.');
};

const walkFiles = (dirPath, extensions) => {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  const result = [];

  for (const entry of entries) {
    const absolutePath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      result.push(...walkFiles(absolutePath, extensions));
      continue;
    }
    if (entry.isFile() && isSourceFile(absolutePath, extensions)) {
      result.push(absolutePath);
    }
  }

  return result;
};

const countLines = filePath => {
  const content = fs.readFileSync(filePath, 'utf8');
  return content.length === 0 ? 0 : content.split('\n').length;
};

const missingRoots = SOURCE_ROOTS.filter(({ dir }) => !fs.existsSync(path.join(ROOT, dir)));
if (missingRoots.length > 0) {
  console.error(
    `Module size check cannot measure missing source roots: ${missingRoots
      .map(({ dir }) => dir)
      .join(', ')}. Run it from the repository root.`
  );
  process.exit(1);
}

const files = SOURCE_ROOTS.flatMap(({ dir, extensions }) =>
  walkFiles(path.join(ROOT, dir), extensions)
);
const violations = [];

for (const absolutePath of files) {
  const lineCount = countLines(absolutePath);
  if (lineCount > GLOBAL_MAX_LINES) {
    violations.push({
      file: toPosix(path.relative(ROOT, absolutePath)),
      lines: lineCount,
    });
  }
}

if (violations.length === 0) {
  console.log(`Module size checks passed (global max: ${GLOBAL_MAX_LINES} lines).`);
  process.exit(0);
}

console.error('\nModule size violations:');
for (const violation of violations.sort((a, b) => b.lines - a.lines)) {
  console.error(
    `- ${violation.file}: ${violation.lines} lines (limit ${GLOBAL_MAX_LINES}); ${SPLIT_HINT}`
  );
}
process.exit(1);
