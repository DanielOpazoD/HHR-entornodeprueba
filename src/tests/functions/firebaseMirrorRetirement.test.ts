// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const readProjectFile = (relativePath: string): string =>
  readFileSync(path.join(process.cwd(), relativePath), 'utf8');

const projectPathExists = (relativePath: string): boolean =>
  existsSync(path.join(process.cwd(), relativePath));

const functionSources = (): string[] => [
  readProjectFile('functions/index.js'),
  ...readdirSync(path.join(process.cwd(), 'functions/lib'), { recursive: true, encoding: 'utf8' })
    .filter(file => /\.c?js$/.test(file))
    .map(file => readProjectFile(path.join('functions/lib', file))),
];

const retiredFunctionNames = (): string[] => {
  const workflow = readProjectFile('.github/workflows/deploy-functions.yml');
  const list = workflow.match(/RETIRED_FUNCTIONS=\(([^)]*)\)/)?.[1] ?? '';
  return list.split(/\s+/).filter(Boolean);
};

const exportedFunctionTargets = (): Set<string> => {
  const output = execFileSync(process.execPath, ['scripts/list-firebase-function-targets.mjs'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  }).trim();
  return new Set(
    output
      .split(',')
      .filter(Boolean)
      .map(target => target.replace(/^functions:/, ''))
  );
};

describe('firebase mirror retirement', () => {
  it('does not deploy official-to-testing Firestore mirror functions', () => {
    const functionsIndex = readProjectFile('functions/index.js');
    const appContext = readProjectFile('functions/lib/appContext.js');

    expect(functionsIndex).not.toContain('createMirrorFunctions');
    expect(functionsIndex).not.toMatch(
      /mirror(?:DailyRecords|AuditLogs|Settings|TransferRequests|ClinicalDocuments)/
    );
    expect(appContext).not.toContain('createMirrorSecondaryFirestore');
    expect(appContext).not.toContain('dbBeta');
    expect(projectPathExists('functions/lib/mirror')).toBe(false);
    expect(projectPathExists('functions/lib/mirrorFunctions.js')).toBe(false);
  });

  it('deletes retired callables on deploy and no longer exports any of them', () => {
    const retired = retiredFunctionNames();
    const removedLegacyNames = [
      'mirrorDailyRecords',
      'mirrorAuditLogs',
      'mirrorSettings',
      'mirrorTransferRequests',
      'mirrorClinicalDocuments',
      'updateSpecialistMedicalHandoff',
      'getMedicalHandoffSignaturePayload',
      'submitMedicalHandoffSignature',
    ];
    expect(retired).toEqual(expect.arrayContaining(removedLegacyNames));

    // A retired name that is still exported would be deleted and then deployed again.
    const exported = exportedFunctionTargets();
    for (const name of retired) {
      expect(exported.has(name), name).toBe(false);
    }

    // Truly obsolete mirror/handoff features stay absent from all backend sources.
    const sources = functionSources();
    for (const name of removedLegacyNames) {
      expect(
        sources.some(source => new RegExp(`\\b${name}\\b`).test(source)),
        name
      ).toBe(false);
    }
  });
});
