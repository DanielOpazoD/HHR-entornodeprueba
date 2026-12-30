#!/usr/bin/env node

/**
 * Keeps the files of recent releases reachable after publishing a new one.
 *
 * A tab opened before a release keeps running the old code. When it then loads a part it has not
 * opened yet (a lazy chunk or worker), that hashed file no longer exists in the new deploy and the
 * SPA fallback answers with index.html, so the part fails (measured 2026-11-01 to 11-04: four times,
 * all during night release rounds).
 *
 * Each release publishes release-assets.json: its own /assets files and the older files it still
 * covers, each with the deploy that holds it. The next build reads the live list and writes one
 * unforced rewrite per retired file straight to that deploy's permanent address. Netlify follows
 * a single internal rewrite hop, so every rule targets the deploy that has the file, never a chain.
 * Unforced rules apply only when the file is missing from the new deploy. Retired files are kept
 * for seven days, up to MAX_RETIRED entries (Netlify advises fewer than 10,000 rules).
 *
 * Runs automatically in Netlify CI builds (`NETLIFY=true`) and also supports manual CLI deploys via
 * `--cli` (resolving site metadata and `published_deploy.id` via Netlify CLI or REST API, with a
 * one-deploy unforced `:splat` fallback when bootstrapping from a deploy without release-assets.json).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const DEPLOY_ID = /^[0-9a-f]{24}$/;
const SITE_NAME = /^[a-z0-9-]+$/;
const ASSET_FILE = /^[A-Za-z0-9._-]+$/;
const KEEP_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_RETIRED = 4000;
const MANIFEST = 'release-assets.json';
const REDIRECTS_BEGIN = '# BEGIN hhr-release-assets';
const REDIRECTS_END = '# END hhr-release-assets';

const isTrustedFile = file =>
  typeof file === 'string' && ASSET_FILE.test(file) && !/\.(?:br|gz)$/.test(file);

/** Next release list and its rewrites, from the live list and this build's own files. */
export const planReleaseAssets = ({
  live,
  ownFiles,
  currentDeployId,
  siteName,
  now,
  fallbackLiveDeployId = null,
}) => {
  const own = [...new Set(ownFiles.filter(isTrustedFile))].sort();
  const ownSet = new Set(own);
  const retired = new Map();
  const keep = (file, deployId, retiredAt) => {
    if (!isTrustedFile(file) || ownSet.has(file) || !DEPLOY_ID.test(String(deployId))) return;
    const age = now - Date.parse(retiredAt);
    if (!(age >= 0 && age <= KEEP_MS)) return;
    const known = retired.get(file);
    if (!known || known.retiredAt < retiredAt) retired.set(file, { file, deployId, retiredAt });
  };

  const normalizedCurrentDeployId = DEPLOY_ID.test(String(currentDeployId ?? ''))
    ? String(currentDeployId)
    : null;
  const hasExplicitInvalidLiveDeployId =
    live != null &&
    live.deployId != null &&
    live.deployId !== '' &&
    !DEPLOY_ID.test(String(live.deployId));
  const resolvedLiveDeployId = hasExplicitInvalidLiveDeployId
    ? null
    : DEPLOY_ID.test(String(live?.deployId ?? ''))
      ? String(live.deployId)
      : DEPLOY_ID.test(String(fallbackLiveDeployId ?? ''))
        ? String(fallbackLiveDeployId)
        : null;

  if (live && !hasExplicitInvalidLiveDeployId) {
    const isSameDeploy = Boolean(
      resolvedLiveDeployId &&
      normalizedCurrentDeployId &&
      resolvedLiveDeployId === normalizedCurrentDeployId
    );
    if (!isSameDeploy) {
      for (const entry of Array.isArray(live.retired) ? live.retired : []) {
        keep(entry?.file, entry?.deployId, String(entry?.retiredAt));
      }
      if (resolvedLiveDeployId) {
        const retiredNow = new Date(now).toISOString();
        for (const file of Array.isArray(live.assets) ? live.assets : []) {
          keep(file, resolvedLiveDeployId, retiredNow);
        }
      }
    }
  }

  const kept = [...retired.values()]
    .sort((a, b) => b.retiredAt.localeCompare(a.retiredAt) || a.file.localeCompare(b.file))
    .slice(0, MAX_RETIRED);
  const rules = SITE_NAME.test(String(siteName))
    ? kept.map(
        ({ file, deployId }) =>
          `/assets/${file}  https://${deployId}--${siteName}.netlify.app/assets/${file}  200`
      )
    : [];

  // One-deploy bootstrap fallback when the live deploy predates release-assets.json:
  // Netlify _redirects matching is case-sensitive while listSiteFiles normalizes paths to
  // lowercase, so an unforced `:splat` rule preserves exact case for missing assets in 1 hop.
  if (
    !live &&
    rules.length === 0 &&
    SITE_NAME.test(String(siteName)) &&
    DEPLOY_ID.test(String(fallbackLiveDeployId ?? '')) &&
    fallbackLiveDeployId !== normalizedCurrentDeployId
  ) {
    rules.push(
      `/assets/*  https://${fallbackLiveDeployId}--${siteName}.netlify.app/assets/:splat  200`
    );
  }

  return {
    manifest: { deployId: normalizedCurrentDeployId, assets: own, retired: kept },
    rules,
  };
};

/** Idempotently replaces the managed release-assets block inside `_redirects`. */
export const mergeReleaseAssetRedirects = (existingContent, rules) => {
  const escapedBegin = REDIRECTS_BEGIN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const escapedEnd = REDIRECTS_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const stripped = String(existingContent || '')
    .replace(new RegExp(`(?:^|\\n)${escapedBegin}[\\s\\S]*?${escapedEnd}\\n?`, 'g'), '\n')
    .trimEnd();
  if (!rules.length) {
    return stripped ? `${stripped}\n` : '';
  }
  const block = [REDIRECTS_BEGIN, ...rules, REDIRECTS_END].join('\n');
  return stripped ? `${stripped}\n\n${block}\n` : `${block}\n`;
};

/** Writes or removes `_redirects` so removed managed rules never linger on disk. */
export const syncReleaseAssetRedirectsFile = (redirectsPath, rules) => {
  const existing = fs.existsSync(redirectsPath) ? fs.readFileSync(redirectsPath, 'utf8') : '';
  const merged = mergeReleaseAssetRedirects(existing, rules);
  if (merged) {
    fs.writeFileSync(redirectsPath, merged);
  } else if (fs.existsSync(redirectsPath)) {
    fs.rmSync(redirectsPath);
  }
};

/** Resolves `published_deploy.id` from Netlify REST API when a live manifest lacks `deployId`. */
export const resolveLiveDeployIdFromApi = async ({ siteId, authToken, fetchImpl = fetch }) => {
  if (!siteId || !authToken) return null;
  const response = await fetchImpl(
    `https://api.netlify.com/api/v1/sites/${encodeURIComponent(siteId)}`,
    {
      headers: { Authorization: `Bearer ${authToken}` },
      signal: AbortSignal.timeout(15_000),
    }
  );
  if (!response.ok) {
    throw new Error(`Netlify site API answered HTTP ${response.status}`);
  }
  const site = await response.json();
  const id = String(site?.published_deploy?.id ?? '');
  return DEPLOY_ID.test(id) ? id : null;
};

const readLiveManifest = async siteUrl => {
  const response = await fetch(`${siteUrl.replace(/\/+$/, '')}/${MANIFEST}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${MANIFEST} answered HTTP ${response.status}`);
  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    throw new Error(`${MANIFEST} answered non-JSON content-type (${contentType || 'unknown'})`);
  }
  return response.json();
};

const readLinkedSiteId = () => {
  if (process.env.NETLIFY_SITE_ID) return process.env.NETLIFY_SITE_ID.trim();
  if (process.env.SITE_ID) return process.env.SITE_ID.trim();
  const statePath = path.resolve('.netlify/state.json');
  if (!fs.existsSync(statePath)) return '';
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return typeof parsed?.siteId === 'string' ? parsed.siteId.trim() : '';
  } catch {
    return '';
  }
};

const runNetlifyApi = (method, payload) => {
  const stdout = execFileSync('netlify', ['api', method, '--data', JSON.stringify(payload)], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return JSON.parse(stdout);
};

const resolveCliContext = () => {
  const siteId = readLinkedSiteId();
  let siteUrl = process.env.URL || process.env.NETLIFY_SITE_URL || '';
  let siteName = process.env.SITE_NAME || process.env.NETLIFY_SITE_NAME || '';
  let liveDeployId = process.env.LIVE_DEPLOY_ID || '';

  if (siteId && (!siteUrl || !siteName || !DEPLOY_ID.test(liveDeployId))) {
    const site = runNetlifyApi('getSite', { site_id: siteId });
    siteUrl = siteUrl || site?.ssl_url || site?.url || '';
    siteName = siteName || site?.name || '';
    liveDeployId = liveDeployId || site?.published_deploy?.id || '';
  }

  return { siteId, siteUrl, siteName, liveDeployId };
};

const main = async () => {
  const cliMode =
    process.argv.includes('--cli') || process.env.LINK_RELEASE_ASSETS_FROM_LIVE === '1';
  const { NETLIFY, URL: envSiteUrl, DEPLOY_ID: envDeployId, SITE_NAME: envSiteName } = process.env;

  let siteId = readLinkedSiteId();
  let siteUrl = envSiteUrl || '';
  let siteName = envSiteName || '';
  let currentDeployId = envDeployId || '';
  let liveDeployId = process.env.LIVE_DEPLOY_ID || '';

  if (cliMode) {
    const cli = resolveCliContext();
    siteId = cli.siteId;
    siteUrl = cli.siteUrl;
    siteName = cli.siteName;
    liveDeployId = cli.liveDeployId;
    currentDeployId = DEPLOY_ID.test(currentDeployId) ? currentDeployId : '';
    if (!siteUrl || !SITE_NAME.test(siteName)) {
      throw new Error(
        '[release-assets] CLI mode requires NETLIFY_SITE_ID (or .netlify/state.json) or URL + SITE_NAME.'
      );
    }
  } else if (NETLIFY !== 'true' || !siteUrl || !DEPLOY_ID.test(currentDeployId)) {
    console.log('[release-assets] Not a Netlify build; nothing to link.');
    return;
  }

  let live = null;
  try {
    live = await readLiveManifest(siteUrl);
  } catch (error) {
    console.warn(`[release-assets] Live list not read (${error.message}); starting a new one.`);
  }

  // When the live release came from a manual CLI deploy (`deployId: null`) or lacks a manifest,
  // resolve `published_deploy.id` via Netlify REST API in CI builds if credentials are configured.
  if (!DEPLOY_ID.test(String(live?.deployId ?? '')) && !DEPLOY_ID.test(liveDeployId)) {
    const authToken = process.env.NETLIFY_AUTH_TOKEN || '';
    if (siteId && authToken) {
      try {
        liveDeployId = (await resolveLiveDeployIdFromApi({ siteId, authToken })) || '';
      } catch (error) {
        console.warn(`[release-assets] Live deploy ID not resolved via API (${error.message}).`);
      }
    }
  }

  if (
    live &&
    !DEPLOY_ID.test(String(live.deployId ?? '')) &&
    !DEPLOY_ID.test(liveDeployId) &&
    Array.isArray(live.assets) &&
    live.assets.length > 0
  ) {
    console.warn(
      '[release-assets] Live manifest has no deployId and no LIVE_DEPLOY_ID/NETLIFY_AUTH_TOKEN; previous CLI deploy assets cannot be linked in this CI build.'
    );
  }

  const { manifest, rules } = planReleaseAssets({
    live,
    ownFiles: fs.readdirSync('dist/assets'),
    currentDeployId: currentDeployId || null,
    siteName,
    now: Date.now(),
    fallbackLiveDeployId: liveDeployId || null,
  });

  fs.writeFileSync(`dist/${MANIFEST}`, `${JSON.stringify(manifest)}\n`);
  syncReleaseAssetRedirectsFile('dist/_redirects', rules);
  console.log(
    `[release-assets] ${manifest.assets.length} own files; ${rules.length} rewrite rule(s) written.`
  );
};

if (import.meta.url === `file://${process.argv[1]}`) await main();
