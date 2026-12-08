import fs from 'node:fs';
import { expect, it } from 'vitest';
import {
  buildPreviewSmokeLanes,
  DICOM_GRAPHICS_STRESS_SPEC,
  DICOM_LANE_SPECS,
  DICOM_PREVIEW_SPECS,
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
  expect(readPreviewSmokeSpecs().length).toBeGreaterThanOrEqual(11);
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
  expect(previewJob.strategy).toBeUndefined();
  expect(previewDicomJob.strategy?.['fail-fast']).toBe(false);
  const combinedLanes = ['app', ...(previewDicomJob.strategy?.matrix.lane ?? [])];
  expect(combinedLanes).toEqual(PREVIEW_SMOKE_LANE_NAMES);
  expect(previewDicomJob.if).toContain("needs.scope.outputs.run_dicom == 'true'");

  const previewRuns = previewJob.steps.map(step => step.run ?? '');
  expect(previewRuns).not.toContain('npm run build');
  const appDownload = previewJob.steps.findIndex(step => step.with?.name === 'dist');
  expect(previewJob.steps[appDownload]).toMatchObject({
    uses: 'actions/download-artifact@v7',
    with: { path: 'dist' },
  });
  expect(appDownload).toBeLessThan(
    previewRuns.indexOf('node scripts/run-preview-smoke-lane.mjs --lane=app')
  );

  const dicomRuns = previewDicomJob.steps.map(step => step.run ?? '');
  expect(dicomRuns).not.toContain('npm run build');
  const dicomDownload = previewDicomJob.steps.findIndex(step => step.with?.name === 'dist');
  expect(previewDicomJob.steps[dicomDownload]).toMatchObject({
    uses: 'actions/download-artifact@v7',
    with: { path: 'dist' },
  });
  expect(dicomDownload).toBeLessThan(
    dicomRuns.indexOf('node scripts/run-preview-smoke-lane.mjs --lane=${{ matrix.lane }}')
  );
});

it('maps each preview lane directly to focused spec files without regex title sharding', () => {
  const specs = readPreviewSmokeSpecs();
  const lanes = buildPreviewSmokeLanes(specs);
  const laneSpecs = Object.values(lanes).flatMap(args =>
    args.filter(arg => arg.endsWith('.spec.ts'))
  );

  expect(new Set(laneSpecs)).toEqual(new Set(specs));
  expect(laneSpecs).toHaveLength(specs.length);
  expect(lanes.app).toContain('e2e/clinical-library-pharmacy.spec.ts');
  expect(lanes.app).toContain('e2e/census-laboratory-inbox.spec.ts');
  expect(lanes.app).toContain('e2e/mmrad-history-recovery.spec.ts');
  for (const dicomSpec of DICOM_PREVIEW_SPECS) {
    expect(lanes.app).not.toContain(dicomSpec);
    expect(fs.existsSync(dicomSpec), dicomSpec).toBe(true);
  }
  expect(lanes['dicom-1']).toEqual([DICOM_LANE_SPECS['dicom-1']]);
  expect(lanes['dicom-2']).toEqual([DICOM_LANE_SPECS['dicom-2']]);
  expect(lanes['dicom-3']).toEqual([DICOM_LANE_SPECS['dicom-3']]);

  expect(fs.existsSync(DICOM_GRAPHICS_STRESS_SPEC)).toBe(true);
  expect(fs.readFileSync(DICOM_GRAPHICS_STRESS_SPEC, 'utf8')).toContain(
    `{ tag: '${GRAPHICS_STRESS_TAG}' }`
  );
  const nightlyRuntime = fs.readFileSync('.github/workflows/nightly-test-runtime.yml', 'utf8');
  expect(nightlyRuntime).toContain('npm run test:e2e:dicom-graphics-stress');
});
