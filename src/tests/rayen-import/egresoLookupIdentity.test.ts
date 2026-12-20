import { describe, expect, it } from 'vitest';
import {
  hasNonRutLetter,
  isSameForeignDocument,
  normalizeForeignDocument,
  normalizeRut,
} from '@/utils/rutUtils';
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
  'capture', // hooks/rayenSnapshotEvidenceClient
  'reportOnly', // domain/enrichReportOnlyDischarges
  'previousCensus', // domain/recoverPreviousCensusDischarges
  'pendingCoverage', // hooks/rayenSnapshotLookupTargets
  'pendingFallback', // domain/applyEgresoLookupFallback
  'activeEpisode', // bedTraceabilityResolver
  'historicalOccupant', // domain/historicalLocalEgresoEvidence
  'flowAuthorization', // domain/historicalFlowAuthorizationRecovery
  'reportEpisode', // domain/historicalReportEpisodeRecovery
] as const;
type Site = (typeof SITES)[number];

const legacyEcho = (ask: Ask, answer: Answer): boolean =>
  !hasNonRutLetter(answer.run ?? '') && normalizeRut(answer.run) === normalizeRut(ask.run);
const rawDigits = (ask: Ask, answer: Answer): boolean =>
  normalizeRut(answer.run) === normalizeRut(ask.run);
const isPassport = (ask: Ask): boolean => ask.documentType === 'Pasaporte';

/** The comparison each call site made before the rule was unified (main @ b57c156d7). */
const before: Record<Site, (ask: Ask, answer: Answer) => boolean> = {
  capture: (ask, answer) =>
    (isPassport(ask)
      ? isSameForeignDocument(answer.run, ask.run) ||
        (Boolean(ask.encounterId) && legacyEcho(ask, answer))
      : rawDigits(ask, answer)) &&
    (!ask.encounterId || answer.encounterId === ask.encounterId),
  reportOnly: (ask, answer) =>
    String(answer.encounterId ?? '').trim() === ask.encounterId &&
    (isPassport(ask)
      ? isSameForeignDocument(answer.run, ask.run) || legacyEcho(ask, answer)
      : rawDigits(ask, answer)),
  previousCensus: (ask, answer) =>
    answer.encounterId === ask.encounterId &&
    (isPassport(ask)
      ? isSameForeignDocument(answer.run, ask.run) || legacyEcho(ask, answer)
      : rawDigits(ask, answer)),
  pendingCoverage: (ask, answer) =>
    answer.encounterId === ask.encounterId &&
    (isPassport(ask)
      ? isSameForeignDocument(answer.run, ask.run)
      : normalizeRut(answer.run) === normalizeRut(String(ask.run))),
  pendingFallback: (ask, answer) => {
    const expectedEpisode = String(ask.encounterId || '').trim();
    const returnedEpisode = String(answer.encounterId || '').trim();
    if (!expectedEpisode || expectedEpisode !== returnedEpisode) return false;
    if (isSameForeignDocument(ask.run, answer.run)) return true;
    return (
      !hasNonRutLetter(answer.run ?? '') &&
      Boolean(normalizeRut(ask.run)) &&
      normalizeRut(ask.run) === normalizeRut(answer.run)
    );
  },
  activeEpisode: (ask, answer) =>
    String(answer.encounterId ?? '').trim() === ask.encounterId &&
    (isPassport(ask)
      ? isSameForeignDocument(answer.run, ask.run)
      : Boolean(normalizeRut(ask.run)) && normalizeRut(answer.run) === normalizeRut(ask.run)),
  historicalOccupant: (ask, answer) =>
    answer.encounterId === ask.encounterId &&
    (isPassport(ask) ? isSameForeignDocument(answer.run, ask.run) : rawDigits(ask, answer)),
  flowAuthorization: (ask, answer) =>
    answer.encounterId === ask.encounterId && rawDigits(ask, answer),
  reportEpisode: (ask, answer) => rawDigits(ask, answer) && answer.encounterId === ask.encounterId,
};

const rules: Record<Site, EgresoLookupMatchRules> = {
  capture: EGRESO_LOOKUP_SITE_RULES.capture,
  reportOnly: {},
  previousCensus: {},
  pendingCoverage: EGRESO_LOOKUP_SITE_RULES.pendingCoverage,
  pendingFallback: EGRESO_LOOKUP_SITE_RULES.pendingFallback,
  activeEpisode: EGRESO_LOOKUP_SITE_RULES.activeEpisode,
  historicalOccupant: EGRESO_LOOKUP_SITE_RULES.historicalOccupant,
  flowAuthorization: {},
  reportEpisode: {},
};
/** These two only ever ask about a RUN and never pass a document type. */
const WITHOUT_DOCUMENT_TYPE: ReadonlySet<Site> = new Set(['flowAuthorization', 'reportEpisode']);

const after = (site: Site, ask: Ask, answer: Answer): boolean =>
  matchesEgresoLookup(
    WITHOUT_DOCUMENT_TYPE.has(site) ? { run: ask.run, encounterId: ask.encounterId } : ask,
    answer,
    rules[site]
  );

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
 * `was` is main @ b57c156d7. `now` is omitted where nothing changed.
 */
const TABLE: Array<{
  name: string;
  ask: Ask;
  answer: Answer;
  was: string;
  now?: string;
}> = [
  {
    name: 'the same RUT in another format',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: '123456785', encounterId: EPISODE },
    was: 'SSSSSSSSS',
  },
  {
    name: 'the same RUT on another episode',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: RUT, encounterId: '2002' },
    was: '·········',
  },
  {
    name: 'another RUT on the same episode',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: '11.111.111-1', encounterId: EPISODE },
    was: '·········',
  },
  {
    name: 'a RUT whose report-only short stay has no episode yet',
    ask: { run: RUT, encounterId: '' },
    answer: { run: RUT, encounterId: EPISODE },
    was: 'S---·----',
  },
  {
    name: 'a passport echoed with its exact text',
    ask: { run: PASSPORT, encounterId: EPISODE, documentType: 'Pasaporte' },
    answer: { run: 'p-123 456785', encounterId: EPISODE },
    was: 'SSSSSSSSS',
  },
  {
    name: 'a numeric passport echoed with RUT punctuation',
    ask: { run: '1234567', encounterId: EPISODE, documentType: 'Pasaporte' },
    answer: { run: '123.456-7', encounterId: EPISODE },
    was: 'SSSSSSSSS',
  },
  {
    // Kept as it was: the three exact-passport sites still refuse the letterless echo.
    name: 'a passport echoed without its letters by an older extension',
    ask: { run: PASSPORT, encounterId: EPISODE, documentType: 'Pasaporte' },
    answer: { run: '123456785', encounterId: EPISODE },
    was: 'SSS·S··SS',
  },
  {
    name: 'a passport echoed without its letters and without an episode to isolate it',
    ask: { run: PASSPORT, encounterId: '', documentType: 'Pasaporte' },
    answer: { run: '123456785', encounterId: EPISODE },
    was: '·---·----',
  },
  {
    name: 'a lettered document not declared as passport, echoed with its exact text',
    ask: { run: '1234567A', encounterId: EPISODE },
    answer: { run: '1234567a', encounterId: EPISODE },
    was: 'SSSSSSSSS',
  },
  {
    name: 'a lettered document not declared as passport, echoed without its letter',
    ask: { run: '1234567A', encounterId: EPISODE },
    answer: { run: '1234567', encounterId: EPISODE },
    was: 'SSSSSSSSS',
  },
  {
    // Kept as it was: only the fallback and the active-episode check demand digits.
    name: 'a placeholder without digits echoed with its exact text',
    ask: { run: 'SIN RUT', encounterId: EPISODE },
    answer: { run: 'SINRUT', encounterId: EPISODE },
    was: 'SSSS··SSS',
  },
  {
    name: 'no document on either side',
    ask: { run: '', encounterId: EPISODE },
    answer: { run: '', encounterId: EPISODE },
    was: 'SSSS··SSS',
  },
  // Changed on purpose: an answer with a letter the request does not have is another document.
  {
    name: 'a RUT answered with the passport its digits form',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: PASSPORT, encounterId: EPISODE },
    was: 'SSSS·SSSS',
    now: '·········',
  },
  {
    name: 'a passport answered with another passport of the same digits',
    ask: { run: PASSPORT, encounterId: EPISODE, documentType: 'Pasaporte' },
    answer: { run: 'X123456785', encounterId: EPISODE },
    was: '·······SS',
    now: '·········',
  },
  {
    name: 'a lettered document answered with another letter',
    ask: { run: '1234567A', encounterId: EPISODE },
    answer: { run: '1234567B', encounterId: EPISODE },
    was: 'SSSS·SSSS',
    now: '·········',
  },
  {
    name: 'a placeholder answered with another placeholder',
    ask: { run: 'SIN RUT', encounterId: EPISODE },
    answer: { run: 'S/N', encounterId: EPISODE },
    was: 'SSSS··SSS',
    now: '·········',
  },
  // Changed on purpose: where digits are demanded, a lone K is not a document.
  {
    name: 'a lone K where a document with digits is demanded',
    ask: { run: 'K', encounterId: EPISODE },
    answer: { run: 'K', encounterId: EPISODE },
    was: 'SSSSSSSSS',
    now: 'SSSS··SSS',
  },
  // Changed on purpose: spaces around an episode ID do not make it another episode.
  {
    name: 'the same episode echoed with surrounding spaces',
    ask: { run: RUT, encounterId: EPISODE },
    answer: { run: RUT, encounterId: ` ${EPISODE} ` },
    was: '·S··SS···',
    now: 'SSSSSSSSS',
  },
];

describe('egreso lookup identity', () => {
  it.each(TABLE)('$name', ({ ask, answer, was, now }) => {
    const applies = (site: Site): boolean => Boolean(ask.encounterId) || asksWithoutEpisode(site);
    expect(marks(site => (applies(site) ? before[site](ask, answer) : null))).toBe(was);
    expect(marks(site => (applies(site) ? after(site, ask, answer) : null))).toBe(now ?? was);
  });

  it('never matches a missing answer', () => {
    for (const site of SITES) {
      expect(after(site, { run: RUT, encounterId: EPISODE }, undefined as unknown as Answer)).toBe(
        false
      );
    }
    expect(matchesEgresoLookup({ run: RUT, encounterId: EPISODE }, null)).toBe(false);
  });

  it('differs from every previous comparison only by the three listed corrections', () => {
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
                // 1. An answer with a letter that is not the requested text is another document.
                const anotherLetteredDocument =
                  hasNonRutLetter(answered ?? '') &&
                  normalizeForeignDocument(answered) !== normalizeForeignDocument(asked);
                // 2. Where digits are demanded, K alone no longer counts as one.
                const noDigits = Boolean(rules[site].requireDigits) && !/\d/.test(asked ?? '');
                // 3. The episode ID is compared without surrounding spaces everywhere.
                const expected =
                  !anotherLetteredDocument &&
                  !noDigits &&
                  before[site](ask, { run: answered, encounterId: answeredEpisode?.trim() });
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
    expect(compared).toBeGreaterThan(70_000);
  });
});
