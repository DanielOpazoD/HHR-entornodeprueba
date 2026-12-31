import fs from 'node:fs';
import { isDirectCliEntry } from './lib/cliEntry.mjs';
import { readFunctionBundleInputFilesSync } from './lib/functionBundleMetafile.mjs';

export const FUNCTION_DEPLOYMENT_FILES = new Set([
  'firebase.json',
  'package.json',
  'package-lock.json',
  'scripts/build-cudyr-source-parser.mjs',
  'scripts/build-cudyr-projection-engine.mjs',
  'scripts/build-census-email-bundle.mjs',
  'scripts/build-shared-functions-contracts.mjs',
  'scripts/lib/functionBundleMetafile.mjs',
  '.github/workflows/deploy-functions.yml',
  'scripts/list-firebase-function-targets.mjs',
  'scripts/check-function-deployment-ci.mjs',
  'scripts/functionDeploymentSupport.mjs',
  'scripts/capture-firebase-functions-list.mjs',
  ...readFunctionBundleInputFilesSync(),
]);

/** Name GitHub gives the reusable deploy job inside the main CI run. */
export const FUNCTION_DEPLOY_JOB_NAME =
  'validated-functions-deployment / deploy-firebase-functions';
const COMMIT_SHA = /^[a-f0-9]{40}$/;

export const affectsFunctionDeployment = file =>
  file.startsWith('functions/') || FUNCTION_DEPLOYMENT_FILES.has(file);

export const deploymentChangedFiles = (git, from, to) =>
  git(['diff', '--no-renames', '--name-only', '-z', from, to]).split('\0').filter(Boolean);

// Compare the whole lock, including transitive and build dependencies. Only the
// browser extension's revision can vary independently of the server bundles.
const rootPackageInputs = (git, ref) => {
  const read = file => JSON.parse(git(['show', `${ref}:${file}`]));
  const pkg = read('package.json');
  const lock = read('package-lock.json');
  if (
    lock.lockfileVersion !== 3 ||
    !lock.packages?.[''] ||
    !pkg.scripts ||
    typeof pkg.scripts !== 'object' ||
    Array.isArray(pkg.scripts)
  ) {
    throw new Error('Unknown npm manifest format');
  }
  for (const name of Object.keys(pkg.scripts)) {
    if (/^test(:|$)/.test(name) || name === 'ci:preview-smoke:built') delete pkg.scripts[name];
  }
  const extension = '@hhr/eloisa-extension';
  const path = `node_modules/${extension}`;
  const entry = lock.packages[path];
  const pin = pkg.devDependencies?.[extension];
  const revision = /^git\+https:\/\/[^#]+#([a-f0-9]{40})$/.exec(pin)?.[1];
  if (
    revision &&
    entry?.dev === true &&
    !FUNCTION_DEPLOYMENT_FILES.has(path) &&
    lock.packages[''].devDependencies?.[extension] === pin &&
    entry.resolved?.endsWith(`#${revision}`) &&
    entry.integrity &&
    entry.version
  ) {
    // Keep the origin and dependency tree. Ignore version and digest only for a new pin.
    pkg.devDependencies[extension] = pin.slice(0, -revision.length);
    lock.packages[''].devDependencies[extension] = pkg.devDependencies[extension];
    entry.resolved = entry.resolved.slice(0, -revision.length);
    const { version, integrity } = entry;
    delete entry.version;
    delete entry.integrity;
    return { inputs: JSON.stringify([pkg, lock]), revision, version, integrity };
  }
  return { inputs: JSON.stringify([pkg, lock]) };
};

export const deploymentSourceChanged = (git, before, sha) => {
  try {
    git(['cat-file', '-e', `${before}^{commit}`]);
    const relevant = deploymentChangedFiles(git, before, sha).filter(affectsFunctionDeployment);
    if (!relevant.length) return false;
    if (relevant.some(file => file !== 'package.json' && file !== 'package-lock.json')) return true;
    const previous = rootPackageInputs(git, before);
    const current = rootPackageInputs(git, sha);
    return (
      previous.inputs !== current.inputs ||
      (previous.revision === current.revision &&
        (previous.version !== current.version || previous.integrity !== current.integrity))
    );
  } catch {
    // Missing history or unreadable manifests must not suppress a validated deployment.
    return true;
  }
};

const FAILED_DEPLOY_CONCLUSIONS = new Set(['failure', 'cancelled', 'timed_out', 'startup_failure']);

/**
 * Walks main CI runs from newest to oldest until a Functions deployment
 * succeeded in its latest attempt. `unsettled` records a failed, cancelled or
 * timed-out deployment newer than that success: it may have left its code (or
 * a mix of versions) live, so an identical source tree does not prove the
 * environment matches. In-flight runs are inspected too; only final job
 * conclusions count. `lastSuccessSha` is null when no success is in the window.
 */
export const findDeploymentBaseline = async ({ repository, api, maxRuns = 50 }) => {
  const payload = await api(
    `/repos/${repository}/actions/workflows/ci-cd.yml/runs?branch=main&event=push&per_page=${maxRuns}`
  );
  const runs = (payload.workflow_runs || []).sort((a, b) => b.id - a.id);
  let unsettled = false;
  for (const run of runs) {
    if (!Number.isSafeInteger(run.id) || !COMMIT_SHA.test(run.head_sha || '')) continue;
    const jobs = await api(
      `/repos/${repository}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`
    );
    const deploy = (jobs.jobs || []).find(job => job.name === FUNCTION_DEPLOY_JOB_NAME);
    if (deploy?.conclusion === 'success') return { lastSuccessSha: run.head_sha, unsettled };
    if (FAILED_DEPLOY_CONCLUSIONS.has(deploy?.conclusion)) unsettled = true;
  }
  return { lastSuccessSha: null, unsettled };
};

/**
 * A push deploys when its own diff touches Functions, and also when the
 * environment may not match it: a deployment attempt failed after the last
 * success, or Functions changed since that success. `baseline` undefined means
 * the lookup was unavailable: keep the push-only decision so a GitHub outage
 * never deploys less than before.
 */
export const resolveDeploymentScope = ({ git, before, sha, baseline }) => {
  if (/^0+$/.test(before)) return { changed: true, reason: 'new-branch' };
  if (deploymentSourceChanged(git, before, sha)) return { changed: true, reason: 'push-diff' };
  if (baseline === undefined) return { changed: false, reason: 'lookup-unavailable' };
  if (baseline.unsettled) return { changed: true, reason: 'unsettled-attempt' };
  if (baseline.lastSuccessSha === null) return { changed: true, reason: 'no-recent-success' };
  if (deploymentSourceChanged(git, baseline.lastSuccessSha, sha))
    return { changed: true, reason: 'since-last-success' };
  return { changed: false, reason: 'unchanged' };
};

/**
 * The serialized preflight runs after any earlier deployment finished. A push
 * whose Functions sources were already deployed successfully, with no failed
 * attempt since, has nothing left to roll out.
 */
export const alreadyDeployed = ({ git, sha, baseline }) =>
  Boolean(
    baseline &&
    !baseline.unsettled &&
    baseline.lastSuccessSha &&
    !deploymentSourceChanged(git, baseline.lastSuccessSha, sha)
  );

const describeListFailure = ({ status, stdout, stderr, error, signal }) => {
  if (error || status === null)
    return `spawn ${error?.code || 'error'}${signal ? ` signal ${signal}` : ''}`;
  try {
    const payload = JSON.parse(stdout);
    if (status === 0 && payload?.status === 'success' && Array.isArray(payload.result)) return null;
    const message = payload?.error?.message ?? payload?.error ?? payload?.status;
    return `exit ${status}; ${String(message || 'unexpected payload')}`;
  } catch {
    return `exit ${status}; ${String(stderr || stdout || 'no output').trim()}`;
  }
};

/**
 * Runs `firebase functions:list --json` with bounded retries. The CLI writes
 * its error into the JSON payload, so print it instead of hiding it in a file.
 */
export const captureFunctionsList = async ({ run, sleep, delaysMs = [30000, 60000], log }) => {
  const attempts = delaysMs.length + 1;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const result = run();
    const failure = describeListFailure(result);
    if (!failure) return result.stdout;
    log(`functions:list attempt ${attempt}/${attempts} failed: ${failure.slice(0, 400)}`);
    if (attempt < attempts) await sleep(delaysMs[attempt - 1]);
  }
  throw new Error(`functions:list failed after ${attempts} attempts.`);
};

export const verifyFunctionDeploymentCi = async ({ repository, sha, event, runId, api }) => {
  let run;
  if (event === 'push') {
    run = await api(`/repos/${repository}/actions/runs/${runId}`);
  } else if (event === 'workflow_dispatch') {
    const payload = await api(
      `/repos/${repository}/actions/workflows/ci-cd.yml/runs?branch=main&event=push&per_page=100`
    );
    run = (payload.workflow_runs || [])
      .filter(candidate => candidate.head_sha === sha)
      .sort((a, b) => b.id - a.id)[0];
  } else {
    throw new Error('Functions deployment requires a validated main push or a manual main retry.');
  }
  if (
    !run ||
    run.event !== 'push' ||
    run.head_branch !== 'main' ||
    run.head_sha !== sha ||
    run.path?.split('@')[0] !== '.github/workflows/ci-cd.yml' ||
    !Number.isSafeInteger(run.id) ||
    !Number.isSafeInteger(run.run_attempt)
  ) {
    throw new Error('No matching main CI run for this exact revision.');
  }
  const payload = await api(
    `/repos/${repository}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`
  );
  const summaries = (payload.jobs || []).filter(job => job.name === 'ci-summary');
  if (summaries.length !== 1 || summaries[0].conclusion !== 'success') {
    throw new Error('The exact revision has not passed ci-summary in its latest CI attempt.');
  }
  return run.id;
};

const FUNCTION_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

const parseDeleteSpec = spec => {
  if (typeof spec !== 'string' || !spec) return null;
  if (!spec.includes('@')) {
    return FUNCTION_ID_PATTERN.test(spec) ? { id: spec, region: null } : null;
  }
  const parts = spec.split('@');
  if (parts.length !== 2) return null;
  const [id, region] = parts;
  if (!FUNCTION_ID_PATTERN.test(id) || !FUNCTION_ID_PATTERN.test(region)) return null;
  return { id, region };
};

/**
 * Selects only the retired or orphaned functions currently present in a
 * verified `firebase functions:list --json` payload. Fails closed on malformed
 * payloads or specs so a CLI schema drift never hides a lingering function.
 */
export const selectDeployedFunctionsToDelete = (payload, specs) => {
  if (!payload || payload.status !== 'success' || !Array.isArray(payload.result)) {
    throw new Error('Unexpected Firebase functions:list payload.');
  }
  const deployedIds = new Set();
  const deployedLocations = new Set();
  for (const endpoint of payload.result) {
    if (
      !endpoint ||
      typeof endpoint !== 'object' ||
      typeof endpoint.id !== 'string' ||
      !endpoint.id ||
      typeof endpoint.region !== 'string' ||
      !endpoint.region
    ) {
      throw new Error('Unexpected Firebase functions:list endpoint entry.');
    }
    deployedIds.add(endpoint.id);
    deployedLocations.add(`${endpoint.id}@${endpoint.region}`);
  }
  const selected = [];
  const seen = new Set();
  for (const rawSpec of specs) {
    const parsed = parseDeleteSpec(rawSpec);
    if (!parsed) throw new Error(`Invalid function delete spec: ${String(rawSpec)}`);
    const key = parsed.region ? `${parsed.id}@${parsed.region}` : parsed.id;
    if (seen.has(key)) continue;
    const isPresent = parsed.region ? deployedLocations.has(key) : deployedIds.has(parsed.id);
    if (isPresent) {
      seen.add(key);
      selected.push(key);
    }
  }
  return selected;
};

export const collectDeployedFunctionNames = payload => {
  const endpoints = Array.isArray(payload) ? payload : payload?.result;
  if (!Array.isArray(endpoints)) return new Set();
  return new Set(
    endpoints
      .map(endpoint => (endpoint && typeof endpoint === 'object' ? endpoint.id : null))
      .filter(id => typeof id === 'string' && id.length > 0)
  );
};

export const findMissingFirebaseFunctions = (payload, requiredNames) => {
  const deployed = collectDeployedFunctionNames(payload);
  return requiredNames.filter(required => !deployed.has(required));
};

const ANSI_ESCAPE_SEQUENCE = /\u001b\[[0-?]*[ -/]*[@-~]/g;

const normalizeFirebaseCliLine = output =>
  String(output ?? '')
    .replace(ANSI_ESCAPE_SEQUENCE, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const FUNCTION_ABSENCE_PATTERNS = [
  /^(?:error:\s*)?the specified filters do not match any existing functions(?: in project [^.]+)?\.?$/,
  /^(?:error:\s*)?no (?:matching )?functions? (?:were )?(?:found|present)\.?$/,
  /^(?:error:\s*)?functions? [a-z0-9_:-]+ (?:was |were )?(?:not found|does not exist)\.?$/,
];

const BENIGN_OUTPUT_PATTERNS = [/^npm (?:warn|notice)\b/];

export const isFirebaseFunctionAlreadyAbsent = output => {
  const lines = String(output ?? '')
    .split(/\r?\n/)
    .map(normalizeFirebaseCliLine)
    .filter(Boolean);

  const isAbsenceLine = line => FUNCTION_ABSENCE_PATTERNS.some(pattern => pattern.test(line));
  const hasAbsenceLine = lines.some(isAbsenceLine);

  return (
    hasAbsenceLine &&
    lines.every(
      line => isAbsenceLine(line) || BENIGN_OUTPUT_PATTERNS.some(pattern => pattern.test(line))
    )
  );
};

const parseRegionSpec = spec => {
  const at = typeof spec === 'string' ? spec.lastIndexOf('@') : -1;
  if (at <= 0 || at === spec.length - 1) return null;
  return { id: spec.slice(0, at), region: spec.slice(at + 1) };
};

export const collectDeployedFunctionLocations = payload => {
  const endpoints = Array.isArray(payload) ? payload : payload?.result;
  if (!Array.isArray(endpoints)) return new Set();
  return new Set(
    endpoints
      .filter(
        endpoint =>
          endpoint &&
          typeof endpoint === 'object' &&
          typeof endpoint.id === 'string' &&
          endpoint.id.length > 0 &&
          typeof endpoint.region === 'string' &&
          endpoint.region.length > 0
      )
      .map(endpoint => `${endpoint.id}@${endpoint.region}`)
  );
};

/** Specs requeridos que faltan y specs prohibidos que siguen presentes. */
export const evaluateFirebaseFunctionRegions = (payload, requiredSpecs, forbiddenSpecs) => {
  const deployed = collectDeployedFunctionLocations(payload);
  const invalid = [...requiredSpecs, ...forbiddenSpecs].filter(spec => !parseRegionSpec(spec));
  return {
    invalid,
    missing: requiredSpecs.filter(spec => parseRegionSpec(spec) && !deployed.has(spec)),
    lingering: forbiddenSpecs.filter(spec => parseRegionSpec(spec) && deployed.has(spec)),
  };
};

const main = () => {
  const [, , mode, evidencePath, ...args] = process.argv;

  if (mode === '--select-deletes') {
    if (!evidencePath || args.length === 0) {
      console.error(
        'Usage: functionDeploymentSupport.mjs --select-deletes <functions-list.json> <name | name@region ...>'
      );
      process.exit(2);
    }
    const payload = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
    const targets = selectDeployedFunctionsToDelete(payload, args);
    if (targets.length > 0) process.stdout.write(`${targets.join('\n')}\n`);
    return;
  }

  if (mode === '--check-delete-result') {
    const output = fs.readFileSync(0, 'utf8');
    process.exit(isFirebaseFunctionAlreadyAbsent(output) ? 0 : 1);
  }

  if (mode === '--check-deployed') {
    if (!evidencePath || args.length === 0) {
      console.error(
        'Usage: functionDeploymentSupport.mjs --check-deployed <functions-list.json> <required-function...>'
      );
      process.exit(2);
    }
    const payload = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
    const missing = findMissingFirebaseFunctions(payload, args);
    if (missing.length > 0) {
      console.error(`[firebase-deploy] Missing deployed functions: ${missing.join(', ')}`);
      process.exit(1);
    }
    console.log(`[firebase-deploy] Verified deployed functions: ${args.join(', ')}`);
    return;
  }

  if (mode === '--check-regions') {
    const requiredSpecs = args.filter(spec => !spec.startsWith('!'));
    const forbiddenSpecs = args.filter(spec => spec.startsWith('!')).map(spec => spec.slice(1));
    if (!evidencePath || requiredSpecs.length + forbiddenSpecs.length === 0) {
      console.error(
        'Usage: functionDeploymentSupport.mjs --check-regions <functions-list.json> <name@region | !name@region ...>'
      );
      process.exit(2);
    }
    const payload = JSON.parse(fs.readFileSync(evidencePath, 'utf8'));
    const { invalid, missing, lingering } = evaluateFirebaseFunctionRegions(
      payload,
      requiredSpecs,
      forbiddenSpecs
    );
    if (invalid.length > 0) {
      console.error(`[firebase-deploy] Invalid name@region specs: ${invalid.join(', ')}`);
      process.exit(2);
    }
    if (missing.length > 0) {
      console.error(
        `[firebase-deploy] Missing deployed functions by region: ${missing.join(', ')}`
      );
    }
    if (lingering.length > 0) {
      console.error(
        `[firebase-deploy] Retired copies still deployed (delete did not take effect): ${lingering.join(', ')}`
      );
    }
    if (missing.length > 0 || lingering.length > 0) process.exit(1);
    console.log(
      `[firebase-deploy] Verified regions: present ${requiredSpecs.join(', ')}; absent ${forbiddenSpecs.join(', ') || '(none)'}`
    );
    return;
  }

  console.error(
    'Usage: functionDeploymentSupport.mjs <--select-deletes | --check-delete-result | --check-deployed | --check-regions> ...'
  );
  process.exit(2);
};

if (isDirectCliEntry(import.meta.url)) main();
