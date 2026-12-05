import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

describe('Firebase Functions cold-start boundary', () => {
  it('keeps optional Drive and PDF runtimes out of the auth callable startup graph', () => {
    const root = process.cwd();
    const probe = [
      "require('./functions/index.js');",
      "const loaded = Object.keys(require.cache).map(file => file.replaceAll('\\\\', '/'));",
      'process.stdout.write(JSON.stringify({',
      "  googleapis: loaded.some(file => file.includes('/googleapis/')) ,",
      "  pdfLib: loaded.some(file => file.includes('/pdf-lib/'))",
      '}));',
    ].join('\n');

    const output = execFileSync(process.execPath, ['-e', probe], {
      cwd: path.resolve(root),
      encoding: 'utf8',
    });

    expect(JSON.parse(output)).toEqual({
      googleapis: false,
      pdfLib: false,
    });
  });
});

it('discovers the Gen 2 Santiago history schedule with the real Firebase SDK', () => {
  const probe = `
    const f = require('./functions/index.js').pruneDailyRecordHistorySantiago;
    process.stdout.write(JSON.stringify({ endpoint: f.__endpoint }));
  `;
  const output = execFileSync(process.execPath, ['-e', probe], {
    cwd: process.cwd(),
    encoding: 'utf8',
    env: { ...process.env, GCLOUD_PROJECT: 'demo-history-prune' },
  });
  const { endpoint } = JSON.parse(output);
  expect(endpoint.platform).toBe('gcfv2');
  expect(endpoint.region).toEqual(['southamerica-west1']);
  expect(endpoint.serviceAccountEmail).toBe('demo-history-prune@appspot.gserviceaccount.com');
  expect(endpoint.availableMemoryMb).toBe(512);
  expect(endpoint.timeoutSeconds).toBe(540);
  expect(endpoint.scheduleTrigger).toMatchObject({
    schedule: '30 4 * * *',
    timeZone: 'Pacific/Easter',
  });
});
