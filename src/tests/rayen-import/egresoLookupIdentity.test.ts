import { describe, expect, it } from 'vitest';
import { isSameDocument, isSameForeignDocument } from '@/utils/rutUtils';
import {
  EGRESO_LOOKUP_SITE_RULES,
  matchesEgresoLookup,
  type EgresoLookupMatchRules,
} from '@/features/rayen-import/domain/egresoLookupIdentity';

interface Ask {
  run?: string;
  encounterId: string;
  documentType?: 'RUT' | 'Pasaporte';
}
interface Answer {
  run?: string;
  encounterId?: string;
}

const SITES = [
  'capture', // workflow/rayenSnapshotEvidenceClient
  'reportOnly', // workflow/enrichReportOnlyDischarges
  'previousCensus', // workflow/recoverPreviousCensusDischarges
  'pendingCoverage', // workflow/replanRayenStructure
  'pendingFallback', // domain/applyEgresoLookupFallback
  'activeEpisode', // bedTraceabilityResolver
] as const;
type Site = (typeof SITES)[number];

const rules: Record<Site, EgresoLookupMatchRules> = {
  capture: EGRESO_LOOKUP_SITE_RULES.capture,
  reportOnly: {},
  previousCensus: {},
  pendingCoverage: {},
  pendingFallback: EGRESO_LOOKUP_SITE_RULES.pendingFallback,
  activeEpisode: EGRESO_LOOKUP_SITE_RULES.activeEpisode,
};

const after = (site: Site, ask: Ask, answer: Answer): boolean =>
  matchesEgresoLookup(ask, answer, rules[site]);

const RUT = '12.345.678-5';
const PASSPORT = 'P123456785'; // Its digits form RUT.
const EPISODE = '1001';
const marks = (site: (site: Site) => boolean | null): string =>
  SITES.map(name => {
    const value = site(name);
    return value === null ? '-' : value ? 'S' : '·';
  }).join('');
/** Only the capture client and the pending fallback ever see a request without an episode. */
const asksWithoutEpisode = (site: Site): boolean =>
  site === 'capture' || site === 'pendingFallback';

/**
 * One column per site, in the order of SITES: S matches, · does not, - the site never asks this.
 */
const TABLE: Array<{
  name: string;
  ask: Ask;
  answer: Answer;
  expected: string;
}> = [
  {
    name: 'the same RUT in another format',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: '123456785', encounterId: EPISODE },
    expected: 'SSSSSS',
  },
  {
    name: 'the same RUT on another episode',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: RUT, encounterId: '2002' },
    expected: '······',
  },
  {
    name: 'another RUT on the same episode',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: '11.111.111-1', encounterId: EPISODE },
    expected: '······',
  },
  {
    name: 'a RUT whose report-only short stay has no episode yet',
    ask: { run: RUT, encounterId: '' },
    answer: { run: RUT, encounterId: EPISODE },
    expected: 'S---·-',
  },
  {
    name: 'a passport echoed with its exact text',
    ask: { run: PASSPORT, encounterId: EPISODE, documentType: 'Pasaporte' },
    answer: { run: 'p-123 456785', encounterId: EPISODE },
    expected: 'SSSSSS',
  },
  {
    name: 'a numeric passport echoed with RUT punctuation',
    ask: { run: '1234567', encounterId: EPISODE, documentType: 'Pasaporte' },
    answer: { run: '123.456-7', encounterId: EPISODE },
    expected: 'SSSSSS',
  },
  {
    name: 'a passport echoed without its letters is rejected everywhere',
    ask: { run: PASSPORT, encounterId: EPISODE, documentType: 'Pasaporte' },
    answer: { run: '123456785', encounterId: EPISODE },
    expected: '······',
  },
  {
    name: 'a passport echoed without its letters and without an episode',
    ask: { run: PASSPORT, encounterId: '', documentType: 'Pasaporte' },
    answer: { run: '123456785', encounterId: EPISODE },
    expected: '·---·-',
  },
  {
    name: 'a lettered document not declared as passport, echoed with its exact text',
    ask: { run: '1234567A', encounterId: EPISODE },
    answer: { run: '1234567a', encounterId: EPISODE },
    expected: 'SSSSSS',
  },
  {
    name: 'a lettered document not declared as passport, echoed without its letter is rejected',
    ask: { run: '1234567A', encounterId: EPISODE },
    answer: { run: '1234567', encounterId: EPISODE },
    expected: '······',
  },
  {
    name: 'a placeholder without digits echoed with its exact text',
    ask: { run: 'SIN RUT', encounterId: EPISODE },
    answer: { run: 'SINRUT', encounterId: EPISODE },
    expected: 'SSSS··',
  },
  {
    name: 'no document on either side',
    ask: { run: '', encounterId: EPISODE },
    answer: { run: '', encounterId: EPISODE },
    expected: 'SSSS··',
  },
  {
    name: 'a RUT answered with the passport its digits form',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: PASSPORT, encounterId: EPISODE },
    expected: '······',
  },
  {
    name: 'a passport answered with another passport of the same digits',
    ask: { run: PASSPORT, encounterId: EPISODE, documentType: 'Pasaporte' },
    answer: { run: 'X123456785', encounterId: EPISODE },
    expected: '······',
  },
  {
    name: 'a lettered document answered with another letter',
    ask: { run: '1234567A', encounterId: EPISODE },
    answer: { run: '1234567B', encounterId: EPISODE },
    expected: '······',
  },
  {
    name: 'a placeholder answered with another placeholder',
    ask: { run: 'SIN RUT', encounterId: EPISODE },
    answer: { run: 'S/N', encounterId: EPISODE },
    expected: '······',
  },
  {
    name: 'a lone K where a document with digits is demanded',
    ask: { run: 'K', encounterId: EPISODE },
    answer: { run: 'K', encounterId: EPISODE },
    expected: 'SSSS··',
  },
  {
    name: 'the same episode echoed with surrounding spaces',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: RUT, encounterId: ` ${EPISODE} ` },
    expected: 'SSSSSS',
  },
];

describe('egreso lookup identity', () => {
  it.each(TABLE)('$name', ({ ask, answer, expected }) => {
    const applies = (site: Site): boolean => Boolean(ask.encounterId) || asksWithoutEpisode(site);
    expect(marks(site => (applies(site) ? after(site, ask, answer) : null))).toBe(expected);
  });

  it('never matches a missing answer', () => {
    for (const site of SITES) {
      expect(after(site, { run: RUT, encounterId: EPISODE }, undefined as unknown as Answer)).toBe(
        false
      );
    }
    expect(matchesEgresoLookup({ run: RUT, encounterId: EPISODE }, null)).toBe(false);
  });

  it('enforces exact passport and document identity uniformly across all active sites', () => {
    const documents = [
      RUT,
      '12345678-5',
      '123456785',
      '11.111.111-1',
      '7.654.321-K',
      '7654321k',
      PASSPORT,
      'p-123 456785',
      'X123456785',
      '1234567A',
      '1234567a',
      '1234567B',
      '1234567',
      '123.456-7',
      '12A3456785',
      'SIN RUT',
      'SINRUT',
      'S/N',
      'K',
      'KARLA',
      '',
      undefined,
    ];
    const answeredEpisodes = [EPISODE, ` ${EPISODE} `, '2002', '', undefined];
    let compared = 0;
    const unexpected: string[] = [];
    for (const site of SITES) {
      for (const askedEpisode of asksWithoutEpisode(site) ? [EPISODE, ''] : [EPISODE]) {
        for (const documentType of [undefined, 'RUT', 'Pasaporte'] as const) {
          for (const asked of documents) {
            for (const answered of documents) {
              for (const answeredEpisode of answeredEpisodes) {
                const ask: Ask = { run: asked, encounterId: askedEpisode, documentType };
                const answer: Answer = { run: answered, encounterId: answeredEpisode };
                const episodeOk = askedEpisode
                  ? (answeredEpisode ?? '').trim() === askedEpisode
                  : Boolean(rules[site].episodeOptional);
                const digitsOk = !rules[site].requireDigits || /\d/.test(asked ?? '');
                const documentOk =
                  documentType === 'Pasaporte'
                    ? isSameForeignDocument(answered, asked)
                    : isSameDocument(answered, asked);
                const expected = episodeOk && digitsOk && documentOk;
                compared += 1;
                if (after(site, ask, answer) !== expected) {
                  unexpected.push(JSON.stringify({ site, ask, answer, expected }));
                }
              }
            }
          }
        }
      }
    }
    expect(unexpected).toEqual([]);
    expect(compared).toBeGreaterThan(50_000);
  });
});
