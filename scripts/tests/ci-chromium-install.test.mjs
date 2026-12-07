import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';

const script = path.resolve('.github/actions/setup-ci-chromium/install-chromium.sh');
const roots = [];

test.afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

// apt names a package file name_version_arch.deb and writes the epoch colon as %3a.
const currentDeb = 'libfake_1%3a2_amd64.deb';

/**
 * Runs the install script against a fake `npx` that fails its first `failures` calls. Like apt,
 * the fake reuses the current `libfake` file when it is already in the archives and downloads it
 * otherwise. The fake `dpkg-query` reports `installed` (by default `libfake` 1:2 installed and
 * `libgone` removed).
 */
const runInstall = (
  failures,
  {
    cachedDebs = [],
    debCacheExists = true,
    installed = ['ii |libfake_1:2_amd64.deb', 'rc |libgone_1_amd64.deb'],
    cachedChromiumBinary = false,
    dpkgExitCode = 0,
    dpkgAuditOutput = '',
  } = {}
) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-chromium-install-'));
  roots.push(root);
  const bin = path.join(root, 'bin');
  const sources = path.join(root, 'sources.list.d');
  const disabled = path.join(root, 'disabled');
  const archives = path.join(root, 'archives');
  const debCache = path.join(root, 'deb-cache');
  const browsersDir = path.join(root, 'ms-playwright');
  const aptConf = path.join(root, 'apt.conf.d');
  fs.mkdirSync(aptConf);
  fs.mkdirSync(bin);
  fs.mkdirSync(sources);
  if (debCacheExists) fs.mkdirSync(debCache);
  for (const deb of cachedDebs) fs.writeFileSync(path.join(debCache, deb), 'deb');
  if (cachedChromiumBinary) {
    const chromeDir = path.join(browsersDir, 'chromium-1234', 'chrome-linux');
    fs.mkdirSync(chromeDir, { recursive: true });
    fs.writeFileSync(path.join(chromeDir, 'chrome'), '#!/usr/bin/env bash\nexit 0\n', {
      mode: 0o755,
    });
  }
  fs.writeFileSync(
    path.join(sources, 'ubuntu.sources'),
    'Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble\n'
  );
  fs.writeFileSync(
    path.join(sources, 'microsoft-prod.list'),
    'deb [arch=amd64] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n'
  );
  const calls = path.join(root, 'calls');
  const dpkgCalls = path.join(root, 'dpkg-calls');
  const aptGetCalls = path.join(root, 'apt-get-calls');
  const downloads = path.join(root, 'downloads');
  const githubOutput = path.join(root, 'github-output');
  fs.writeFileSync(
    path.join(bin, 'npx'),
    [
      '#!/usr/bin/env bash',
      `echo "$*" >> "${calls}"`,
      `mkdir -p "${archives}"`,
      `if [ -f "${archives}/${currentDeb}" ]; then echo reused >> "${downloads}"; else echo deb > "${archives}/${currentDeb}"; echo downloaded >> "${downloads}"; fi`,
      `[ "$(wc -l < "${calls}")" -gt ${failures} ]`,
      '',
    ].join('\n'),
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'dpkg'),
    [
      '#!/usr/bin/env bash',
      `echo "$*" >> "${dpkgCalls}"`,
      'if [ "$1" = "--audit" ]; then',
      dpkgAuditOutput ? `  echo '${dpkgAuditOutput}'` : '  :',
      '  exit 0',
      'fi',
      'if [ "$1" = "--configure" ]; then',
      '  exit 0',
      'fi',
      `exit ${dpkgExitCode}`,
      '',
    ].join('\n'),
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'apt-get'),
    ['#!/usr/bin/env bash', `echo "$*" >> "${aptGetCalls}"`, 'exit 0', ''].join('\n'),
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'dpkg-query'),
    ['#!/usr/bin/env bash', ...installed.map(line => `echo '${line}'`), ''].join('\n'),
    { mode: 0o755 }
  );
  const result = spawnSync('bash', [script], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      APT_SOURCES_DIR: sources,
      APT_DISABLED_SOURCES_DIR: disabled,
      APT_ARCHIVES_DIR: archives,
      APT_CONF_DIR: aptConf,
      CHROMIUM_DEB_CACHE: debCache,
      PLAYWRIGHT_BROWSERS_PATH: browsersDir,
      CI_SUDO: '',
      GITHUB_OUTPUT: githubOutput,
    },
  });
  return {
    aptStallLimit: fs.readFileSync(path.join(aptConf, '99hhr-ci-stall-limit'), 'utf8'),
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    calls: fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [],
    dpkgCalls: fs.existsSync(dpkgCalls)
      ? fs.readFileSync(dpkgCalls, 'utf8').trim().split('\n')
      : [],
    aptGetCalls: fs.existsSync(aptGetCalls)
      ? fs.readFileSync(aptGetCalls, 'utf8').trim().split('\n')
      : [],
    remaining: fs.readdirSync(sources).sort(),
    disabled: fs.existsSync(disabled) ? fs.readdirSync(disabled).sort() : [],
    downloads: fs.existsSync(downloads)
      ? fs.readFileSync(downloads, 'utf8').trim().split('\n')
      : [],
    cachedAfter: fs.readdirSync(debCache).sort(),
    stepOutput: fs.existsSync(githubOutput) ? fs.readFileSync(githubOutput, 'utf8') : '',
  };
};

test('installs once and leaves apt sources alone when the first attempt succeeds', () => {
  const result = runInstall(0);
  assert.equal(result.status, 0);
  assert.deepEqual(result.calls, ['playwright install --with-deps chromium']);
  assert.deepEqual(result.remaining, ['microsoft-prod.list', 'ubuntu.sources']);
  assert.deepEqual(result.disabled, []);
});

test('limits how long apt waits on a mirror that stops answering', () => {
  const { aptStallLimit, status } = runInstall(0);
  assert.equal(status, 0);
  assert.match(aptStallLimit, /Acquire::https::Timeout "30";/);
  assert.match(aptStallLimit, /Acquire::http::Timeout "30";/);
});

test('retries once with only the Ubuntu archive when a third-party repository breaks apt', () => {
  const result = runInstall(1);
  assert.equal(result.status, 0);
  assert.equal(result.calls.length, 2);
  assert.deepEqual(result.remaining, ['ubuntu.sources']);
  assert.deepEqual(result.disabled, ['microsoft-prod.list']);
  assert.match(result.output, /::warning::Chromium install failed/);
});

test('fails after the single retry instead of looping', () => {
  const result = runInstall(2);
  assert.notEqual(result.status, 0);
  assert.equal(result.calls.length, 2);
});

test('keeps the downloaded packages so the next run installs them from disk', () => {
  const first = runInstall(0);
  assert.deepEqual(first.downloads, ['downloaded']);
  assert.deepEqual(first.cachedAfter, [currentDeb]);

  const next = runInstall(0, { cachedDebs: [currentDeb] });
  assert.deepEqual(next.downloads, ['reused']);
  assert.match(next.output, /Reusing 1 cached Chromium dependency packages\./);
});

test('keeps exactly the package versions apt installed, so a newer Ubuntu package is cached once', () => {
  const stale = runInstall(0, {
    cachedDebs: ['libfake_1%3a1_amd64.deb', 'libgone_1_amd64.deb', 'libnever_1_all.deb'],
  });
  assert.deepEqual(stale.downloads, ['downloaded']);
  assert.deepEqual(stale.cachedAfter, [currentDeb]);

  const next = runInstall(0, { cachedDebs: stale.cachedAfter });
  assert.deepEqual(next.downloads, ['reused']);
  assert.deepEqual(next.cachedAfter, [currentDeb]);
});

test('fingerprints the installed package set for the cache key', () => {
  const fingerprint = stepOutput => /^debs=(\d+)$/m.exec(stepOutput)?.[1];
  const installed = runInstall(0).stepOutput;
  assert.ok(fingerprint(installed) !== undefined);
  // Same set, same entry: the action does not save the cache again.
  assert.equal(
    fingerprint(runInstall(0, { cachedDebs: [currentDeb, 'libgone_1_amd64.deb'] }).stepOutput),
    fingerprint(installed)
  );
  // A package apt added is a different set and gets its own entry.
  const grown = runInstall(0, {
    cachedDebs: ['libextra_3_all.deb'],
    installed: ['ii |libfake_1:2_amd64.deb', 'ii |libextra_3_all.deb'],
  });
  assert.deepEqual(grown.cachedAfter, ['libextra_3_all.deb', currentDeb]);
  assert.ok(fingerprint(grown.stepOutput) !== undefined);
  assert.notEqual(fingerprint(grown.stepOutput), fingerprint(installed));
});

test('installs on a cache miss, before the package folder exists', () => {
  const result = runInstall(0, { debCacheExists: false });
  assert.equal(result.status, 0);
  assert.deepEqual(result.calls, ['playwright install --with-deps chromium']);
  assert.deepEqual(result.cachedAfter, [currentDeb]);
});

test('installs cached debs offline via dpkg without calling apt-get when browser and debs are cached', () => {
  const baseline = runInstall(0);
  const offline = runInstall(0, {
    cachedDebs: [currentDeb],
    cachedChromiumBinary: true,
  });

  assert.equal(offline.status, 0);
  assert.deepEqual(offline.calls, []);
  assert.match(offline.dpkgCalls[0], /-i --auto-deconfigure --skip-same-version/);
  assert.equal(offline.dpkgCalls[1], '--audit');
  assert.deepEqual(offline.aptGetCalls, []);
  assert.match(offline.output, /offline \(skipped apt-get update\)/);
  assert.equal(offline.stepOutput, baseline.stepOutput);
});

test('falls back to playwright apt-get install when offline cached dpkg install fails', () => {
  const result = runInstall(0, {
    cachedDebs: [currentDeb],
    cachedChromiumBinary: true,
    dpkgExitCode: 1,
  });

  assert.equal(result.status, 0);
  assert.match(result.output, /Offline cached Chromium dependency install failed/);
  assert.deepEqual(result.aptGetCalls, []);
  assert.deepEqual(result.calls, ['playwright install --with-deps chromium']);
  assert.deepEqual(result.downloads, ['reused']);
});

test('repairs interrupted dpkg state via apt-get -f install before falling back to playwright', () => {
  const result = runInstall(0, {
    cachedDebs: [currentDeb],
    cachedChromiumBinary: true,
    dpkgExitCode: 1,
    dpkgAuditOutput: 'libasound2t64 unpacked but not configured',
  });

  assert.equal(result.status, 0);
  assert.match(result.output, /Repairing interrupted dpkg state/);
  assert.ok(result.dpkgCalls.includes('--configure -a'));
  assert.deepEqual(result.aptGetCalls, ['update -qq', '-y -f install']);
  assert.deepEqual(result.calls, ['playwright install --with-deps chromium']);
  assert.deepEqual(result.downloads, ['reused']);
});
