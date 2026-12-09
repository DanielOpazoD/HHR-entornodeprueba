import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { collectRulesSourceGovernanceIssues } from '../check-firestore-rules-governance.mjs';
import { normalizeGeneratedRuleFragment } from '../rulesSourceSupport.mjs';

describe('firestoreRulesGovernanceSupport', () => {
  it('accepts generated rules and fragments within configured line limits', () => {
    const issues = collectRulesSourceGovernanceIssues('/repo', {
      firestoreSources: [
        'rules/firestore/00-auth-and-role-helpers.rules',
        'rules/firestore/40-hospitals.rules',
      ],
      maxGeneratedLines: 4,
      maxFirestoreFragmentLines: 3,
      countLines: file => (file === 'firestore.rules' ? 3 : 2),
      fileExists: () => true,
    });

    assert.deepEqual(issues, []);
  });

  it('reports generated rules and fragment line limit violations', () => {
    const issues = collectRulesSourceGovernanceIssues('/repo', {
      firestoreSources: [
        'rules/firestore/00-auth-and-role-helpers.rules',
        'rules/firestore/40-hospitals.rules',
      ],
      maxGeneratedLines: 2,
      maxFirestoreFragmentLines: 2,
      countLines: file =>
        file === 'firestore.rules' ? 3 : file.endsWith('40-hospitals.rules') ? 4 : 2,
      fileExists: () => true,
    });

    assert.deepEqual(issues, [
      'firestore.rules has 3 lines; keep generated rules within the 2 line limit.',
      'rules/firestore/40-hospitals.rules has 4 lines; split or simplify before exceeding 2 lines.',
    ]);
  });

  it('allows conflict snapshot review to admin and Hospitalizados HHR without opening writes', () => {
    const rules = fs.readFileSync(path.join(process.cwd(), 'firestore.rules'), 'utf8');

    assert.ok(rules.includes('function canManageClinicalConflictSnapshots()'));
    assert.ok(rules.includes("return hasAnyEffectiveRole(['admin', 'nurse_hospital']);"));
    assert.ok(rules.includes('match /conflictSnapshots/{snapshotId}'));
    assert.ok(rules.includes('allow read: if canManageClinicalConflictSnapshots();'));
    assert.ok(rules.includes('allow update, delete: if canAdminMaintainHospitalDocument();'));
  });
});

describe('rulesSourceSupport', () => {
  it('strips generated-only blank lines and full-line comments without changing rule expressions', () => {
    assert.equal(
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
      ),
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
    assert.equal(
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
      ),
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
  const tempRoots = [];

  const writeText = (root, relativePath, value) => {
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

    assert.deepEqual(
      collectRulesSourceGovernanceIssues(root, {
        firestoreSources: [
          'rules/firestore/00-auth-and-role-helpers.rules',
          'rules/firestore/40-hospitals.rules',
        ],
        maxFirestoreFragmentLines: 3,
      }),
      []
    );
  });

  it('reports Firestore rule fragments that exceed the configured size limit', () => {
    const root = createRulesRoot();

    assert.deepEqual(
      collectRulesSourceGovernanceIssues(root, {
        firestoreSources: [
          'rules/firestore/00-auth-and-role-helpers.rules',
          'rules/firestore/40-hospitals.rules',
        ],
        maxFirestoreFragmentLines: 2,
      }),
      [
        'rules/firestore/40-hospitals.rules has 3 lines; split or simplify before exceeding 2 lines.',
      ]
    );
  });

  it('runs from the security check so rules debt cannot grow outside release gates', () => {
    const packageJson = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8'));

    assert.ok(
      packageJson.scripts['check:security'].includes(
        'node scripts/check-firestore-rules-governance.mjs'
      )
    );
  });
});
