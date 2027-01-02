#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_PR_FILES_PAGES = 30;
const PR_FILES_PER_PAGE = 100;
const MAX_COMPARE_FILES = 300;
const COMMIT_SHA_RE = /^[a-f0-9]{40}$/i;
const ZERO_SHA_RE = /^0+$/;

const DOCS_ONLY_PATTERNS = [/^docs\//, /\.md$/i, /^\.vscode\//];
const HORAS_EXTRAS_ONLY_PATTERNS = [
  /^apps\/horas-extras\//,
  /^\.github\/workflows\/overtime-prototype\.yml$/,
];

const matchesAnyPattern = (file, patterns) => patterns.some(pattern => pattern.test(file));

const classifyNonClinicalOnly = (normalized, suffix) => {
  if (normalized.every(file => matchesAnyPattern(file, DOCS_ONLY_PATTERNS))) {
    return {
      docsOnly: true,
      runDicom: false,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: `docs-only-${suffix}`,
    };
  }
  if (
    normalized.every(
      file =>
        matchesAnyPattern(file, DOCS_ONLY_PATTERNS) ||
        matchesAnyPattern(file, HORAS_EXTRAS_ONLY_PATTERNS)
    )
  ) {
    return {
      docsOnly: true,
      runDicom: false,
      runPerf: false,
      runAccounts: false,
      runExtension: false,
      runCudyr: false,
      reason: `horas-extras-only-${suffix}`,
    };
  }
  return null;
};

const DICOM_TRIGGER_PATTERNS = [
  /^src\/features\/radiology\//,
  /^functions\/lib\/mmrad\//,
  /^e2e\/dicom-.*\.spec\.ts$/,
  /^e2e\/fixtures\/dicom/,
  /^scripts\/(?:run-preview-smoke-lane|resolve-ci-scope)\.mjs$/,
  /^(?:vite\.config\.ts|playwright\.preview\.config\.ts|netlify\.toml|package\.json|package-lock\.json)$/,
  /^\.github\/(?:workflows\/ci-cd\.yml|actions\/setup-ci-)/,
];

const PERF_TRIGGER_PATTERNS = [
  /^(?:index\.html|vite\.config\.ts|package\.json|package-lock\.json|playwright\.census-performance\.config\.ts)$/,
  /^src\/(?:index\.tsx|App\.tsx|app-shell\/|context\/|features\/census\/|services\/storage\/|services\/repositories\/|services\/firebase-runtime\/)/,
  /^scripts\/(?:config\/(?:bundle-budget\.json|chunkingPolicy|pwaPrecacheGraph|onlineOnlyAssets)|feature-dependency-matrix\.json|census-startup-performance|resolve-ci-scope\.mjs)/,
  /^e2e\/census-(?:startup|interaction)\.measurement\.ts$/,
  /^\.github\/(?:workflows\/ci-cd\.yml|actions\/setup-ci-)/,
];

const ACCOUNTS_TRIGGER_PATTERNS = [
  /^src\/(?:index\.tsx|App\.tsx|app-shell\/|components\/layout\/|config\/query(?:Client|CacheClearRegistry)\.ts|context\/|features\/admin\/|features\/auth\/|features\/handoff\/|hooks\/(?:use(?:Auth|Nursing|Session)|controllers\/auth)|services\/auth\/|services\/admin\/|services\/firebase-runtime\/|services\/session\/|services\/storage\/|services\/user-profile\/|shared\/(?:access|handoff|runtime|storage)\/|utils\/dateCoreUtils\.ts)/,
  /^src\/tests\/emulator\/(?:setup\.ts|emulatorFirebaseBinding\.ts|nursing-)/,
  /^e2e\/nursing-private-accounts\.spec\.ts$/,
  /^functions\//,
  /^(?:firestore\.rules|storage\.rules|firebase\.json|index\.html|vite\.config\.ts|vitest\.emulator\.config\.ts|playwright\.accounts\.config\.ts|package\.json|package-lock\.json)$/,
  /^scripts\/(?:run-emulator-ci\.sh|lib\/firebase-emulator-ci\.sh|lib\/emulatorPorts\.mjs|config\/(?:vitestSharedBase|testTimeZone)|resolve-ci-scope\.mjs)/,
  /^\.github\/(?:workflows\/ci-cd\.yml|actions\/setup-ci-)/,
];

const EXTENSION_TRIGGER_PATTERNS = [
  /^src\/(?:features\/rayen-import\/|services\/transport\/|services\/auth\/|services\/firebase-runtime\/|app-shell\/|tests\/rayen-import\/(?:rayenSyncAcceptance|eloisaReaderPrototype))/,
  /^scripts\/(?:smoke-rayen-extension-|smoke-urgency-dau-login|smoke-shared-offscreen-|lib\/rayenExtensionSmoke\/|fixtures\/shared-offscreen\/|check-rayen-extension-release|resolve-ci-scope\.mjs)/,
  /^(?:netlify\.toml|vite\.config\.ts|package\.json|package-lock\.json)$/,
  /^\.github\/(?:workflows\/ci-cd\.yml|actions\/setup-ci-)/,
];

const CUDYR_TRIGGER_PATTERNS = [
  /^src\/(?:index\.tsx|App\.tsx|app-shell\/|components\/layout\/|config\/queryClient\.ts|context\/|features\/cudyr\/|features\/rayen-import\/|hooks\/(?:use(?:Auth|Session)|controllers\/auth)|services\/cudyr\/|services\/auth\/|services\/firebase-runtime\/|services\/session\/|services\/storage\/|services\/repositories\/|services\/exporters\/excelUtils\.ts|shared\/(?:access|cudyr|runtime|storage)\/|domain\/(?:cudyr|evaluationScales)\/)/,
  /^functions\/(?:index\.js|lib\/(?:cudyr|auth|daily-record|rayen|runtime|logging|generated)\/|lib\/hospitalCalendarDay\.js$)/,
  /^e2e\/(?:cudyr-|fixtures\/(?:cudyr|auth\.ts$))/,
  /^(?:firestore\.rules|firebase\.json|index\.html|vite\.config\.ts|playwright\.emulator-critical\.config\.ts|package\.json|package-lock\.json)$/,
  /^scripts\/(?:build-cudyr-|run-emulator-ci\.sh|lib\/firebase-emulator-ci\.sh|lib\/emulatorPorts\.mjs|config\/(?:playwrightSharedBase|criticalE2EEnvironment|testTimeZone)|resolve-ci-scope\.mjs)/,
  /^\.github\/(?:workflows\/ci-cd\.yml|actions\/setup-ci-)/,
];

// Lazy census dialogs/drawers sit behind dynamic imports and do not execute on census startup.
const PERF_EXCLUDE_PATTERNS = [
  /^src\/features\/census\/components\/(?:bed-manager|clinical-explorer|demographics|email-config|exam-orders|exam-request|global-search|imaging-request|moa|specialty-round|staff-catalog)\//,
];

const triggersPerf = file =>
  PERF_TRIGGER_PATTERNS.some(pattern => pattern.test(file)) &&
  !PERF_EXCLUDE_PATTERNS.some(pattern => pattern.test(file));

const normalizePath = filePath =>
  String(filePath || '')
    .replace(/\\/g, '/')
    .trim();

export const classifyCiScope = ({ eventName, changedFiles, truncated = false }) => {
  const normalized = Array.isArray(changedFiles)
    ? changedFiles.map(normalizePath).filter(Boolean)
    : [];

  const scopeTag = eventName === 'push' ? 'push' : eventName === 'pull_request' ? 'pr' : null;
  if (!scopeTag) {
    return {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
      runAccounts: true,
      runExtension: true,
      runCudyr: true,
      reason: `event:${eventName || 'unknown'}`,
    };
  }

  if (truncated || normalized.length === 0) {
    return {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
      runAccounts: true,
      runExtension: true,
      runCudyr: true,
      reason: truncated ? `${scopeTag}-files-truncated` : `${scopeTag}-files-unavailable`,
    };
  }

  const nonClinical = classifyNonClinicalOnly(normalized, scopeTag);
  if (nonClinical) {
    return nonClinical;
  }

  const runDicom = normalized.some(file => matchesAnyPattern(file, DICOM_TRIGGER_PATTERNS));
  const runPerf = normalized.some(triggersPerf);
  const runAccounts = normalized.some(file => matchesAnyPattern(file, ACCOUNTS_TRIGGER_PATTERNS));
  const runExtension = normalized.some(file => matchesAnyPattern(file, EXTENSION_TRIGGER_PATTERNS));
  const runCudyr = normalized.some(file => matchesAnyPattern(file, CUDYR_TRIGGER_PATTERNS));

  return {
    docsOnly: false,
    runDicom,
    runPerf,
    runAccounts,
    runExtension,
    runCudyr,
    reason: `scoped-${scopeTag}`,
  };
};

export const fetchPullRequestFiles = async ({
  repository,
  prNumber,
  token,
  fetchImpl = globalThis.fetch,
}) => {
  if (!repository || !prNumber || !token || typeof fetchImpl !== 'function') {
    return { files: [], truncated: true };
  }

  const files = [];
  for (let page = 1; page <= MAX_PR_FILES_PAGES; page += 1) {
    const url = `https://api.github.com/repos/${repository}/pulls/${prNumber}/files?per_page=${PR_FILES_PER_PAGE}&page=${page}`;
    const response = await fetchImpl(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!response.ok) {
      throw new Error(`GitHub PR files API returned HTTP ${response.status}`);
    }
    const payload = await response.json();
    if (!Array.isArray(payload)) {
      throw new Error('Unexpected GitHub PR files payload');
    }
    for (const entry of payload) {
      if (entry && typeof entry.filename === 'string') {
        files.push(entry.filename);
      }
      if (entry && typeof entry.previous_filename === 'string') {
        files.push(entry.previous_filename);
      }
    }
    if (payload.length < PR_FILES_PER_PAGE) {
      return { files, truncated: false };
    }
  }

  return { files, truncated: true };
};

export const fetchPushCompareFiles = async ({
  repository,
  before,
  after,
  token,
  fetchImpl = globalThis.fetch,
}) => {
  if (
    !repository ||
    !before ||
    !after ||
    !token ||
    ZERO_SHA_RE.test(before) ||
    !COMMIT_SHA_RE.test(before) ||
    !COMMIT_SHA_RE.test(after) ||
    typeof fetchImpl !== 'function'
  ) {
    return { files: [], truncated: true };
  }

  const url = `https://api.github.com/repos/${repository}/compare/${before}...${after}`;
  const response = await fetchImpl(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub compare API returned HTTP ${response.status}`);
  }
  const payload = await response.json();
  if (!payload || !Array.isArray(payload.files)) {
    throw new Error('Unexpected GitHub compare payload');
  }
  const files = [];
  for (const entry of payload.files) {
    if (entry && typeof entry.filename === 'string') {
      files.push(entry.filename);
    }
    if (entry && typeof entry.previous_filename === 'string') {
      files.push(entry.previous_filename);
    }
  }
  const truncated = payload.files.length >= MAX_COMPARE_FILES;
  return { files, truncated };
};

// A change to these inputs alters what CI installs or runs, so main always runs in full and
// republishes the dependency, browser and emulator caches that later pull requests restore.
const REUSE_BLOCKING_PATTERNS = [/^package(?:-lock)?\.json$/, /^\.npmrc$/, /^\.github\//];
const CI_WORKFLOW_PATH = '.github/workflows/ci-cd.yml';

/** Name of the ci-scope step that records what a pull request run tested (see ci-cd.yml). */
export const testedPullRequestStepName = (number, base) => `Pull request #${number} into ${base}`;

/**
 * Decides whether a push to main may inherit the test gates of the pull request it merged.
 *
 * Only when the pull request's latest CI run tested this exact tree and ended green:
 * - the push is the merge commit of exactly one pull request into main;
 * - the pull request head already contained the previous main tip, so the tree GitHub tested
 *   for it was the head's own tree;
 * - that tree is identical to the tree now on main;
 * - the newest ci-cd run of that head finished successfully, names this pull request into main
 *   as what it tested, and its ci-summary passed.
 *
 * Anything else, including a lookup error, answers `reuse: false` and main runs in full.
 */
export const findReusablePullRequestRun = async ({
  repository,
  ref,
  before,
  sha,
  token,
  changedFiles,
  truncated = false,
  fetchImpl = globalThis.fetch,
}) => {
  const no = reason => ({ reuse: false, reason });
  if (ref !== 'refs/heads/main') return no('not-main');
  if (
    !repository ||
    !token ||
    typeof fetchImpl !== 'function' ||
    !COMMIT_SHA_RE.test(before || '') ||
    ZERO_SHA_RE.test(before || '') ||
    !COMMIT_SHA_RE.test(sha || '')
  ) {
    return no('context-incomplete');
  }
  const files = Array.isArray(changedFiles) ? changedFiles.map(normalizePath).filter(Boolean) : [];
  if (truncated || files.length === 0) return no('files-unavailable');
  if (files.some(file => matchesAnyPattern(file, REUSE_BLOCKING_PATTERNS))) {
    return no('ci-inputs-changed');
  }

  const api = async route => {
    const response = await fetchImpl(`https://api.github.com/repos/${repository}${route}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status} for ${route}`);
    return response.json();
  };

  const pulls = await api(`/commits/${sha}/pulls?per_page=100`);
  const merged = (Array.isArray(pulls) ? pulls : []).filter(
    pull => pull?.merged_at && pull.merge_commit_sha === sha && pull.base?.ref === 'main'
  );
  if (merged.length !== 1) return no('no-single-merged-pull-request');
  const pull = merged[0];
  const headSha = pull.head?.sha;
  if (!COMMIT_SHA_RE.test(headSha || '')) return no('pull-request-head-unknown');

  const [mainCommit, headCommit] = await Promise.all([
    api(`/git/commits/${sha}`),
    api(`/git/commits/${headSha}`),
  ]);
  const tree = mainCommit?.tree?.sha;
  if (!COMMIT_SHA_RE.test(tree || '') || tree !== headCommit?.tree?.sha) return no('tree-differs');

  const comparison = await api(`/compare/${before}...${headSha}`);
  if (comparison?.behind_by !== 0) return no('pull-request-behind-main');

  const runs = await api(
    `/actions/workflows/ci-cd.yml/runs?head_sha=${headSha}&event=pull_request&per_page=100`
  );
  const latest = (runs?.workflow_runs || [])
    .filter(
      run =>
        run?.head_sha === headSha &&
        run.event === 'pull_request' &&
        run.path?.split('@')[0] === CI_WORKFLOW_PATH &&
        Number.isSafeInteger(run.id) &&
        Number.isSafeInteger(run.run_attempt)
    )
    .sort((a, b) => b.id - a.id)[0];
  if (!latest || latest.status !== 'completed' || latest.conclusion !== 'success') {
    return no('pull-request-run-not-green');
  }
  const attempt = await api(
    `/actions/runs/${latest.id}/attempts/${latest.run_attempt}/jobs?per_page=100`
  );
  const jobs = attempt?.jobs || [];
  // The run itself names the pull request and target it tested (first step of ci-scope).
  // The same head can have a run for another target, which tested a different merge.
  const scopes = jobs.filter(job => job?.name === 'ci-scope');
  const testedThisPullRequest =
    scopes.length === 1 &&
    (scopes[0].steps || []).some(
      step =>
        step?.name === testedPullRequestStepName(pull.number, 'main') &&
        step.conclusion === 'success'
    );
  if (!testedThisPullRequest) return no('pull-request-run-not-bound');
  const summaries = jobs.filter(job => job?.name === 'ci-summary');
  if (summaries.length !== 1 || summaries[0].conclusion !== 'success') {
    return no('pull-request-summary-not-green');
  }

  return {
    reuse: true,
    reason: 'pull-request-run-reused',
    pullRequest: pull.number,
    runId: latest.id,
    runAttempt: latest.run_attempt,
    tree,
  };
};

const writeOutputs = (outputPath, scope, evidence = { reuse: false, reason: 'not-evaluated' }) => {
  const lines = [
    `docs_only=${scope.docsOnly ? 'true' : 'false'}`,
    `run_dicom=${scope.runDicom ? 'true' : 'false'}`,
    `run_perf=${scope.runPerf ? 'true' : 'false'}`,
    `run_accounts=${scope.runAccounts ? 'true' : 'false'}`,
    `run_extension=${scope.runExtension ? 'true' : 'false'}`,
    `run_cudyr=${scope.runCudyr ? 'true' : 'false'}`,
    `reason=${scope.reason}`,
    `reuse_pr_run=${evidence.reuse ? 'true' : 'false'}`,
    `reuse_reason=${evidence.reason}`,
    `reused_run=${evidence.reuse ? `pr-${evidence.pullRequest}/run-${evidence.runId}/attempt-${evidence.runAttempt}/tree-${evidence.tree}` : ''}`,
  ];
  if (outputPath) {
    fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
  }
  console.log(`[ci-scope] ${lines.join(' ')}`);
};

const main = async () => {
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  let scope;
  let evidence;

  if (eventName === 'push') {
    try {
      const { files, truncated } = await fetchPushCompareFiles({
        repository: process.env.GITHUB_REPOSITORY,
        before: process.env.PUSH_BEFORE,
        after: process.env.PUSH_AFTER,
        token: process.env.GITHUB_TOKEN,
      });
      scope = classifyCiScope({ eventName, changedFiles: files, truncated });
      if (!scope.docsOnly) {
        try {
          evidence = await findReusablePullRequestRun({
            repository: process.env.GITHUB_REPOSITORY,
            ref: process.env.GITHUB_REF,
            before: process.env.PUSH_BEFORE,
            sha: process.env.PUSH_AFTER,
            token: process.env.GITHUB_TOKEN,
            changedFiles: files,
            truncated,
          });
        } catch (error) {
          console.warn(
            `[ci-scope] Running main in full after evidence lookup error: ${error?.message || error}`
          );
          evidence = { reuse: false, reason: 'lookup-error' };
        }
      }
    } catch (error) {
      console.warn(
        `[ci-scope] Falling back to full CI scope after push compare lookup error: ${error?.message || error}`
      );
      scope = classifyCiScope({ eventName, changedFiles: [], truncated: true });
    }
  } else if (eventName !== 'pull_request') {
    scope = classifyCiScope({ eventName, changedFiles: [] });
  } else {
    try {
      const { files, truncated } = await fetchPullRequestFiles({
        repository: process.env.GITHUB_REPOSITORY,
        prNumber: process.env.PR_NUMBER,
        token: process.env.GITHUB_TOKEN,
      });
      scope = classifyCiScope({ eventName, changedFiles: files, truncated });
    } catch (error) {
      console.warn(
        `[ci-scope] Falling back to full CI scope after lookup error: ${error?.message || error}`
      );
      scope = classifyCiScope({ eventName, changedFiles: [], truncated: true });
    }
  }

  writeOutputs(process.env.GITHUB_OUTPUT, scope, evidence);
};

// Keep self-contained (no relative imports): ci-scope checks out only this file via sparse-checkout.
const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  await main();
}
