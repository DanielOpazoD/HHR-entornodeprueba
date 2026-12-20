import type { PatientData } from '@/types/domain/patient';
import { isSameDocument, isSameForeignDocument, isSameRut, normalizeRut } from '@/utils/rutUtils';

/** What HHR asked Gestión de Camas about: a document and, when known, its exact episode. */
export interface EgresoLookupSubject {
  run?: string;
  encounterId?: string;
  documentType?: PatientData['documentType'];
}

/** What the extension answered: the document it echoes and the episode it selected. */
interface EgresoLookupEcho {
  run?: string;
  encounterId?: unknown;
}

export interface EgresoLookupMatchRules {
  /** A report-only short stay is looked up before its episode is known: compare the document alone. */
  episodeOptional?: boolean;
  /** `false`: a declared passport matches its exact text only, never the letterless echo. */
  passportLegacyEcho?: boolean;
  /** A document without digits matches nothing, even on its exact episode. */
  requireDigits?: boolean;
}

/**
 * Where a call site still departs from the default rule. Each entry keeps what that site did
 * before the rule was unified; removing one is a clinical decision, not a refactor.
 */
export const EGRESO_LOOKUP_SITE_RULES = {
  /** `rayenSnapshotEvidenceClient`: the only reader of targets without an episode. */
  capture: { episodeOptional: true },
  /** `rayenSnapshotLookupTargets`: a passport is not covered by a letterless echo, so it is asked again. */
  pendingCoverage: { passportLegacyEcho: false },
  /** `applyEgresoLookupFallback`: a placeholder such as «SIN RUT» never receives a discharge. */
  pendingFallback: { requireDigits: true },
  /** `bedTraceabilityResolver`: an active episode is confirmed by the exact document only. */
  activeEpisode: { passportLegacyEcho: false, requireDigits: true },
  /** `historicalLocalEgresoEvidence`: a historical discharge is verified by the exact document only. */
  historicalOccupant: { passportLegacyEcho: false },
} as const satisfies Record<string, EgresoLookupMatchRules>;

const episodeOf = (value: unknown): string => String(value ?? '').trim();

/** The answer names the document by its digits alone, as extensions echoed it before letters made a passport. */
const isLetterlessEchoOf = (echo: string | undefined, document: string | undefined): boolean =>
  isSameRut(echo, normalizeRut(document));

/**
 * This answer of Gestión de Camas belongs to this request: the requested episode, and the
 * requested document. An answer carrying a letter the requested document does not have is
 * another document, whatever its digits.
 */
export const matchesEgresoLookup = <Result extends EgresoLookupEcho>(
  target: EgresoLookupSubject,
  result: Result | null | undefined,
  rules: EgresoLookupMatchRules = {}
): result is Result => {
  if (!result) return false;
  const episode = episodeOf(target.encounterId);
  if (episode ? episodeOf(result.encounterId) !== episode : !rules.episodeOptional) return false;
  if (rules.requireDigits && !/\d/.test(target.run ?? '')) return false;
  if (target.documentType === 'Pasaporte') {
    return (
      isSameForeignDocument(result.run, target.run) ||
      // The exact episode isolates the person; only then may the digits alone stand for a passport.
      (rules.passportLegacyEcho !== false &&
        Boolean(episode) &&
        isLetterlessEchoOf(result.run, target.run))
    );
  }
  return isSameDocument(result.run, target.run) || isLetterlessEchoOf(result.run, target.run);
};
