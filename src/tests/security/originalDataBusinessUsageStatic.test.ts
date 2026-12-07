import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../../../');

const collectOriginalDataFiles = (relativeDir: string, acc: string[]): void => {
  for (const entry of fs.readdirSync(path.join(ROOT, relativeDir), { withFileTypes: true })) {
    const child = `${relativeDir}/${entry.name}`;
    if (entry.isDirectory()) {
      if (child !== 'src/tests') collectOriginalDataFiles(child, acc);
      continue;
    }
    if (!/\.(?:ts|tsx)$/.test(entry.name)) continue;
    if (fs.readFileSync(path.join(ROOT, child), 'utf8').includes('originalData')) {
      acc.push(child);
    }
  }
};

/**
 * `originalData` holds the pre-movement patient snapshot inside completed
 * discharges, transfers, and CMA records so movements can be undone, audited,
 * or matched historically. It must never leak into React UI rendering, shared
 * views/components/context, or live clinical state hooks outside the dedicated
 * movement-undo executor.
 */
const ALLOWED_ORIGINAL_DATA_LAYER_PATTERNS: readonly RegExp[] = [
  /^src\/(types|schemas)\/.+\.ts$/,
  /^src\/(domain|application)\/.+\.ts$/,
  /^src\/services\/.+\.ts$/,
  /^src\/features\/rayen-import\/domain\/.+\.ts$/,
  /^src\/features\/admin\/(services|admission-audit)\/.+\.ts$/,
  /^src\/features\/census\/(controllers|services|email\/controllers)\/.+\.ts$/,
];

const ALLOWED_SINGLE_FILE_EXCEPTIONS = new Set([
  // Integrity scoring checks preserved movement snapshots to avoid misclassifying valid discharges as erasures.
  'src/utils/integrityGuard.ts',
  // Movement undo hook reads the preserved snapshot solely to restore an undone discharge/transfer.
  'src/features/census/hooks/usePatientMovementExecutors.ts',
]);

const isAllowedOriginalDataPath = (relativePath: string): boolean =>
  ALLOWED_SINGLE_FILE_EXCEPTIONS.has(relativePath) ||
  ALLOWED_ORIGINAL_DATA_LAYER_PATTERNS.some(pattern => pattern.test(relativePath));

describe('originalData business governance', () => {
  it('confines originalData references to non-UI domain, application, service, audit and undo layers', () => {
    const referencedFiles: string[] = [];
    collectOriginalDataFiles('src', referencedFiles);
    referencedFiles.sort();

    const uiTsxReferences = referencedFiles.filter(file => file.endsWith('.tsx'));
    expect(uiTsxReferences, 'React (.tsx) UI components must never read originalData').toEqual([]);

    const disallowedReferences = referencedFiles.filter(file => !isAllowedOriginalDataPath(file));
    expect(
      disallowedReferences,
      'originalData may only be referenced in approved domain/application/service/audit/undo layers'
    ).toEqual([]);

    // Sanity check that the guard is scanning live files rather than matching nothing.
    expect(referencedFiles.length).toBeGreaterThan(0);
  });
});
