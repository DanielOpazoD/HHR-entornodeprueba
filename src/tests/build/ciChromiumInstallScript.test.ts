// @vitest-environment node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';

const script = path.resolve('.github/actions/setup-ci-chromium/install-chromium.sh');
const roots: string[] = [];

afterEach(() => {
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
  failures: number,
  {
    cachedDebs = [] as string[],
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

it('installs once and leaves apt sources alone when the first attempt succeeds', () => {
  const result = runInstall(0);
  expect(result.status).toBe(0);
  expect(result.calls).toEqual(['playwright install --with-deps chromium']);
  expect(result.remaining).toEqual(['microsoft-prod.list', 'ubuntu.sources']);
  expect(result.disabled).toEqual([]);
});

it('limits how long apt waits on a mirror that stops answering', () => {
  const { aptStallLimit, status } = runInstall(0);
  expect(status).toBe(0);
  expect(aptStallLimit).toContain('Acquire::https::Timeout "30";');
  expect(aptStallLimit).toContain('Acquire::http::Timeout "30";');
});

it('retries once with only the Ubuntu archive when a third-party repository breaks apt', () => {
  const result = runInstall(1);
  expect(result.status).toBe(0);
  expect(result.calls).toHaveLength(2);
  expect(result.remaining).toEqual(['ubuntu.sources']);
  expect(result.disabled).toEqual(['microsoft-prod.list']);
  expect(result.output).toContain('::warning::Chromium install failed');
});

it('fails after the single retry instead of looping', () => {
  const result = runInstall(2);
  expect(result.status).not.toBe(0);
  expect(result.calls).toHaveLength(2);
});

it('keeps the downloaded packages so the next run installs them from disk', () => {
  const first = runInstall(0);
  expect(first.downloads).toEqual(['downloaded']);
  expect(first.cachedAfter).toEqual([currentDeb]);

  const next = runInstall(0, { cachedDebs: [currentDeb] });
  expect(next.downloads).toEqual(['reused']);
  expect(next.output).toContain('Reusing 1 cached Chromium dependency packages.');
});

it('keeps exactly the package versions apt installed, so a newer Ubuntu package is cached once', () => {
  const stale = runInstall(0, {
    cachedDebs: ['libfake_1%3a1_amd64.deb', 'libgone_1_amd64.deb', 'libnever_1_all.deb'],
  });
  expect(stale.downloads).toEqual(['downloaded']);
  expect(stale.cachedAfter).toEqual([currentDeb]);

  const next = runInstall(0, { cachedDebs: stale.cachedAfter });
  expect(next.downloads).toEqual(['reused']);
  expect(next.cachedAfter).toEqual([currentDeb]);
});

it('fingerprints the installed package set for the cache key', () => {
  const fingerprint = (stepOutput: string) => /^debs=(\d+)$/m.exec(stepOutput)?.[1];
  const installed = runInstall(0).stepOutput;
  expect(fingerprint(installed)).toBeDefined();
  // Same set, same entry: the action does not save the cache again.
  expect(
    fingerprint(runInstall(0, { cachedDebs: [currentDeb, 'libgone_1_amd64.deb'] }).stepOutput)
  ).toBe(fingerprint(installed));
  // A package apt added is a different set and gets its own entry.
  const grown = runInstall(0, {
    cachedDebs: ['libextra_3_all.deb'],
    installed: ['ii |libfake_1:2_amd64.deb', 'ii |libextra_3_all.deb'],
  });
  expect(grown.cachedAfter).toEqual(['libextra_3_all.deb', currentDeb]);
  expect(fingerprint(grown.stepOutput)).toBeDefined();
  expect(fingerprint(grown.stepOutput)).not.toBe(fingerprint(installed));
});

it('installs on a cache miss, before the package folder exists', () => {
  const result = runInstall(0, { debCacheExists: false });
  expect(result.status).toBe(0);
  expect(result.calls).toEqual(['playwright install --with-deps chromium']);
  expect(result.cachedAfter).toEqual([currentDeb]);
});

it('installs cached debs offline via dpkg without calling apt-get when browser and debs are cached', () => {
  const baseline = runInstall(0);
  const offline = runInstall(0, {
    cachedDebs: [currentDeb],
    cachedChromiumBinary: true,
  });

  expect(offline.status).toBe(0);
  expect(offline.calls).toEqual([]);
  expect(offline.dpkgCalls[0]).toContain('-i --auto-deconfigure --skip-same-version');
  expect(offline.dpkgCalls[1]).toBe('--audit');
  expect(offline.aptGetCalls).toEqual([]);
  expect(offline.output).toContain('offline (skipped apt-get update)');
  expect(offline.stepOutput).toBe(baseline.stepOutput);
});

it('falls back to playwright apt-get install when offline cached dpkg install fails', () => {
  const result = runInstall(0, {
    cachedDebs: [currentDeb],
    cachedChromiumBinary: true,
    dpkgExitCode: 1,
  });

  expect(result.status).toBe(0);
  expect(result.output).toContain('Offline cached Chromium dependency install failed');
  expect(result.aptGetCalls).toEqual([]);
  expect(result.calls).toEqual(['playwright install --with-deps chromium']);
  expect(result.downloads).toEqual(['reused']);
});

it('repairs interrupted dpkg state via apt-get -f install before falling back to playwright', () => {
  const result = runInstall(0, {
    cachedDebs: [currentDeb],
    cachedChromiumBinary: true,
    dpkgExitCode: 1,
    dpkgAuditOutput: 'libasound2t64 unpacked but not configured',
  });

  expect(result.status).toBe(0);
  expect(result.output).toContain('Repairing interrupted dpkg state');
  expect(result.dpkgCalls).toContain('--configure -a');
  expect(result.aptGetCalls).toEqual(['update -qq', '-y -f install']);
  expect(result.calls).toEqual(['playwright install --with-deps chromium']);
  expect(result.downloads).toEqual(['reused']);
});
