import fs from 'node:fs';
import { expect, it } from 'vitest';
import {
  buildPreviewSmokeLanes,
  collectPreviewSmokeCompletenessIssues,
  DICOM_BALANCED_LANE_TITLES,
  DICOM_PREVIEW_SPEC,
  GRAPHICS_STRESS_TAG,
  PREVIEW_SMOKE_LANE_NAMES,
  readPreviewSmokeSpecs,
} from '../../../scripts/previewSmokeLaneSupport.mjs';
import { parseWorkflow } from './workflowYamlTestSupport';

it('runs census, library, pharmacy, clinical-panel, sync-navigation and DICOM/carryover/laboratory preview smoke against the built dist artifact', () => {
  const scripts = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts;

  expect(scripts['ci:preview-smoke:built']).toContain('PLAYWRIGHT_SKIP_PREVIEW_BUILD=1');
  expect(scripts['ci:preview-smoke:built']).toContain('-c playwright.preview.config.ts');
  expect(readPreviewSmokeSpecs().length).toBeGreaterThanOrEqual(9);
  expect(fs.existsSync('.github/workflows/preview.yml')).toBe(false);

  const { jobs } = parseWorkflow(fs.readFileSync('.github/workflows/ci-cd.yml', 'utf8'));
  const buildJob = jobs.build;
  const buildRuns = buildJob.steps.map(step => step.run ?? '');
  const bundleUpload = buildJob.steps.findIndex(step => step.with?.name === 'dist');
  expect(buildRuns.indexOf('npm run build')).toBeGreaterThanOrEqual(0);
  expect(buildRuns.indexOf('npm run build')).toBeLessThan(bundleUpload);
  expect(buildJob.steps[bundleUpload]).toMatchObject({
    uses: 'actions/upload-artifact@v7',
    with: { path: 'dist/', 'if-no-files-found': 'error' },
  });

  const previewJob = jobs['preview-smoke'];
  expect(previewJob.needs).toEqual(['build']);
  expect(previewJob.strategy?.['fail-fast']).toBe(false);
  expect(previewJob.strategy?.matrix.lane).toEqual(PREVIEW_SMOKE_LANE_NAMES);

  const laneRuns = previewJob.steps.map(step => step.run ?? '');
  expect(laneRuns).not.toContain('npm run build');
  const bundleDownload = previewJob.steps.findIndex(step => step.with?.name === 'dist');
  expect(previewJob.steps[bundleDownload]).toMatchObject({
    uses: 'actions/download-artifact@v7',
    with: { path: 'dist' },
  });
  expect(bundleDownload).toBeLessThan(
    laneRuns.indexOf('node scripts/run-preview-smoke-lane.mjs --lane=${{ matrix.lane }}')
  );
});

it('splits the canonical preview pack into lanes that cover every spec', () => {
  const specs = readPreviewSmokeSpecs();
  const lanes = buildPreviewSmokeLanes(specs);
  const laneSpecs = Object.values(lanes).flatMap(args =>
    args.filter(arg => arg.endsWith('.spec.ts'))
  );

  expect(new Set(laneSpecs)).toEqual(new Set(specs));
  expect(lanes.app).toContain('e2e/clinical-library-pharmacy.spec.ts');
  expect(lanes.app).toContain('e2e/census-laboratory-inbox.spec.ts');
  expect(lanes.app).toContain('e2e/mmrad-history-recovery.spec.ts');
  expect(lanes.app).not.toContain(DICOM_PREVIEW_SPEC);
  expect(lanes['dicom-graphics-stress']).toEqual([
    DICOM_PREVIEW_SPEC,
    '--grep',
    GRAPHICS_STRESS_TAG,
  ]);
  const explicitDicomLanes = ['dicom-1', 'dicom-2'] as const;
  const allExplicitTitles = explicitDicomLanes.flatMap(lane => DICOM_BALANCED_LANE_TITLES[lane]);
  expect(new Set(allExplicitTitles).size).toBe(allExplicitTitles.length);

  for (const lane of explicitDicomLanes) {
    const args = lanes[lane];
    expect(args.slice(0, 5)).toEqual([
      DICOM_PREVIEW_SPEC,
      '--fully-parallel',
      '--grep-invert',
      GRAPHICS_STRESS_TAG,
      '--grep',
    ]);
    expect(args).toHaveLength(6);
    expect(() => new RegExp(args[5])).not.toThrow();
  }

  expect(lanes['dicom-3'].slice(0, 3)).toEqual([
    DICOM_PREVIEW_SPEC,
    '--fully-parallel',
    '--grep-invert',
  ]);
  expect(lanes['dicom-3']).toHaveLength(4);
  expect(() => new RegExp(lanes['dicom-3'][3])).not.toThrow();

  const dicomLaneNames = ['dicom-graphics-stress', 'dicom-1', 'dicom-2', 'dicom-3'] as const;
  const matchesLane = (laneName: (typeof dicomLaneNames)[number], fullTitle: string) => {
    const args = lanes[laneName];
    const grepIdx = args.indexOf('--grep');
    const invertIdx = args.indexOf('--grep-invert');
    if (grepIdx !== -1 && !new RegExp(args[grepIdx + 1]).test(fullTitle)) return false;
    if (invertIdx !== -1 && new RegExp(args[invertIdx + 1]).test(fullTitle)) return false;
    return true;
  };

  for (const lane of explicitDicomLanes) {
    for (const title of DICOM_BALANCED_LANE_TITLES[lane]) {
      const fullTitle = `dicom-viewer.spec.ts DICOM viewer and Salvador annexes ${title}`;
      const matched = dicomLaneNames.filter(name => matchesLane(name, fullTitle));
      expect(matched, title).toEqual([lane]);
    }
  }

  expect(
    dicomLaneNames.filter(name =>
      matchesLane(
        name,
        `dicom-viewer.spec.ts DICOM viewer and Salvador annexes stress case ${GRAPHICS_STRESS_TAG}`
      )
    )
  ).toEqual(['dicom-graphics-stress']);

  expect(
    dicomLaneNames.filter(name =>
      matchesLane(
        name,
        'dicom-viewer.spec.ts DICOM viewer and Salvador annexes newly added future dicom test'
      )
    )
  ).toEqual(['dicom-3']);

  expect(fs.readFileSync(DICOM_PREVIEW_SPEC, 'utf8')).toContain(
    `{ tag: '${GRAPHICS_STRESS_TAG}' }`
  );
});

it('requires every listed preview test to run exactly once across lanes', () => {
  const report = (...ids: string[]) => ({
    suites: [
      {
        specs: ids.map(id => ({
          id,
          file: 'dicom-viewer.spec.ts',
          line: 1,
          title: id,
          tests: [{ projectName: 'chromium', results: [{ status: 'passed' }] }],
        })),
      },
    ],
  });
  const listed = {
    suites: [
      {
        specs: ['a', 'b'].map(id => ({
          id,
          file: 'dicom-viewer.spec.ts',
          line: 1,
          title: id,
          tests: [{ projectName: 'chromium', results: [] }],
        })),
      },
    ],
  };

  expect(collectPreviewSmokeCompletenessIssues({ listed, merged: report('a', 'b') })).toEqual([]);
  expect(collectPreviewSmokeCompletenessIssues({ listed, merged: report('a') })).toEqual([
    'Preview test did not run in any lane: dicom-viewer.spec.ts:1 b',
  ]);
  expect(
    collectPreviewSmokeCompletenessIssues({ listed, merged: report('a', 'b', 'b') })
  ).toContain('Preview test appears more than once in the merged report: dicom-viewer.spec.ts:1 b');
  expect(collectPreviewSmokeCompletenessIssues({ listed, merged: report('a', 'b', 'c') })).toEqual([
    'Merged report has a test outside the canonical pack: dicom-viewer.spec.ts:1 c',
  ]);
  expect(
    collectPreviewSmokeCompletenessIssues({ listed: { suites: [] }, merged: report() })
  ).toEqual(['The canonical preview pack lists no tests.']);
});
