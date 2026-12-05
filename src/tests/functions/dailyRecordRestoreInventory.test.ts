// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
describe('daily record restore deployed inventory', () => {
  it('exports both Santiago Gen 2 1GB callables, omits retired Gen 1 twins, and verifies them on deploy', () => {
    const output = execFileSync(
      process.execPath,
      [
        '-e',
        `
      const all = require('./functions');
      for (const retired of ['previewDailyRecordRestore', 'restoreDailyRecord']) {
        if (all[retired]) throw new Error('Retired Gen 1 callable still exported: ' + retired);
      }
      for (const name of ['previewDailyRecordRestoreSantiago', 'restoreDailyRecordSantiago']) {
        const f = all[name];
        if (!f) throw new Error('Missing callable ' + name);
        console.log(JSON.stringify({ name, endpoint: f.__endpoint }));
      }
    `,
      ],
      { cwd: process.cwd(), encoding: 'utf8' }
    );
    const workflow = readFileSync('.github/workflows/deploy-functions.yml', 'utf8');
    for (const name of ['previewDailyRecordRestoreSantiago', 'restoreDailyRecordSantiago']) {
      expect(output).toContain(name);
      expect(workflow).toContain(name);
    }
    expect(output).toContain('southamerica-west1');
    expect(output).toContain('1024');
    expect(output).toContain('540');
  });
});
