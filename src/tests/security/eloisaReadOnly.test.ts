// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('keeps extension dispatch in one place and direct Eloísa API calls out of HHR', () => {
  const violations: string[] = [];
  for (const dir of ['src', 'functions', 'netlify/functions']) {
    for (const path of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
      if (
        !/\.[cm]?[jt]sx?$/.test(path) ||
        /(^|\/)(tests?|node_modules|lib\/generated|dist)\//.test(path)
      )
        continue;
      const file = dir + '/' + path;
      const code = readFileSync(file, 'utf8').replace(/^\s*(?:\/\/|\*).*$/gm, '');
      if (
        file !== 'src/services/transport/postExtensionMessage.ts' &&
        !file.endsWith('.worker.ts') &&
        /\b(?:window|globalThis|self)\s*\.\s*postMessage\s*\(/.test(code)
      )
        violations.push(file);
      if (/fichamedicoback\.rayensalud|rayensalud\.cl\/api\//i.test(code)) violations.push(file);
      if (
        /rayensalud\.cl/i.test(code) &&
        ![
          'src/features/census/components/EloisaLinksButton.tsx',
          'src/features/census/components/patient-row/PatientClinicalAccess.tsx',
          'src/features/rayen-import/components/RayenDayBootstrapButton.tsx',
        ].includes(file)
      )
        violations.push(file);
    }
  }
  expect(violations).toEqual([]);
});

it('does not allow a direct connection from the HHR page to Eloísa', () => {
  const policies = readFileSync('netlify.toml', 'utf8').match(/connect-src [^;"]+/g);
  expect(policies?.length).toBeGreaterThan(0);
  for (const policy of policies ?? []) {
    expect(policy.split(/\s+/)).not.toContain('*');
    expect(policy.split(/\s+/)).not.toContain('https:');
    expect(policy).not.toMatch(/rayensalud/i);
  }
});
