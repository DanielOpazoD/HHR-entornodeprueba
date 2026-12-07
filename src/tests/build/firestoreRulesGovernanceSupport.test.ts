import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { collectRulesSourceGovernanceIssues } from '../../../scripts/check-firestore-rules-governance.mjs';
import { normalizeGeneratedRuleFragment } from '../../../scripts/rulesSourceSupport.mjs';

describe('firestoreRulesGovernanceSupport', () => {
  it('accepts generated rules and fragments within configured line limits', () => {
    const issues = collectRulesSourceGovernanceIssues('/repo', {
      firestoreSources: [
        'rules/firestore/00-auth-and-role-helpers.rules',
        'rules/firestore/40-hospitals.rules',
      ],
      maxGeneratedLines: 4,
      maxFirestoreFragmentLines: 3,
      countLines: (file: string) => (file === 'firestore.rules' ? 3 : 2),
      fileExists: () => true,
    });

    expect(issues).toEqual([]);
  });

  it('reports generated rules and fragment line limit violations', () => {
    const issues = collectRulesSourceGovernanceIssues('/repo', {
      firestoreSources: [
        'rules/firestore/00-auth-and-role-helpers.rules',
        'rules/firestore/40-hospitals.rules',
      ],
      maxGeneratedLines: 2,
      maxFirestoreFragmentLines: 2,
      countLines: (file: string) =>
        file === 'firestore.rules' ? 3 : file.endsWith('40-hospitals.rules') ? 4 : 2,
      fileExists: () => true,
    });

    expect(issues).toEqual([
      'firestore.rules has 3 lines; keep generated rules within the 2 line limit.',
      'rules/firestore/40-hospitals.rules has 4 lines; split or simplify before exceeding 2 lines.',
    ]);
  });

  it('allows conflict snapshot review to admin and Hospitalizados HHR without opening writes', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');

    expect(rules).toContain('function canManageClinicalConflictSnapshots()');
    expect(rules).toContain("return hasAnyEffectiveRole(['admin', 'nurse_hospital']);");
    expect(rules).toContain('match /conflictSnapshots/{snapshotId}');
    expect(rules).toContain('allow read: if canManageClinicalConflictSnapshots();');
    expect(rules).toContain('allow update, delete: if canAdminMaintainHospitalDocument();');
  });
});

describe('rulesSourceSupport', () => {
  it('strips generated-only blank lines and full-line comments without changing rule expressions', () => {
    expect(
      normalizeGeneratedRuleFragment(
        [
          "rules_version = '2';",
          '',
          '// review-only context',
          'service cloud.firestore {',
          '  allow read: if true; // inline comments remain attached to code',
          '}',
          '',
        ].join('\n'),
        { stripBlankLines: true, stripLineComments: true }
      )
    ).toBe(
      [
        "rules_version = '2';",
        'service cloud.firestore {',
        '  allow read: if true; // inline comments remain attached to code',
        '}',
        '',
      ].join('\n')
    );
  });

  it('collapses multiline string lists in generated rules while preserving other lists', () => {
    expect(
      normalizeGeneratedRuleFragment(
        [
          'return payload.keys().hasOnly([',
          "  'uid',",
          "  'email'",
          ']);',
          'return values.hasAny([',
          '  dynamicValue,',
          "  'fallback'",
          ']);',
        ].join('\n'),
        { collapseStringLists: true }
      )
    ).toBe(
      [
        "return payload.keys().hasOnly(['uid', 'email']);",
        'return values.hasAny([',
        '  dynamicValue,',
        "  'fallback'",
        ']);',
        '',
      ].join('\n')
    );
  });
});

describe('rules source governance', () => {
  const tempRoots: string[] = [];

  const writeText = (root: string, relativePath: string, value: string) => {
    const filePath = path.join(root, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, value, 'utf8');
  };

  const createRulesRoot = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-source-governance-'));
    tempRoots.push(root);

    writeText(root, 'firestore.rules', 'rules_version = "2";\n');
    writeText(
      root,
      'rules/firestore/00-auth-and-role-helpers.rules',
      ['line 1', 'line 2'].join('\n')
    );
    writeText(
      root,
      'rules/firestore/40-hospitals.rules',
      ['line 1', 'line 2', 'line 3'].join('\n')
    );

    return root;
  };

  afterEach(() => {
    for (const root of tempRoots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('accepts Firestore rule fragments under the configured size limit', () => {
    const root = createRulesRoot();

    expect(
      collectRulesSourceGovernanceIssues(root, {
        firestoreSources: [
          'rules/firestore/00-auth-and-role-helpers.rules',
          'rules/firestore/40-hospitals.rules',
        ],
        maxFirestoreFragmentLines: 3,
      })
    ).toEqual([]);
  });

  it('reports Firestore rule fragments that exceed the configured size limit', () => {
    const root = createRulesRoot();

    expect(
      collectRulesSourceGovernanceIssues(root, {
        firestoreSources: [
          'rules/firestore/00-auth-and-role-helpers.rules',
          'rules/firestore/40-hospitals.rules',
        ],
        maxFirestoreFragmentLines: 2,
      })
    ).toEqual([
      'rules/firestore/40-hospitals.rules has 3 lines; split or simplify before exceeding 2 lines.',
    ]);
  });

  it('runs from the security check so rules debt cannot grow outside release gates', () => {
    const packageJson = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf8')
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts['check:security']).toContain(
      'node scripts/check-firestore-rules-governance.mjs'
    );
  });
});
