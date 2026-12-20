import type { CensusImportDiff } from '../contracts/censusImportDiff';
import type { EgresoLookupResult } from '../contracts/egresoLookup';
import { EGRESO_LOOKUP_SITE_RULES, matchesEgresoLookup } from '../domain/egresoLookupIdentity';

export const collectEgresoLookupTargets = (
  diff: CensusImportDiff,
  existingResults: EgresoLookupResult[] = []
) =>
  diff.pendingAdministrativeDischarges
    .filter(entry => entry.rut && entry.encounterId)
    .filter(
      entry =>
        !existingResults.some(result =>
          matchesEgresoLookup(
            { run: entry.rut, encounterId: entry.encounterId, documentType: entry.documentType },
            result,
            EGRESO_LOOKUP_SITE_RULES.pendingCoverage
          )
        )
    )
    .map(entry => ({
      run: entry.rut,
      encounterId: entry.encounterId as string,
      ...(entry.documentType === 'Pasaporte' ? { documentType: 'Pasaporte' as const } : {}),
    }));
