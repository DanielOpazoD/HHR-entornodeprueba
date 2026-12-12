import type { Page } from '@playwright/test';

export const networkProfile = process.env.CENSUS_PERF_NETWORK_PROFILE ?? 'none';

// Profile shared by the isolated build and the authenticated emulator measurement.
export async function applyNetworkProfile(page: Page) {
  if (networkProfile === 'none') return;
  if (networkProfile !== 'rapa-nui') throw new Error('Unknown CENSUS_PERF_NETWORK_PROFILE');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: (10 * 1024 * 1024) / 8,
    uploadThroughput: (2 * 1024 * 1024) / 8,
  });
  return cdp;
}
