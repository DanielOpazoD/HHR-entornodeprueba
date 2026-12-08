import fs from 'node:fs';
import { expect, it } from 'vitest';
import {
  buildPreviewSmokeLanes,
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
  expect(fs.readFileSync('playwright.preview.config.ts', 'utf8')).toContain('fullyParallel: true');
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
  const previewDicomJob = jobs['preview-smoke-dicom'];
  expect(previewJob.needs).toEqual(['scope', 'build']);
  expect(previewDicomJob.needs).toEqual(['scope', 'build']);
  expect(previewJob.strategy?.['fail-fast']).toBe(false);
  expect(previewDicomJob.strategy?.['fail-fast']).toBe(false);
  const combinedLanes = [
    ...(previewJob.strategy?.matrix.lane ?? []),
    ...(previewDicomJob.strategy?.matrix.lane ?? []),
  ];
  expect(combinedLanes).toEqual(PREVIEW_SMOKE_LANE_NAMES);
  expect(previewJob.strategy?.matrix.lane).toEqual(['app']);
  expect(previewDicomJob.if).toContain("needs.scope.outputs.run_dicom == 'true'");

  for (const job of [previewJob, previewDicomJob]) {
    const laneRuns = job.steps.map(step => step.run ?? '');
    expect(laneRuns).not.toContain('npm run build');
    const bundleDownload = job.steps.findIndex(step => step.with?.name === 'dist');
    expect(job.steps[bundleDownload]).toMatchObject({
      uses: 'actions/download-artifact@v7',
      with: { path: 'dist' },
    });
    expect(bundleDownload).toBeLessThan(
      laneRuns.indexOf('node scripts/run-preview-smoke-lane.mjs --lane=${{ matrix.lane }}')
    );
  }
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
    expect(args.slice(0, 4)).toEqual([
      DICOM_PREVIEW_SPEC,
      '--grep-invert',
      GRAPHICS_STRESS_TAG,
      '--grep',
    ]);
    expect(args).toHaveLength(5);
    expect(() => new RegExp(args[4])).not.toThrow();
  }

  expect(lanes['dicom-3'].slice(0, 2)).toEqual([DICOM_PREVIEW_SPEC, '--grep-invert']);
  expect(lanes['dicom-3']).toHaveLength(3);
  expect(() => new RegExp(lanes['dicom-3'][2])).not.toThrow();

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
