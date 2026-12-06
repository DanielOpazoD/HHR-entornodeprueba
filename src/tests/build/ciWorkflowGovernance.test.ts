import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument, stringify, type YAMLMap, type YAMLSeq } from 'yaml';

import {
  collectArtifactUploads,
  collectCiArtifactContractIssues,
  parseWorkflowJobs,
} from '../../../scripts/ciArtifactContractSupport.mjs';
import { selectQualitySteps } from '../../../scripts/qualityAggregateSupport.mjs';
import { jobNeeds, parseWorkflow } from './workflowYamlTestSupport';

const readText = (relativePath: string) =>
  fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8');

/** The real workflow with its postmerge-evidence steps edited through the YAML document. */
const mutatePostmergeSteps = (mutate: (steps: YAMLSeq<YAMLMap>) => void) => {
  const document = parseDocument(readText('.github/workflows/ci-cd.yml'));
  mutate(document.getIn(['jobs', 'postmerge-evidence', 'steps']) as YAMLSeq<YAMLMap>);
  return String(document);
};

const findStep = (steps: YAMLSeq<YAMLMap>, predicate: (step: YAMLMap) => boolean) => {
  const index = steps.items.findIndex(predicate);
  expect(index).toBeGreaterThan(-1);
  return { index, step: steps.items[index] };
};

const isPreviewDownload = (step: YAMLMap) =>
  String(step.get('uses')).startsWith('actions/download-artifact@') &&
  step.getIn(['with', 'name']) === 'preview-bootstrap-artifacts';

describe('CI workflow governance', () => {
  it('rejects a missing preview bootstrap download or incorrect producer contract', () => {
    const withoutDownload = mutatePostmergeSteps(steps => {
      steps.items.splice(findStep(steps, isPreviewDownload).index, 1);
    });
    const wrongProducer = mutatePostmergeSteps(steps => {
      const verify =
        '--artifact preview-bootstrap-artifacts --producer final-confidence-and-readiness';
      const { step } = findStep(steps, candidate => String(candidate.get('run')).includes(verify));
      step.set(
        'run',
        String(step.get('run')).replace(
          verify,
          '--artifact preview-bootstrap-artifacts --producer other-job'
        )
      );
    });
    const wrongDownloadPath = mutatePostmergeSteps(steps => {
      findStep(steps, isPreviewDownload).step.setIn(['with', 'path'], '.');
    });

    expect(collectCiArtifactContractIssues(withoutDownload)).toContain(
      'postmerge-evidence: must download artifact "preview-bootstrap-artifacts".'
    );
    expect(collectCiArtifactContractIssues(wrongProducer)).toContain(
      'postmerge-evidence: must verify "preview-bootstrap-artifacts" from producer "final-confidence-and-readiness".'
    );
    expect(collectCiArtifactContractIssues(wrongDownloadPath)).toContain(
      'postmerge-evidence: preview bootstrap must download to "reports/e2e/preview-bootstrap".'
    );
  });

  it('rejects dist artifacts uploaded by jobs that did not build production assets', () => {
    const brokenWorkflow = `
jobs:
  build:
    steps:
      - name: Build production bundle
        run: npm run build
  ci-strict-summary:
    needs: [build]
    steps:
      - name: Upload build artifacts
        uses: actions/upload-artifact@v7
        with:
          name: dist
          path: dist/
  postmerge-evidence:
    needs: [ci-strict-summary]
    steps:
      - name: Download build artifacts
        uses: actions/download-artifact@v7
        with:
          name: dist
          path: dist
`;

    expect(collectCiArtifactContractIssues(brokenWorkflow)).toContain(
      'ci-strict-summary: uploads artifact "dist" without running npm run build earlier in the same job.'
    );
  });

  it('does not read artifact fields across unnamed step boundaries', () => {
    const brokenWorkflow = `
jobs:
  build:
    steps:
      - name: Build production bundle
        run: npm run build
      - uses: actions/upload-artifact@v7
        with:
          name: dist
          path: dist/
          if-no-files-found: error
          overwrite: true
      - run: echo "unnamed follow-up step"
        with:
          name: wrong-artifact-name
          path: distribution/
  final-confidence-and-readiness:
    steps:
      - name: Record preview bootstrap artifact provenance
        run: npm run write:preview-bootstrap-provenance
      - name: Validate preview bootstrap artifact evidence
        run: npm run check:preview-bootstrap-evidence
      - uses: actions/upload-artifact@v7
        with:
          name: preview-bootstrap-artifacts
          path: reports/e2e/preview-bootstrap/
          if-no-files-found: error
          overwrite: true
  postmerge-evidence:
    needs: [build, final-confidence-and-readiness]
    steps:
      - name: Validate CI artifact contract
        run: npm run check:guardrail-governance
      - name: Verify build artifact availability
        run: node scripts/verify-github-run-artifact.mjs --artifact dist --producer build-budget
      - name: Verify preview bootstrap artifact availability
        run: node scripts/verify-github-run-artifact.mjs --artifact preview-bootstrap-artifacts --producer final-confidence-and-readiness
      - uses: actions/download-artifact@v7
        with:
          name: dist
          path: dist
      - name: Download preview bootstrap artifacts
        uses: actions/download-artifact@v7
        with:
          name: preview-bootstrap-artifacts
          path: reports/e2e/preview-bootstrap
      - name: Validate downloaded preview bootstrap evidence
        run: npm run check:preview-bootstrap-evidence
`;

    expect(collectCiArtifactContractIssues(brokenWorkflow)).toEqual([]);
  });

  it('requires dist artifacts to use an exact dist path boundary', () => {
    const brokenWorkflow = `
jobs:
  build:
    steps:
      - name: Build production bundle
        run: npm run build
      - name: Upload production build artifact
        uses: actions/upload-artifact@v7
        with:
          name: dist
          path: distribution/
  postmerge-evidence:
    needs: [build]
    steps:
      - name: Validate CI artifact contract
        run: npm run check:guardrail-governance
      - name: Verify build artifact availability
        run: node scripts/verify-github-run-artifact.mjs --artifact dist --producer build-budget
      - name: Download build artifacts
        uses: actions/download-artifact@v7
        with:
          name: dist
          path: dist
`;

    expect(collectCiArtifactContractIssues(brokenWorkflow)).toContain(
      'build: uploads artifact "dist" from "distribution/"; expected dist/.'
    );
  });

  it('deploys explicit Firebase function targets without a sweeping delete pass', () => {
    const workflow = readText('.github/workflows/deploy-functions.yml');
    const targetScript = readText('scripts/list-firebase-function-targets.mjs');

    expect(workflow).toContain('node scripts/list-firebase-function-targets.mjs');
    expect(workflow).toContain('--only "${FUNCTION_TARGETS}"');
    expect(workflow).not.toContain('--only functions \\');
    expect(workflow).toContain('--force');
    expect(targetScript).toContain('functions:');
    expect(targetScript).not.toContain('cleanExpiredPrescriptions');
  });

  it('uses the supported setup-java major in every Java workflow', () => {
    const setupJavaUses = [
      '.github/workflows/ci-cd.yml',
      '.github/workflows/nightly-test-runtime.yml',
    ].flatMap(workflowPath => readText(workflowPath).match(/actions\/setup-java@[^\s]+/g) ?? []);

    expect(setupJavaUses.length).toBeGreaterThan(0);
    expect(new Set(setupJavaUses)).toEqual(new Set(['actions/setup-java@v6']));
  });
});

describe('CI artifact contracts', () => {
  const ciWorkflow = readText('.github/workflows/ci-cd.yml');

  /** The same workflow GitHub would run, written differently: 4-space indent, quoted scalars. */
  const reformat = (text: string) =>
    parseDocument(text).toString({ indent: 4, defaultStringType: 'QUOTE_DOUBLE' });

  /** Block `needs:` lists rewritten as flow lists, `needs: [a, b]`. */
  const withFlowNeeds = (text: string) =>
    text.replace(
      /^( +)needs:\n((?:\1 +- .+\n)+)/gm,
      (_match, indent: string, items: string) =>
        `${indent}needs: [${items
          .trim()
          .split('\n')
          .map(item => item.replace(/^\s*-\s*/, ''))
          .join(', ')}]\n`
    );

  const mutateArtifact = (name: string, before: string, after: string) => {
    const artifact = collectArtifactUploads(parseWorkflowJobs(ciWorkflow)).find(
      upload => upload.name === name
    );
    if (!artifact) throw new Error(`Missing artifact: ${name}`);
    expect(artifact.block).toContain(before);
    return ciWorkflow.replace(artifact.block, artifact.block.replace(before, after));
  };

  it('replaces stale build artifacts and fails when the new output is missing', () => {
    const stalePreview = mutateArtifact(
      'preview-bootstrap-artifacts',
      'overwrite: true',
      'overwrite: false'
    );
    const staleDist = mutateArtifact('dist', 'overwrite: true', 'overwrite: false');
    const missingPreview = mutateArtifact(
      'preview-bootstrap-artifacts',
      'if-no-files-found: error',
      'if-no-files-found: warn'
    );
    const missingDist = mutateArtifact(
      'dist',
      'if-no-files-found: error',
      'if-no-files-found: warn'
    );

    expect(collectCiArtifactContractIssues(ciWorkflow)).toEqual([]);
    expect(collectCiArtifactContractIssues(stalePreview)).toContain(
      'final-confidence-and-readiness: preview bootstrap upload must replace an artifact from an earlier run attempt.'
    );
    expect(collectCiArtifactContractIssues(staleDist)).toContain(
      'build: dist upload must replace an artifact from an earlier run attempt.'
    );
    expect(collectCiArtifactContractIssues(missingPreview)).toContain(
      'final-confidence-and-readiness: preview bootstrap upload must fail when new evidence is missing.'
    );
    expect(collectCiArtifactContractIssues(missingDist)).toContain(
      'build: dist upload must fail when the new build is missing.'
    );
  });

  it('judges the workflow GitHub runs, not how its YAML is formatted', () => {
    expect(collectCiArtifactContractIssues(ciWorkflow)).toEqual([]);
    expect(collectCiArtifactContractIssues(reformat(ciWorkflow))).toEqual([]);
    expect(collectCiArtifactContractIssues(withFlowNeeds(reformat(ciWorkflow)))).toEqual([]);
  });

  it('holds a pattern download to the same producer and ordering contract as a named one', () => {
    const laneDownload = 'pattern: e2e-critical-lane-*';
    expect(ciWorkflow).toContain(laneDownload);
    expect(
      collectCiArtifactContractIssues(
        ciWorkflow.replace(laneDownload, 'pattern: e2e-critical-lanes-*')
      )
    ).toContain(
      'final-confidence-and-readiness: downloads artifact "e2e-critical-lanes-*" but no job uploads that artifact.'
    );
    const unordered = parseDocument(ciWorkflow);
    unordered.setIn(['jobs', 'final-confidence-and-readiness', 'needs'], ['ci-scope']);
    expect(collectCiArtifactContractIssues(String(unordered))).toContainEqual(
      expect.stringMatching(
        /^final-confidence-and-readiness: downloads artifact "e2e-critical-lane-\*" before declaring a needs chain/
      )
    );
    expect(
      collectCiArtifactContractIssues(ciWorkflow.replace(laneDownload, 'merge-multiple: false'))
    ).toContainEqual(
      expect.stringMatching(/download-artifact at line \d+ is missing name or pattern\.$/)
    );
  });

  it('still finds a real break after reformatting', () => {
    const document = parseDocument(ciWorkflow);
    const steps = document.getIn(['jobs', 'postmerge-evidence', 'steps']) as {
      items: { get: (key: string) => unknown }[];
    };
    const verifyIndex = steps.items.findIndex(step =>
      String(step.get('run') ?? '').includes('--artifact preview-bootstrap-artifacts')
    );
    expect(verifyIndex).toBeGreaterThan(-1);
    document.deleteIn(['jobs', 'postmerge-evidence', 'steps', verifyIndex]);

    expect(collectCiArtifactContractIssues(reformat(String(document)))).toContain(
      'postmerge-evidence: must verify "preview-bootstrap-artifacts" from producer "final-confidence-and-readiness".'
    );
  });
});

describe('CI zero-install jobs', () => {
  const { jobs } = parseWorkflow(readText('.github/workflows/ci-cd.yml'));
  const scripts = JSON.parse(readText('package.json')).scripts as Record<string, string>;

  const installsDependencies = (job: (typeof jobs)[string]) =>
    job.steps.some(
      step =>
        step.uses === './.github/actions/setup-ci-dependencies' ||
        /\bnpm (?:ci|install)\b/.test(step.run ?? '')
    );

  const entryFiles = (script: string, seen = new Set<string>()): string[] => {
    if (seen.has(script)) return [];
    seen.add(script);
    const command = scripts[script] ?? '';
    return [
      ...[...command.matchAll(/\bnode\s+(scripts\/[\w./-]+\.mjs)/g)].map(match => match[1]),
      ...[...command.matchAll(/\bnpm run ([\w:.-]+)/g)].flatMap(match =>
        entryFiles(match[1], seen)
      ),
    ];
  };

  const packageImports = (file: string, seen = new Set<string>()): string[] => {
    if (seen.has(file)) return [];
    seen.add(file);
    const source = fs.readFileSync(file, 'utf8');
    return [
      ...source.matchAll(/^\s*(?:import|export)\s[^'"]*?\bfrom\s*['"]([^'"]+)['"]/gm),
      ...source.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm),
      ...source.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].flatMap(([, specifier]) => {
      if (specifier.startsWith('.'))
        return packageImports(path.normalize(path.join(path.dirname(file), specifier)), seen);
      return specifier.startsWith('node:') ? [] : [`${file} -> ${specifier}`];
    });
  };

  it('keeps jobs that skip dependency installation on Node built-ins only', () => {
    const zeroInstallJobs = Object.entries(jobs).filter(
      ([, job]) =>
        job.steps.some(step => /\bnpm run\b/.test(step.run ?? '')) && !installsDependencies(job)
    );
    expect(zeroInstallJobs.map(([name]) => name)).toEqual(expect.arrayContaining(['unit-risk']));

    for (const [name, job] of zeroInstallJobs) {
      const files = job.steps.flatMap(step =>
        [...(step.run ?? '').matchAll(/\bnpm run ([\w:.-]+)/g)].flatMap(match =>
          entryFiles(match[1])
        )
      );
      expect(files.length, `${name} runs npm scripts backed by Node files`).toBeGreaterThan(0);
      expect(
        files.flatMap(file => packageImports(file)),
        name
      ).toEqual([]);
    }
  });
});

describe('CI static group scheduling', () => {
  const source = readText('.github/workflows/ci-cd.yml');
  const assertScheduling = (workflow: string) => {
    const { jobs } = parseWorkflow(workflow);
    const groups = jobs['quality-static-groups'];
    expect(jobs['quality-static']).toBeUndefined();
    expect(jobs['quality-static-governance-snapshots']).toBeUndefined();
    expect(jobs['quality-static-dependent-groups']).toBeUndefined();
    expect(jobNeeds(groups)).toEqual(['ci-scope']);
    expect(groups.if).toBe("needs.ci-scope.outputs.scope == 'full'");
    expect(groups.strategy).toBeUndefined();
    const summaryNeeds = jobNeeds(jobs['ci-strict-summary']);
    expect(summaryNeeds).toEqual(
      expect.arrayContaining([
        'critical-coverage-report',
        'quality-static-base',
        'quality-static-groups',
      ])
    );
    expect(groups.name).toBe('quality-static-groups');
    expect(groups.steps.some(step => step.run === 'npm run check:quality')).toBe(true);
  };

  it('runs lint, typecheck and build independently while keeping them blocking ci-summary directly', () => {
    const { jobs } = parseWorkflow(source);
    const base = jobs['quality-static-base'];
    expect(base.strategy?.matrix.check).toEqual(['lint', 'typecheck']);
    expect(base.strategy?.['fail-fast']).toBe(false);
    expect(
      base.steps.some(
        step =>
          typeof step.run === 'string' &&
          step.run.includes('npm run ${{ matrix.check }}') &&
          step.run.includes('--max-warnings 0')
      )
    ).toBe(true);
    expect(jobNeeds(jobs['ci-strict-summary'])).toContain('quality-static-base');
    expect(jobNeeds(jobs['ci-strict-summary'])).toContain('critical-coverage-report');
    expect(jobNeeds(jobs.build)).toEqual(['ci-scope']);
  });

  it('enforces noUncheckedIndexedAccess natively on production src, Netlify functions, and Cloud Functions in typecheck', () => {
    const readJson = (file: string) => JSON.parse(readText(file));
    expect(readJson('tsconfig.prod.json').compilerOptions?.noUncheckedIndexedAccess).toBe(true);
    expect(readJson('tsconfig.netlify.json').compilerOptions?.noUncheckedIndexedAccess).toBe(true);
    expect(readJson('functions/tsconfig.json').compilerOptions?.noUncheckedIndexedAccess).toBe(
      true
    );
    expect(readJson('functions/tsconfig.json').compilerOptions?.useUnknownInCatchVariables).toBe(
      true
    );
    const scripts = readJson('package.json').scripts as Record<string, string>;
    for (const key of ['typecheck', 'typecheck:local']) {
      expect(scripts[key]).toContain('-p tsconfig.prod.json');
      expect(scripts[key]).toContain('-p tsconfig.netlify.json');
      expect(scripts[key]).toContain('-p functions/tsconfig.json');
    }
  });

  it('checks the installed extension source as a blocking step after dependency setup', () => {
    const readJson = (file: string) => JSON.parse(readText(file));
    const checks = readJson('scripts/config/guardrail-governance.json').qualityAggregate.checks;
    const selected = selectQualitySteps(checks);
    expect(selected.filter(step => step.id === 'check:extension-source')).toEqual([
      { id: 'check:extension-source', group: 'hygiene' },
    ]);
    expect(readJson('package.json').scripts['check:extension-source']).toBe(
      'node scripts/check-extension-source.mjs'
    );
    const job = parseWorkflow(source).jobs['quality-static-groups'];
    const setup = job.steps.findIndex(
      step => step.uses === './.github/actions/setup-ci-dependencies'
    );
    const run = job.steps.findIndex(step => step.run === 'npm run check:quality');
    expect(setup).toBeGreaterThanOrEqual(0);
    expect(run).toBeGreaterThan(setup);
  });

  it('preserves governed groups and their aggregate check', () => {
    assertScheduling(source);
  });

  it('accepts equivalent YAML block sequences and quoting', () => {
    assertScheduling(
      stringify(parseWorkflow(source), {
        collectionStyle: 'block',
        defaultStringType: 'QUOTE_DOUBLE',
      })
    );
  });

  it('rejects a removed scheduling dependency', () => {
    const workflow = parseWorkflow(source);
    workflow.jobs['ci-strict-summary'].needs = ['quality-static-groups'];
    expect(() => assertScheduling(stringify(workflow))).toThrow();
  });
});
