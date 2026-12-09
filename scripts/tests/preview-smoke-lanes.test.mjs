import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import {
  buildPreviewSmokeLanes,
  DICOM_GRAPHICS_STRESS_SPEC,
  DICOM_LANE_SPECS,
  DICOM_PREVIEW_SPECS,
  GRAPHICS_STRESS_TAG,
  readPreviewSmokeSpecs,
} from '../previewSmokeLaneSupport.mjs';

describe('preview smoke lanes', () => {
  it('runs preview smoke against the built dist artifact with full parallelism', () => {
    const scripts = JSON.parse(fs.readFileSync('package.json', 'utf8')).scripts;

    assert.ok(scripts['ci:preview-smoke:built'].includes('PLAYWRIGHT_SKIP_PREVIEW_BUILD=1'));
    assert.ok(scripts['ci:preview-smoke:built'].includes('-c playwright.preview.config.ts'));
    assert.ok(
      fs.readFileSync('playwright.preview.config.ts', 'utf8').includes('fullyParallel: true')
    );
    assert.ok(readPreviewSmokeSpecs().length >= 11);
  });

  it('maps each preview lane directly to focused spec files without regex title sharding', () => {
    const specs = readPreviewSmokeSpecs();
    const lanes = buildPreviewSmokeLanes(specs);
    const laneSpecs = Object.values(lanes).flatMap(args =>
      args.filter(arg => arg.endsWith('.spec.ts'))
    );

    assert.deepEqual(new Set(laneSpecs), new Set(specs));
    assert.equal(laneSpecs.length, specs.length);
    assert.ok(lanes.app.includes('e2e/clinical-library-pharmacy.spec.ts'));
    assert.ok(lanes.app.includes('e2e/census-laboratory-inbox.spec.ts'));
    assert.ok(lanes.app.includes('e2e/mmrad-history-recovery.spec.ts'));
    for (const dicomSpec of DICOM_PREVIEW_SPECS) {
      assert.ok(!lanes.app.includes(dicomSpec));
      assert.equal(fs.existsSync(dicomSpec), true, dicomSpec);
    }
    assert.deepEqual(lanes['dicom-1'], [DICOM_LANE_SPECS['dicom-1']]);
    assert.deepEqual(lanes['dicom-2'], [DICOM_LANE_SPECS['dicom-2']]);
    assert.deepEqual(lanes['dicom-3'], [DICOM_LANE_SPECS['dicom-3']]);

    assert.equal(fs.existsSync(DICOM_GRAPHICS_STRESS_SPEC), true);
    assert.ok(
      fs
        .readFileSync(DICOM_GRAPHICS_STRESS_SPEC, 'utf8')
        .includes(`{ tag: '${GRAPHICS_STRESS_TAG}' }`)
    );
    const nightlyRuntime = fs.readFileSync('.github/workflows/nightly-test-runtime.yml', 'utf8');
    assert.ok(nightlyRuntime.includes('npm run test:e2e:dicom-graphics-stress'));
  });
});
