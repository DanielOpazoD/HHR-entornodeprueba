import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { reviewRequest } from '@/tests/fixtures/cudyrReviewFixture';

const require = createRequire(import.meta.url);
const {
  parseSourcePlacements,
  readEpisodeCaptures,
} = require('../../../functions/lib/cudyr/cudyrPlacementContract.js');
const { parseReview } = require('../../../functions/lib/cudyr/cudyrReviewStore.js');

const source = {
  clinicalEpisodeId: 'synthetic-episode',
  sourceMappingId: 'mapping-1',
  sourceBedId: 'bed-1',
  sourceBedLabel: 'CH1C1',
  sourceDepartmentId: 'department-1',
  sourceDepartmentLabel: '',
  sourceVersion: 'opaque',
  sourceStartAt: '2026-10-01T10:00:00-05:00',
  sourceEndAt: '0001-01-01T00:00:00Z',
  currentAssignment: true,
  isDeleted: false,
  modality: 'cuna',
  bedId: 'H1C1',
};

describe('source placement contract', () => {
  it('keeps source values and distinguishes legacy absence from a captured empty list', () => {
    expect(parseSourcePlacements([source], source.clinicalEpisodeId)).toEqual([source]);
    expect(parseSourcePlacements(undefined, source.clinicalEpisodeId)).toBeUndefined();
    expect(parseSourcePlacements([], source.clinicalEpisodeId)).toEqual([]);
  });
  it('rejects cross-episode evidence and oversized source payloads', () => {
    expect(() => parseSourcePlacements([source], 'other')).toThrow();
    expect(() => parseSourcePlacements(Array(33).fill(source), source.clinicalEpisodeId)).toThrow();
    expect(() =>
      parseSourcePlacements(
        [{ ...source, sourceVersion: 'x'.repeat(301) }],
        source.clinicalEpisodeId
      )
    ).toThrow();
  });
  it.each([
    { clinicalEpisodeIds: [] },
    { clinicalEpisodeIds: ['x', 'x'] },
    { clinicalEpisodeIds: Array(31).fill('x') },
    { clinicalEpisodeIds: ['x'], limit: 101 },
    { clinicalEpisodeIds: ['x'], hospitalId: 'other' },
  ])('bounds each episode query before querying storage', async request => {
    await expect(readEpisodeCaptures({}, request)).rejects.toMatchObject({
      code: 'invalid-argument',
    });
  });
});

describe('documentary review request boundaries', () => {
  it('normalizes only evidence and decision, excluding client-supplied audit metadata', () => {
    const parsed = parseReview({ ...reviewRequest(), reviewedBy: { uid: 'forged' }, revision: 99 });
    expect(parsed).not.toHaveProperty('reviewedBy');
    expect(parsed).not.toHaveProperty('revision');
    expect(parsed.evidence).toEqual(reviewRequest().evidence);
  });
  it.each(['contextHash', 'sources', 'from', 'to', 'sourceDate'])(
    'rejects invalid evidence %s',
    field => {
      const data = reviewRequest();
      expect(() =>
        parseReview({ ...data, evidence: { ...data.evidence, [field]: 'invalid' } })
      ).toThrow();
    }
  );
  it('rejects unknown decisions, missing reasons and contradictory episode references', () => {
    for (const decision of [
      { action: 'unknown', episodeId: '', reason: 'Revisado por usuario' },
      { action: 'pending', episodeId: '', reason: 'corto' },
      { action: 'link', episodeId: '', reason: 'Revisado por usuario' },
      { action: 'exclude', episodeId: 'episode', reason: 'Revisado por usuario' },
    ])
      expect(() => parseReview({ ...reviewRequest(), decision })).toThrow();
  });
  it('rejects duplicate/mismatched sources, invalid calendar days and inconsistent source day', () => {
    const data = reviewRequest();
    for (const evidence of [
      { ...data.evidence, sources: [data.evidence.sources[0], data.evidence.sources[0]] },
      { ...data.evidence, sources: [{ ...data.evidence.sources[0], kind: 'discharges' }] },
      { ...data.evidence, to: '2026-07-32' },
      { ...data.evidence, sourceDate: '2026-07-03' },
      { ...data.evidence, sourceDate: '2026-08-02' },
    ])
      expect(() => parseReview({ ...data, evidence })).toThrow();
  });
});
