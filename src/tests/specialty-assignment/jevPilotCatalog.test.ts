import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import pilot from '../../../config/specialty-jev-pilot.hhr-pruebas.json';

const require = createRequire(import.meta.url);
const { validatePolicy } = require('../../../functions/lib/specialty/specialtyRules.js');

describe('hhr-pruebas Jev pilot catalog', () => {
  it('validates the hhr-pruebas consultative Jev pilot policy defaults', () => {
    expect(validatePolicy(pilot)).toBe(true);
    expect(pilot.autoEnabled).toBe(false);
    expect(pilot.memoryEnabled).toBe(false);
    expect(pilot.aiMode).toBe('consultative');
  });
});
