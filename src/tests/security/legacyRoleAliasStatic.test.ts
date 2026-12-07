import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../');
const NEEDLE = 'viewer_census';

const SEARCH_ROOTS = [
  'rules',
  'firestore.rules',
  'storage.rules',
  'functions',
  'netlify',
  'scripts',
  'src/services',
  'src/shared',
  'src/hooks',
  'src/features',
  'src/types',
];

const SKIP_DIRECTORIES = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'coverage']);

const SCANNABLE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.rules',
  '.md',
  '.yml',
  '.yaml',
  '.html',
]);

const ALLOWED_COMPATIBILITY_REFERENCES: string[] = [];

const toPosix = (value: string): string => value.split(path.sep).join('/');

const fileContentCache = new Map<string, string>();
const readCachedFile = (relativePath: string): string => {
  let content = fileContentCache.get(relativePath);
  if (content === undefined) {
    content = fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
    fileContentCache.set(relativePath, content);
  }
  return content;
};

const collectFiles = (relativeRoot: string, accumulator: string[]): void => {
  const absolute = path.join(ROOT, relativeRoot);
  if (!fs.existsSync(absolute)) return;
  const stat = fs.statSync(absolute);
  if (stat.isFile()) {
    accumulator.push(relativeRoot);
    return;
  }
  if (!stat.isDirectory()) return;

  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    if (SKIP_DIRECTORIES.has(entry.name)) continue;
    const childRelative = path.join(relativeRoot, entry.name);
    if (entry.isDirectory()) {
      collectFiles(childRelative, accumulator);
      continue;
    }
    if (entry.isFile()) {
      const extension = path.extname(entry.name);
      if (SCANNABLE_EXTENSIONS.has(extension)) {
        accumulator.push(childRelative);
      }
    }
  }
};

describe('retired legacy surfaces governance', () => {
  it('forbids viewer_census references across production, rules, and config surfaces', () => {
    const candidateFiles: string[] = [];
    for (const root of SEARCH_ROOTS) collectFiles(root, candidateFiles);

    const matches = candidateFiles
      .filter(relative => readCachedFile(relative).includes(NEEDLE))
      .map(toPosix)
      .sort();

    expect(matches).toEqual(ALLOWED_COMPATIBILITY_REFERENCES.slice().sort());
  });

  it('forbids retired legacy clinical-document hydration markers in production source', () => {
    const markers = ['normalizeLegacyAuditActors', 'LEGACY_AUDIT_ACTOR_DEFAULTS'];
    const candidateFiles: string[] = [];
    for (const root of ['src/application', 'src/domain', 'src/features', 'src/services']) {
      collectFiles(root, candidateFiles);
    }

    const matches = candidateFiles
      .map(toPosix)
      .filter(
        relative =>
          !/\.test\./.test(relative) && relative !== 'src/features/clinical-documents/public.ts'
      )
      .filter(relative => {
        const content = readCachedFile(relative);
        return markers.some(marker => content.includes(marker));
      })
      .sort();

    expect(matches).toEqual([]);
  });

  it('forbids retired multi-key legacy episode hydration markers in clinical surfaces', () => {
    const markers = [
      'buildClinicalDocumentEpisodeKeyCandidates',
      'buildClinicalEpisodeKeyCandidates',
      'resolveClinicalEpisodeIdentifier',
      'isLegacyEpisodeKey',
      'alternateEpisodeKeys',
    ];
    const candidateFiles: string[] = [];
    for (const root of [
      'src/domain/clinical-episode/clinicalEpisode.ts',
      'src/features/census/components/global-search',
      'src/features/census/controllers/clinicalDocumentPresenceController.ts',
      'src/features/clinical-documents',
    ]) {
      collectFiles(root, candidateFiles);
    }

    const matches = candidateFiles
      .map(toPosix)
      .filter(
        relative =>
          !/\.test\./.test(relative) &&
          relative !== 'src/features/clinical-documents/domain/clinicalDocumentEpisodeTypes.ts'
      )
      .filter(relative => {
        const content = readCachedFile(relative);
        return markers.some(marker => content.includes(marker));
      })
      .sort();

    expect(matches).toEqual([]);
  });
});
