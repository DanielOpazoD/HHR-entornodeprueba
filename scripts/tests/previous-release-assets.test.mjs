import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import {
  MAX_RETIRED,
  mergeReleaseAssetRedirects,
  planReleaseAssets,
  resolveLiveDeployIdFromApi,
  syncReleaseAssetRedirectsFile,
} from '../link-previous-release-assets.mjs';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const C = 'cccccccccccccccccccccccc';
const now = Date.parse('2026-11-05T12:00:00.000Z');
const hoursAgo = hours => new Date(now - hours * 3_600_000).toISOString();
const plan = (live, ownFiles, currentDeployId = C) =>
  planReleaseAssets({ live, ownFiles, currentDeployId, siteName: 'testinghhr', now });
const rule = (file, deployId) =>
  `/assets/${file}  https://${deployId}--testinghhr.netlify.app/assets/${file}  200`;

describe('each release keeps recent release files reachable in one hop', () => {
  it('sends files the live release had and this one lacks straight to the live deploy', () => {
    const { manifest, rules } = plan({ deployId: B, assets: ['App-old.js', 'shared.js'] }, [
      'App-new.js',
      'shared.js',
      'App-new.js.br',
    ]);
    assert.deepEqual(rules, [rule('App-old.js', B)]);
    assert.deepEqual(manifest.assets, ['App-new.js', 'shared.js']);
    assert.deepEqual(manifest.retired, [
      { file: 'App-old.js', deployId: B, retiredAt: new Date(now).toISOString() },
    ]);
  });

  it('keeps older files pointing to the deploy that holds them, not to a chain', () => {
    const live = {
      deployId: B,
      assets: ['App-b.js'],
      retired: [{ file: 'App-a.js', deployId: A, retiredAt: hoursAgo(5) }],
    };
    assert.deepEqual(plan(live, ['App-c.js']).rules, [rule('App-b.js', B), rule('App-a.js', A)]);
  });

  it('drops files retired more than seven days ago and files this release has again', () => {
    const live = {
      deployId: B,
      assets: [],
      retired: [
        { file: 'expired.js', deployId: A, retiredAt: hoursAgo(24 * 7 + 1) },
        { file: 'back-again.js', deployId: A, retiredAt: hoursAgo(1) },
      ],
    };
    assert.deepEqual(plan(live, ['back-again.js']).rules, []);
  });

  it(`keeps at most ${MAX_RETIRED} retired files, newest first`, () => {
    const retired = Array.from({ length: MAX_RETIRED + 5 }, (_, i) => ({
      file: `chunk-${i}.js`,
      deployId: A,
      retiredAt: hoursAgo(i / 100),
    }));
    const { manifest } = plan({ deployId: B, assets: [], retired }, []);
    assert.equal(manifest.retired.length, MAX_RETIRED);
    assert.equal(manifest.retired[0].file, 'chunk-0.js');
  });

  for (const [label, live] of [
    ['an unreadable live list', null],
    ['a live list from this same deploy', { deployId: C, assets: ['App-old.js'] }],
    ['a live list without a valid deploy id', { deployId: 'evil.example.com', assets: ['x.js'] }],
    [
      'names that would inject rules',
      { deployId: B, assets: ['x.js  https://evil.example.com/ 200', '../index.html'] },
    ],
  ]) {
    it(`links nothing from ${label}`, () => {
      assert.deepEqual(plan(live, ['App-new.js']).rules, []);
    });
  }

  it('runs after the build in every Netlify deploy', () => {
    assert.match(
      readFileSync('netlify.toml', 'utf8'),
      /command = "npm ci && npm run build && node scripts\/link-previous-release-assets\.mjs"/
    );
  });

  it('supports CLI deploys with unknown next deployId using fallbackLiveDeployId', () => {
    const { manifest, rules } = planReleaseAssets({
      live: {
        deployId: null,
        assets: ['clinicalDayCarryover-old.js', 'Shared-Same.js'],
        retired: [{ file: 'older-chunk.js', deployId: A, retiredAt: hoursAgo(2) }],
      },
      ownFiles: ['clinicalDayCarryover-new.js', 'Shared-Same.js'],
      currentDeployId: null,
      siteName: 'testinghhr',
      now,
      fallbackLiveDeployId: B,
    });

    assert.equal(manifest.deployId, null);
    assert.deepEqual(rules, [rule('clinicalDayCarryover-old.js', B), rule('older-chunk.js', A)]);
  });

  it('writes an unforced exact-case splat fallback when bootstrapping without a live manifest', () => {
    const { manifest, rules } = planReleaseAssets({
      live: null,
      ownFiles: ['App-new.js'],
      currentDeployId: null,
      siteName: 'testinghhr',
      now,
      fallbackLiveDeployId: B,
    });

    assert.deepEqual(manifest.assets, ['App-new.js']);
    assert.deepEqual(rules, [`/assets/*  https://${B}--testinghhr.netlify.app/assets/:splat  200`]);
  });

  it('merges release-asset redirects idempotently without duplicating rules or removing custom ones', () => {
    const custom = '/custom  /target  301\n';
    const first = mergeReleaseAssetRedirects(custom, [rule('App-old.js', B)]);
    const second = mergeReleaseAssetRedirects(first, [rule('App-newer.js', C)]);
    assert.match(second, /^\/custom  \/target  301/m);
    assert.doesNotMatch(second, /App-old\.js/);
    assert.match(second, /App-newer\.js/);
    assert.equal(second.match(/# BEGIN hhr-release-assets/g)?.length, 1);
  });

  it('removes a redirects file on disk when removing managed rules leaves nothing behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hhr-redirects-'));
    const redirectsPath = join(dir, '_redirects');
    try {
      syncReleaseAssetRedirectsFile(redirectsPath, [rule('App-old.js', B)]);
      assert.equal(existsSync(redirectsPath), true);
      syncReleaseAssetRedirectsFile(redirectsPath, []);
      assert.equal(existsSync(redirectsPath), false);

      writeFileSync(redirectsPath, '/custom  /target  301\n');
      syncReleaseAssetRedirectsFile(redirectsPath, [rule('App-old.js', B)]);
      syncReleaseAssetRedirectsFile(redirectsPath, []);
      assert.equal(readFileSync(redirectsPath, 'utf8'), '/custom  /target  301\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('resolves published_deploy.id from Netlify REST API for CI builds after CLI releases', async () => {
    const id = await resolveLiveDeployIdFromApi({
      siteId: 'site-123',
      authToken: 'token-abc',
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://api.netlify.com/api/v1/sites/site-123');
        assert.equal(init.headers.Authorization, 'Bearer token-abc');
        return new Response(JSON.stringify({ published_deploy: { id: B } }), { status: 200 });
      },
    });
    assert.equal(id, B);
  });
});
