import type { PatientData } from '@/types/domain/patient';
import { isSameDocument, isSameForeignDocument } from '@/utils/rutUtils';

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
  /** A document without digits matches nothing, even on its exact episode. */
  requireDigits?: boolean;
}

/**
 * Where a call site departs from the default rule.
 */
export const EGRESO_LOOKUP_SITE_RULES = {
  /** `rayenSnapshotEvidenceClient`: the only reader of targets without an episode. */
  capture: { episodeOptional: true },
  /** `applyEgresoLookupFallback`: a placeholder such as «SIN RUT» never receives a discharge. */
  pendingFallback: { requireDigits: true },
  /** `bedTraceabilityResolver`: an active episode is confirmed by the exact document only. */
  activeEpisode: { requireDigits: true },
} as const satisfies Record<string, EgresoLookupMatchRules>;

const episodeOf = (value: unknown): string => String(value ?? '').trim();

/**
 * This answer of Gestión de Camas belongs to this request: the requested episode, and the
 * requested document. Passports match their exact foreign document; non-passports match via
 * `isSameDocument`.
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
    return isSameForeignDocument(result.run, target.run);
  }
  return isSameDocument(result.run, target.run);
};
