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
  /^scripts\/run-preview-smoke-lane\.mjs$/,
  /^(?:vite\.config\.ts|playwright\.preview\.config\.ts|netlify\.toml|package\.json|package-lock\.json)$/,
  /^\.github\/(?:workflows\/ci-cd\.yml|actions\/setup-ci-)/,
];

const PERF_TRIGGER_PATTERNS = [
  /^(?:index\.html|vite\.config\.ts|package\.json|package-lock\.json|playwright\.census-performance\.config\.ts)$/,
  /^src\/(?:index\.tsx|App\.tsx|app-shell\/|context\/|features\/census\/|services\/storage\/|services\/repositories\/|services\/firebase-runtime\/)/,
  /^scripts\/(?:config\/(?:bundle-budget\.json|chunkingPolicy|pwaPrecacheGraph|onlineOnlyAssets)|census-startup-performance)/,
  /^e2e\/census-(?:startup|interaction)\.measurement\.ts$/,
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

  if (eventName === 'push') {
    if (truncated || normalized.length === 0) {
      return {
        docsOnly: false,
        runDicom: true,
        runPerf: true,
        reason: truncated ? 'push-files-truncated' : 'push-files-unavailable',
      };
    }
    const nonClinical = classifyNonClinicalOnly(normalized, 'push');
    if (nonClinical) {
      return nonClinical;
    }
    const runDicom = normalized.some(file =>
      DICOM_TRIGGER_PATTERNS.some(pattern => pattern.test(file))
    );
    const runPerf = normalized.some(triggersPerf);
    return {
      docsOnly: false,
      runDicom,
      runPerf,
      reason: 'scoped-push',
    };
  }

  if (eventName !== 'pull_request') {
    return {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
      reason: `event:${eventName || 'unknown'}`,
    };
  }

  if (truncated || normalized.length === 0) {
    return {
      docsOnly: false,
      runDicom: true,
      runPerf: true,
      reason: truncated ? 'pr-files-truncated' : 'pr-files-unavailable',
    };
  }

  const nonClinical = classifyNonClinicalOnly(normalized, 'pr');
  if (nonClinical) {
    return nonClinical;
  }

  const runDicom = normalized.some(file =>
    DICOM_TRIGGER_PATTERNS.some(pattern => pattern.test(file))
  );
  const runPerf = normalized.some(triggersPerf);

  return {
    docsOnly: false,
    runDicom,
    runPerf,
    reason: 'scoped-pr',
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

const writeOutputs = (outputPath, scope) => {
  const lines = [
    `docs_only=${scope.docsOnly ? 'true' : 'false'}`,
    `run_dicom=${scope.runDicom ? 'true' : 'false'}`,
    `run_perf=${scope.runPerf ? 'true' : 'false'}`,
    `reason=${scope.reason}`,
  ];
  if (outputPath) {
    fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
  }
  console.log(`[ci-scope] ${lines.join(' ')}`);
};

const main = async () => {
  const eventName = process.env.GITHUB_EVENT_NAME || '';
  let scope;

  if (eventName === 'push') {
    try {
      const { files, truncated } = await fetchPushCompareFiles({
        repository: process.env.GITHUB_REPOSITORY,
        before: process.env.PUSH_BEFORE,
        after: process.env.PUSH_AFTER,
        token: process.env.GITHUB_TOKEN,
      });
      scope = classifyCiScope({ eventName, changedFiles: files, truncated });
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

  writeOutputs(process.env.GITHUB_OUTPUT, scope);
};

// Keep self-contained (no relative imports): ci-scope checks out only this file via sparse-checkout.
const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invokedDirectly) {
  await main();
}
