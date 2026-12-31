import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
const require = createRequire(import.meta.url);
const { parseExclusion } = require('../../../functions/lib/cudyr/cudyrExclusionStore.js');
const input = {
  kind: 'save-daily-exclusion',
  schemaVersion: 1,
  confirmed: true,
  date: '2026-07-02',
  clinicalEpisodeId: 'episode',
  expectedRevision: 0,
  operationId: '00000000-0000-4000-8000-000000000001',
  reason: 'cma',
  note: 'Modalidad verificada.',
};
describe('daily exclusion request', () => {
  it('rejects missing evidence, forged scope and invalid identities', () => {
    for (const patch of [
      { reason: 'other' },
      { reason: 'other_clinical', note: '' },
      { reason: null, note: '   ' },
      { note: 123 },
      { note: 'x'.repeat(501) },
      { date: '2026-02-30' },
      { clinicalEpisodeId: '' },
      { confirmed: false },
      { expectedRevision: -1 },
      { hospitalId: 'other' },
      { operationId: 'invalid' },
    ])
      expect(() => parseExclusion({ ...input, ...patch })).toThrow();
  });
  it('accepts all 9 regulated causes with optional empty note and requires note for other_clinical', () => {
    const regulated = [
      'cma',
      'healthy_crib',
      'not_hospitalized',
      'under_eight_hours',
      'uea_observation',
      'ambulatory_procedure',
      'discharged_before_cutoff',
      'transferred_before_cutoff',
      'deceased_before_cutoff',
    ] as const;
    for (const reason of regulated) {
      expect(parseExclusion({ ...input, reason, note: '' })).toMatchObject({
        reason,
        note: '',
      });
    }
    expect(
      parseExclusion({ ...input, reason: 'other_clinical', note: 'Justificación breve.' })
    ).toMatchObject({
      reason: 'other_clinical',
      note: 'Justificación breve.',
    });
  });
  it('uses server-owned identity and supports withdrawing without deleting evidence', () => {
    const result = parseExclusion({
      ...input,
      reason: null,
      updatedBy: { uid: 'forged' },
      updatedAt: 'forged',
    });
    expect(result.reason).toBeNull();
    expect(result).not.toHaveProperty('updatedBy');
    expect(result).not.toHaveProperty('updatedAt');
  });
  it('keeps the episode request exactly as before, so stored receipts still match', () => {
    expect(parseExclusion(input)).toEqual({
      date: '2026-07-02',
      clinicalEpisodeId: 'episode',
      expectedRevision: 0,
      operationId: '00000000-0000-4000-8000-000000000001',
      reason: 'cma',
      note: 'Modalidad verificada.',
    });
  });
  it('targets a discharge without episode only with its two reasons and never both identities', () => {
    const { clinicalEpisodeId: _episode, ...base } = input;
    const discharge = { ...base, dischargeId: 'rayen-egreso:P123456785:2026-07-02' };
    for (const reason of ['not_hospitalized', 'under_eight_hours', null])
      expect(parseExclusion({ ...discharge, reason })).toMatchObject({
        clinicalEpisodeId: '',
        dischargeId: 'rayen-egreso:P123456785:2026-07-02',
        reason,
      });
    for (const patch of [
      { reason: 'cma' },
      { reason: 'healthy_crib' },
      { reason: 'discharged_before_cutoff' },
      { reason: 'other_clinical' },
      { dischargeId: '' },
      { dischargeId: null },
      { dischargeId: 'x'.repeat(201) },
      { clinicalEpisodeId: 'episode' },
      { clinicalEpisodeId: '' },
    ])
      expect(() => parseExclusion({ ...discharge, ...patch })).toThrow();
  });
});
