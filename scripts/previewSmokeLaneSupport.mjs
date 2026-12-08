import fs from 'node:fs';
import path from 'node:path';

export const PREVIEW_SMOKE_SCRIPT = 'ci:preview-smoke:built';
export const PREVIEW_SMOKE_CONFIG = 'playwright.preview.config.ts';
export const DICOM_LANE_SPECS = Object.freeze({
  'dicom-1': 'e2e/dicom-viewer-core.spec.ts',
  'dicom-2': 'e2e/dicom-viewer-mpr-3d.spec.ts',
  'dicom-3': 'e2e/dicom-viewer-video.spec.ts',
});
export const DICOM_PREVIEW_SPECS = Object.freeze(Object.values(DICOM_LANE_SPECS));
export const DICOM_GRAPHICS_STRESS_SPEC = 'e2e/dicom-graphics-stress.spec.ts';
export const GRAPHICS_STRESS_TAG = '@graphics-stress';

/**
 * The canonical preview pack is the spec list of `ci:preview-smoke:built`.
 *
 * @returns {string[]}
 */
export const readPreviewSmokeSpecs = (root = process.cwd()) => {
  const scripts = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts;
  const command = scripts?.[PREVIEW_SMOKE_SCRIPT];
  if (typeof command !== 'string') {
    throw new Error(`package.json is missing the ${PREVIEW_SMOKE_SCRIPT} script.`);
  }
  const specs = command.split(/\s+/).filter(token => /^e2e\/.+\.spec\.ts$/.test(token));
  for (const dicomSpec of DICOM_PREVIEW_SPECS) {
    if (!specs.includes(dicomSpec)) {
      throw new Error(`${PREVIEW_SMOKE_SCRIPT} no longer includes ${dicomSpec}.`);
    }
  }
  return specs;
};

/**
 * Maps each preview lane directly to its focused spec file(s), eliminating regex
 * title sharding. The 6-cycle software-WebGL stress soak runs nightly via
 * `e2e/dicom-graphics-stress.spec.ts`.
 *
 * @param {string[]} specs
 * @returns {Record<string, string[]>} Playwright arguments per lane.
 */
export const buildPreviewSmokeLanes = specs => {
  const dicomSpecSet = new Set(DICOM_PREVIEW_SPECS);
  const appSpecs = specs.filter(spec => !dicomSpecSet.has(spec));

  return {
    app: appSpecs,
    'dicom-1': [DICOM_LANE_SPECS['dicom-1']],
    'dicom-2': [DICOM_LANE_SPECS['dicom-2']],
    'dicom-3': [DICOM_LANE_SPECS['dicom-3']],
  };
};

export const PREVIEW_SMOKE_LANE_NAMES = Object.freeze(
  Object.keys(buildPreviewSmokeLanes([...DICOM_PREVIEW_SPECS]))
);
