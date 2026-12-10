import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  affectsFunctionDeployment,
  collectDeployedFunctionLocations,
  collectDeployedFunctionNames,
  evaluateFirebaseFunctionRegions,
  findMissingFirebaseFunctions,
  isFirebaseFunctionAlreadyAbsent,
} from '../../../scripts/functionDeploymentSupport.mjs';

const DEPLOY_WORKFLOW_TEXT = readFileSync(
  path.join(process.cwd(), '.github/workflows/deploy-functions.yml'),
  'utf8'
);

const SAVE = 'saveDailyRecordWithClinicalAuthority';
const PATCH = 'patchDailyRecordWithClinicalAuthority';

describe('Firebase retired function deletion', () => {
  it('accepts the real Firebase CLI response when retired functions are already absent', () => {
    const output = [
      'npm notice New minor version of npm available! 11.5.1 -> 11.6.0',
      'npm warn deprecated node-domexception@1.0.0: Use your platform native DOMException instead',
      'npm warn deprecated uuid@9.0.1: package no longer supported',
      '\u001b[31mError:\u001b[39m The specified filters do not match any existing functions in project hhr-pruebas.',
    ].join('\n');

    expect(isFirebaseFunctionAlreadyAbsent(output)).toBe(true);
  });

  it.each([
    'No matching functions were found.',
    'Function mirrorDailyRecords was not found.',
    'Function mirrorClinicalDocuments does not exist.',
    'The specified filters do not match any existing functions in project example-403.',
  ])('accepts a scoped function-absence response: %s', output => {
    expect(isFirebaseFunctionAlreadyAbsent(output)).toBe(true);
  });

  it.each([
    'Error: HTTP 403 while deleting function mirrorDailyRecords: permission denied.',
    'Error: request failed with status code 401.',
    'Error: Project hhr-pruebas was not found.',
    'Error: Network request failed while deleting function mirrorDailyRecords.',
    'Error: HTTP 403 permission denied. The specified filters do not match any existing functions.',
    [
      'Error: HTTP 403 permission denied.',
      'Error: The specified filters do not match any existing functions in project hhr-pruebas.',
    ].join('\n'),
    [
      'Error: HTTP 500 while deleting function mirrorDailyRecords.',
      'Error: The specified filters do not match any existing functions in project hhr-pruebas.',
    ].join('\n'),
    [
      'Unexpected Firebase CLI failure.',
      'Error: The specified filters do not match any existing functions in project hhr-pruebas.',
    ].join('\n'),
  ])('rejects an unrelated deletion failure: %s', output => {
    expect(isFirebaseFunctionAlreadyAbsent(output)).toBe(false);
  });

  it('keeps the workflow classifier fail-closed instead of matching generic errors inline', () => {
    expect(DEPLOY_WORKFLOW_TEXT).toContain(
      'node scripts/functionDeploymentSupport.mjs --check-delete-result'
    );
    expect(DEPLOY_WORKFLOW_TEXT).not.toContain("grep -Eiq 'not found|does not exist|no function'");
  });

  it('redeploys functions when a deployment helper changes', () => {
    for (const file of [
      'scripts/functionDeploymentSupport.mjs',
      'scripts/capture-firebase-functions-list.mjs',
      'scripts/list-firebase-function-targets.mjs',
    ])
      expect(affectsFunctionDeployment(file)).toBe(true);
  });
});

describe('Firebase function deployment verification', () => {
  it('recognizes exact endpoint ids from the Firebase CLI result', () => {
    const payload = {
      status: 'success',
      result: [{ id: 'applyRayenClinicalEnrichmentBatch' }, { id: 'otherFunction' }],
    };

    expect(collectDeployedFunctionNames(payload)).toEqual(
      new Set(['applyRayenClinicalEnrichmentBatch', 'otherFunction'])
    );
    expect(findMissingFirebaseFunctions(payload, ['applyRayenClinicalEnrichmentBatch'])).toEqual(
      []
    );
  });

  it('fails closed when the clinical fast path is absent', () => {
    expect(
      findMissingFirebaseFunctions(
        { status: 'success', result: [{ id: 'saveDailyRecordWithClinicalAuthority' }] },
        ['applyRayenClinicalEnrichmentBatch']
      )
    ).toEqual(['applyRayenClinicalEnrichmentBatch']);
  });

  it('does not accept a matching handler name or prefixed endpoint id', () => {
    const required = ['applyRayenClinicalEnrichmentBatch'];

    expect(
      findMissingFirebaseFunctions(
        {
          status: 'success',
          result: [
            { id: 'legacyWrapper', entryPoint: 'applyRayenClinicalEnrichmentBatch' },
            { id: 'staging-applyRayenClinicalEnrichmentBatch' },
          ],
        },
        required
      )
    ).toEqual(required);
  });

  it('fails closed for an unexpected Firebase CLI payload shape', () => {
    expect(
      findMissingFirebaseFunctions(
        { status: 'success', functions: [{ id: 'applyRayenClinicalEnrichmentBatch' }] },
        ['applyRayenClinicalEnrichmentBatch']
      )
    ).toEqual(['applyRayenClinicalEnrichmentBatch']);
  });
});

describe('Firebase function region verification', () => {
  it('reconoce pares exactos id@region de la salida del CLI', () => {
    const payload = {
      status: 'success',
      result: [
        { id: SAVE, region: 'southamerica-east1' },
        { id: SAVE, region: 'us-central1' },
        { id: 'checkUserRole', region: 'us-central1' },
      ],
    };

    expect(collectDeployedFunctionLocations(payload)).toEqual(
      new Set([`${SAVE}@southamerica-east1`, `${SAVE}@us-central1`, 'checkUserRole@us-central1'])
    );
  });

  it('detecta una copia retirada que sigue desplegada aunque el borrado haya reportado éxito', () => {
    const payload = {
      status: 'success',
      result: [
        { id: SAVE, region: 'southamerica-east1' },
        { id: PATCH, region: 'southamerica-east1' },
        { id: PATCH, region: 'us-central1' },
      ],
    };

    expect(
      evaluateFirebaseFunctionRegions(
        payload,
        [`${SAVE}@southamerica-east1`, `${PATCH}@southamerica-east1`],
        [`${SAVE}@us-central1`, `${PATCH}@us-central1`]
      )
    ).toEqual({ invalid: [], missing: [], lingering: [`${PATCH}@us-central1`] });
  });

  it('exige que las copias supervivientes de la región del cliente sigan presentes', () => {
    const payload = { status: 'success', result: [{ id: PATCH, region: 'southamerica-east1' }] };

    expect(evaluateFirebaseFunctionRegions(payload, [`${SAVE}@southamerica-east1`], [])).toEqual({
      invalid: [],
      missing: [`${SAVE}@southamerica-east1`],
      lingering: [],
    });
  });

  it('no acepta coincidencias por prefijo, entryPoint ni región parcial', () => {
    const payload = {
      status: 'success',
      result: [
        { id: `staging-${SAVE}`, region: 'southamerica-east1' },
        { id: 'wrapper', entryPoint: SAVE, region: 'southamerica-east1' },
        { id: SAVE, region: 'southamerica-east1-b' },
      ],
    };

    expect(evaluateFirebaseFunctionRegions(payload, [`${SAVE}@southamerica-east1`], [])).toEqual({
      invalid: [],
      missing: [`${SAVE}@southamerica-east1`],
      lingering: [],
    });
  });

  it('falla cerrado ante un payload con forma inesperada o specs malformados', () => {
    expect(
      evaluateFirebaseFunctionRegions(
        { status: 'success', functions: [{ id: SAVE, region: 'southamerica-east1' }] },
        [`${SAVE}@southamerica-east1`],
        []
      )
    ).toEqual({ invalid: [], missing: [`${SAVE}@southamerica-east1`], lingering: [] });

    expect(
      evaluateFirebaseFunctionRegions({ status: 'success', result: [] }, [SAVE, '@x', 'y@'], [])
        .invalid
    ).toEqual([SAVE, '@x', 'y@']);
  });
});

describe('clinical callable regional rollout', () => {
  const BATCH_NAME = 'applyRayenClinicalEnrichmentBatchSantiago';
  const RETIRED_GEN1_BATCH_NAME = 'applyRayenClinicalEnrichmentBatch';

  it('declares the Santiago Gen 2 1GB endpoint with the real Firebase SDK and omits retired Gen 1', () => {
    const output = execFileSync(
      process.execPath,
      [
        '-e',
        `
      const { createRayenClinicalEnrichmentFunctions } = require('./functions/lib/rayen/rayenClinicalEnrichmentFunctions');
      const made = createRayenClinicalEnrichmentFunctions({});
      console.log(JSON.stringify({
        santiago: made.${BATCH_NAME}.__endpoint,
        retiredGen1: Boolean(made.${RETIRED_GEN1_BATCH_NAME}),
      }));
    `,
      ],
      { cwd: process.cwd(), encoding: 'utf8' }
    );

    const parsed = JSON.parse(output);
    expect(parsed.retiredGen1).toBe(false);
    expect(parsed.santiago.platform).toBe('gcfv2');
    expect(parsed.santiago.region).toEqual(['southamerica-west1']);
    expect(parsed.santiago.availableMemoryMb).toBe(1024);
  });

  it('verifies Santiago presence dynamically from functions/index.js and retired Gen 1 absence in deploy-functions.yml', () => {
    const regionSpecs = execFileSync(
      process.execPath,
      ['scripts/list-firebase-function-targets.mjs', '--region-specs'],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: {
          ...process.env,
          HHR_NURSING_HANDOFF_DEVICE_ORIGIN: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        },
      }
    )
      .trim()
      .split('\n');
    const required = [`${BATCH_NAME}@southamerica-west1`];
    const forbidden = [
      `${RETIRED_GEN1_BATCH_NAME}@southamerica-east1`,
      `${RETIRED_GEN1_BATCH_NAME}@us-central1`,
    ];
    expect(DEPLOY_WORKFLOW_TEXT).toContain(
      'node scripts/list-firebase-function-targets.mjs --region-specs'
    );
    required.forEach(spec => expect(regionSpecs).toContain(spec));
    forbidden.forEach(spec => expect(DEPLOY_WORKFLOW_TEXT).toContain(`'!${spec}'`));
    expect(
      evaluateFirebaseFunctionRegions(
        { result: [{ id: RETIRED_GEN1_BATCH_NAME, region: 'southamerica-east1' }] },
        required,
        forbidden
      )
    ).toEqual({
      invalid: [],
      missing: required,
      lingering: [`${RETIRED_GEN1_BATCH_NAME}@southamerica-east1`],
    });
    expect(
      evaluateFirebaseFunctionRegions(
        { result: [{ id: BATCH_NAME, region: 'southamerica-west1' }] },
        required,
        forbidden
      )
    ).toEqual({ invalid: [], missing: [], lingering: [] });
  });
});

describe('Firebase deployment source isolation', () => {
  const require = createRequire(import.meta.url);
  const { Fabricator } = require('firebase-tools/lib/deploy/functions/release/fabricator');

  interface SourceScraper {
    getToken(): Promise<string | undefined>;
    poller(operation: { metadata: { target: string; sourceToken: string } }): void;
  }

  it('does not share source tokens between regional or codebase deployment groups', async () => {
    const fabricator = new Fabricator({});
    const groups = [
      { codebase: 'default', region: 'us-central1' },
      { codebase: 'default', region: 'southamerica-east1' },
      { codebase: 'other', region: 'us-central1' },
    ];
    const seen: Array<{
      initialV1: string | undefined;
      initialV2: string | undefined;
      finalV1: string | undefined;
      finalV2: string | undefined;
      expectedV1: string;
      expectedV2: string;
    }> = [];
    vi.spyOn(fabricator, 'applyUpserts').mockImplementation(async (...args: unknown[]) => {
      const [group, v1, v2] = args as [(typeof groups)[number], SourceScraper, SourceScraper];
      const initialV1 = await v1.getToken();
      const initialV2 = await v2.getToken();
      const target = `projects/synthetic/locations/${group.region}/functions/synthetic`;
      const expectedV1 = `v1-${group.codebase}-${group.region}`;
      const expectedV2 = `v2-${group.codebase}-${group.region}`;
      v1.poller({ metadata: { target, sourceToken: expectedV1 } });
      v2.poller({ metadata: { target, sourceToken: expectedV2 } });
      seen.push({
        initialV1,
        initialV2,
        finalV1: await v1.getToken(),
        finalV2: await v2.getToken(),
        expectedV1,
        expectedV2,
      });
      return [];
    });
    vi.spyOn(fabricator, 'applyDeletes').mockResolvedValue([]);
    await fabricator.applyPlan({
      default: {
        regionalChangesets: {
          'default-us-central1-default': groups[0],
          'default-southamerica-east1-default': groups[1],
        },
      },
      other: {
        regionalChangesets: { 'other-us-central1-default': groups[2] },
      },
    });
    expect(seen).toHaveLength(groups.length);
    for (const result of seen) {
      expect(result.initialV1).toBeUndefined();
      expect(result.initialV2).toBeUndefined();
      expect(result.finalV1).toBe(result.expectedV1);
      expect(result.finalV2).toBe(result.expectedV2);
    }
  });
});
