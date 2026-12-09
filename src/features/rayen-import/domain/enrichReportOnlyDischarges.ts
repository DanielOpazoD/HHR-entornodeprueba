import { extractPdfTextFromBuffer } from '@/services/pdf/pdfTextExtractionRuntime';
import {
  hasNonRutLetter,
  hasPassportShapeBeforeLetterRule,
  isSameForeignDocument,
  isValidRut,
  normalizeRut,
} from '@/utils/rutUtils';
import { resolveClinicalDayForDateTime } from '@/utils/clinicalDayAdmissionUtils';
import { calendarDateForMovement } from '@/utils/movementCalendarDate';
import type { EgresoLookupResult, EgresoLookupTarget } from '../contracts/egresoLookup';
import type { EgresoReportRow } from '../contracts/egresoReport';
import type { PatientFlowReportResult } from '../bedTraceabilityResolver';
import { parseStatisticalDischargeEvidence } from '../mapping/parseStatisticalDischargeReport';
import {
  correctedEgresoFields,
  parseStatisticalEgresoInstant,
} from '../mapping/reportEgresoDateTime';
import { encounterWallClockInRapaNui } from '../mapping/encounterWallClock';
import { correctedStamp, parsePrintedReportStamp } from './egresoReportPolicy';
import { decodePdfBase64 } from './historicalStatisticalDischargeRecovery';
import { isPavilionRecoveryLocation } from './pavilionRecoverySyncPolicy';
import {
  recoverHistoricalReportEpisodes,
  type HistoricalReportEpisodeDependencies,
} from './historicalReportEpisodeRecovery';
import {
  previousCensusEgresoIdentity,
  previousCensusEgresoRowIdentity,
  type PreviousCensusEgresoCandidate,
} from './previousCensusEgresoCandidates';

interface ReportOnlyDischargeDependencies {
  lookupEgresos: (targets: EgresoLookupTarget[]) => Promise<EgresoLookupResult[]>;
  fetchStatisticalDischarge: (encounterId: string) => Promise<PatientFlowReportResult>;
  extractText?: (buffer: ArrayBuffer) => Promise<string>;
  /**
   * Fila cuyo egreso ya está aplicado en HHR: se salta la verificación cara
   * (lookup + PDF) — la elegibilidad la descarta de todos modos como historia.
   */
  alreadyApplied?: (
    row: EgresoReportRow,
    exactCandidate?: PreviousCensusEgresoCandidate
  ) => boolean;
  /** Exact D-1 episodes that can disambiguate mother/newborn rows sharing maternal RUN + day. */
  previousCensusCandidates?: readonly PreviousCensusEgresoCandidate[];
  /** Historical reconstruction also needs episodes discharged after the requested cutoff. */
  allReportDays?: boolean;
  lookupHospitalizations?: HistoricalReportEpisodeDependencies['lookupHospitalizations'];
}

// clinical-clock-allow instant-calendar-slice: The statistical report parser supplies unzoned hospital admission/discharge wall time.
const exactDay = (timestamp: string): string => timestamp.slice(0, 10);
// clinical-clock-allow raw-offset-clock: Statistical report parser supplies unzoned Rapa Nui discharge wall time.
const exactTime = (timestamp: string): string => timestamp.slice(11, 16);
const censusDay = (timestamp: string): string | undefined =>
  resolveClinicalDayForDateTime(exactDay(timestamp), exactTime(timestamp));

/** Matches a verified candidate's Rapa Nui clock against a bulk row's printed or converted clock. */
const matchesRowReportClock = (row: EgresoReportRow, candidate: EgresoReportRow): boolean => {
  const candidateTime = candidate.correctedTime;
  const candidateCalendarDay =
    candidate.correctedCalendarDay ??
    (candidate.correctedDay && candidateTime
      ? calendarDateForMovement(candidate.correctedDay, candidateTime)
      : undefined);
  if (!candidateCalendarDay || !candidateTime) return false;

  const printed = parsePrintedReportStamp(row.fechaEgreso);
  if (printed && candidateCalendarDay === printed.day && candidateTime === printed.time) {
    return true;
  }

  const stamped = correctedStamp(
    row.fechaEgreso,
    row.correctedDay,
    row.correctedTime,
    row.correctedCalendarDay
  );
  const convertedCalendarDay =
    stamped.correctedCalendarDay ??
    (stamped.correctedDay && stamped.correctedTime
      ? calendarDateForMovement(stamped.correctedDay, stamped.correctedTime)
      : undefined);
  return Boolean(
    convertedCalendarDay &&
    stamped.correctedTime &&
    candidateCalendarDay === convertedCalendarDay &&
    candidateTime === stamped.correctedTime
  );
};

// Jasper repeats one administrative event for each principal diagnosis. This only groups
// lookup work: a unique source episode and the official PDF must still verify every row.
const sameDischargeEvent = (left: EgresoReportRow, right: EgresoReportRow): boolean =>
  (
    [
      'run',
      'patientName',
      'bedLabel',
      'servicio',
      'edad',
      'destino',
      'motivo',
      'fechaEgreso',
      'encounterId',
      'correctedDay',
      'correctedTime',
      'admissionDay',
      'admissionTime',
      'dischargeStatus',
      'fromClinicalCrib',
    ] as const
  ).every(key => left[key] === right[key]);

/**
 * Resolves report-only discharges to an exact episode and replaces the bulk report's shifted
 * timestamp with the official admission/discharge interval. The bulk report is discovery only.
 * A uniquely identified D-1 occupant may also use an exact episode lookup when a neonatal PDF uses
 * the alternate maternal-identifier layout; every other ambiguous or mismatching row stays blocked.
 */
const enrichFromGestionCamas = async (
  rows: readonly EgresoReportRow[],
  reportDate: string,
  dependencies: ReportOnlyDischargeDependencies
): Promise<EgresoReportRow[]> => {
  const digitRowKey = (row: EgresoReportRow): string => {
    if (
      row.encounterId ||
      isPavilionRecoveryLocation(row.bedLabel) ||
      hasPassportShapeBeforeLetterRule(row.run)
    )
      return '';
    const run = normalizeRut(row.run);
    const { correctedDay } = correctedStamp(row.fechaEgreso, row.correctedDay, row.correctedTime);
    // Unzoned bulk cells may already use the island clock. Either interpretation may locate
    // this census's episode; only the subsequent exact API/PDF verification confirms its time.
    const local =
      !row.correctedDay && /[T\s]\d{1,2}:\d{2}/.test(row.fechaEgreso)
        ? encounterWallClockInRapaNui(row.fechaEgreso)
        : null;
    const day = local && censusDay(local) === reportDate ? reportDate : correctedDay;
    return run && day && (dependencies.allReportDays || day === reportDate) ? `${run}|${day}` : '';
  };
  // A letter other than the final K makes the document a passport: its digits never query a RUN.
  const rowKey = (row: EgresoReportRow): string =>
    hasNonRutLetter(row.run) ? '' : digitRowKey(row);
  const exactCandidatesByIdentity = new Map<string, PreviousCensusEgresoCandidate[]>();
  for (const candidate of dependencies.previousCensusCandidates ?? []) {
    const identity = previousCensusEgresoIdentity(
      candidate.run,
      candidate.patientName,
      candidate.dischargeDay ?? reportDate
    );
    if (!identity) continue;
    const existing = exactCandidatesByIdentity.get(identity) ?? [];
    if (!existing.some(entry => entry.encounterId === candidate.encounterId)) {
      exactCandidatesByIdentity.set(identity, [...existing, candidate]);
    }
  }
  const exactCandidatesByRow = new Map<EgresoReportRow, PreviousCensusEgresoCandidate[]>();
  for (const row of rows) {
    // The census's own episode for this person (digits, name and day) is asked by episode, not
    // by digits: a document with a letter in the middle keeps this route.
    if (hasPassportShapeBeforeLetterRule(row.run) || row.encounterId) continue;
    const identity = previousCensusEgresoRowIdentity(row);
    const candidates = exactCandidatesByIdentity.get(identity);
    if (!candidates?.length) continue;
    const pendingCandidates = candidates.filter(
      candidate => !dependencies.alreadyApplied?.(row, candidate)
    );
    if (pendingCandidates.length > 0) {
      exactCandidatesByRow.set(row, pendingCandidates);
    }
  }

  const keys = new Map<string, EgresoReportRow>();
  const ambiguousKeys = new Set<string>();
  for (const row of rows) {
    if (exactCandidatesByRow.has(row)) continue;
    const key = rowKey(row);
    if (!key || ambiguousKeys.has(key) || dependencies.alreadyApplied?.(row)) continue;
    if (keys.has(key) && !sameDischargeEvent(keys.get(key)!, row)) {
      keys.delete(key);
      ambiguousKeys.add(key);
    } else {
      keys.set(key, row);
    }
  }
  const enrichedByKey = new Map<string, EgresoReportRow>();
  const verifiedByRow = new Map<EgresoReportRow, EgresoReportRow[]>();
  // Such a row used to be looked up by its digits. It no longer is, and unless the census's own
  // episode confirms the discharge it waits for review, exactly where that lookup applied (a row
  // of this report's day): rows it never covered keep their previous handling.
  const needsReviewAsForeignLetterDocument = (row: EgresoReportRow): boolean =>
    hasNonRutLetter(row.run) && Boolean(digitRowKey(row));
  const unverified = (row: EgresoReportRow): EgresoReportRow => ({
    ...row,
    exactEpisodeVerification: 'unverified',
  });
  const resolveVerifiedRow = (row: EgresoReportRow): EgresoReportRow | undefined => {
    const matches = verifiedByRow.get(row) ?? [];
    if (matches.length === 1) return matches[0];
    if (matches.length <= 1) return undefined;
    // Two verified discharges of the same person on one day only resolve when one uniquely
    // matches this row's printed or island-converted calendar clock; ties stay unverified.
    const clockMatches = matches.filter(candidate => matchesRowReportClock(row, candidate));
    return clockMatches.length === 1 ? clockMatches[0] : undefined;
  };
  const withVerificationState = (row: EgresoReportRow): EgresoReportRow => {
    if (exactCandidatesByRow.has(row)) {
      return resolveVerifiedRow(row) ?? unverified(row);
    }
    const key = rowKey(row);
    if (!key) return needsReviewAsForeignLetterDocument(row) ? unverified(row) : row;
    const enriched = enrichedByKey.get(key);
    return enriched ? { ...enriched, diagnostico: row.diagnostico } : unverified(row);
  };

  const keyedTargets = [...keys.entries()].map(([key, row]) => ({
    key,
    row,
    target: {
      run: row.run,
      encounterId: '',
      dischargeDay: key.split('|')[1],
    },
  }));
  const exactTargets = [...exactCandidatesByRow.entries()].flatMap(([row, candidates]) =>
    candidates.map(candidate => ({
      key: `episode:${candidate.encounterId}`,
      row,
      target: candidate,
    }))
  );
  const uniqueExactLookupTargets = [
    ...new Map(
      exactTargets.map(({ target }) => [
        `${target.encounterId}|${target.run}|${target.dischargeDay ?? ''}`,
        target,
      ])
    ).values(),
  ];
  const targets = [...keyedTargets, ...exactTargets];
  if (targets.length === 0) return rows.map(withVerificationState);

  let lookupResults: EgresoLookupResult[];
  try {
    lookupResults =
      (await dependencies.lookupEgresos([
        ...keyedTargets.map(item => item.target),
        ...uniqueExactLookupTargets,
      ])) ?? [];
  } catch {
    return rows.map(withVerificationState);
  }
  const extractText = dependencies.extractText ?? extractPdfTextFromBuffer;
  await Promise.all(
    targets.map(async ({ key, row, target }, index) => {
      const targetIsPassport = 'documentType' in target && target.documentType === 'Pasaporte';
      const lookup = target.encounterId
        ? lookupResults.find(
            result =>
              String(result.encounterId ?? '').trim() === target.encounterId &&
              (targetIsPassport
                ? isSameForeignDocument(result.run, target.run) ||
                  (!hasNonRutLetter(result.run ?? '') &&
                    normalizeRut(result.run) === normalizeRut(target.run))
                : normalizeRut(result.run) === normalizeRut(target.run))
          )
        : lookupResults[index];
      const encounterId = String(lookup?.encounterId ?? '').trim();
      if (!/^\d+$/.test(encounterId) || !lookup?.egreso || lookup.error) return;
      const metadataEpisode = String(lookup.egreso.id ?? lookup.egreso.encounterId ?? '').trim();
      if (
        target.encounterId &&
        (lookup.egreso.hasAdministrativeDischarge === false ||
          (metadataEpisode &&
            metadataEpisode.replace(/^0+(?=\d)/, '') !==
              target.encounterId.replace(/^0+(?=\d)/, '')))
      ) {
        return;
      }
      try {
        const report = await dependencies.fetchStatisticalDischarge(encounterId);
        if (!report.base64 || report.error) return;
        const allowForeignDocument = targetIsPassport || !isValidRut(row.run);
        const evidence = parseStatisticalDischargeEvidence(
          await extractText(decodePdfBase64(report.base64)),
          {
            allowMaternalIdentifier: 'fromClinicalCrib' in target && target.fromClinicalCrib,
            allowForeignDocument,
          }
        );
        if (
          'personalRun' in target &&
          target.personalRun === '' &&
          evidence?.identifierKind !== 'maternal'
        )
          return;
        // A passport patient is never verified by a Chilean 1.RUN PDF (ID-01).
        if (targetIsPassport && evidence && evidence.identifierKind !== 'foreign-document') return;
        const evidenceDocumentMatches = evidence
          ? evidence.identifierKind === 'foreign-document'
            ? isSameForeignDocument(evidence.run, row.run)
            : evidence.run === normalizeRut(row.run)
          : false;
        if (
          evidence &&
          (!evidenceDocumentMatches || censusDay(evidence.dischargeAt) !== target.dischargeDay)
        ) {
          return;
        }
        // The extra island-clock candidate must match this row's printed minute, not merely
        // another episode's discharge on the same census day. Exact episode targets stay exact.
        if (
          !target.encounterId &&
          correctedStamp(row.fechaEgreso, row.correctedDay, row.correctedTime).correctedDay !==
            target.dischargeDay &&
          evidence?.dischargeAt.slice(0, 16) !==
            encounterWallClockInRapaNui(row.fechaEgreso)?.slice(0, 16)
        )
          return;
        // The lookup selector guarantees RUN + episode; the guard above verifies metadata/status.
        const lookupStamp =
          !evidence && target.encounterId
            ? parseStatisticalEgresoInstant(
                String(lookup.egreso.dateDischarge ?? lookup.egreso.endPeriod ?? '').trim()
              )
            : null;
        if (!evidence && (!lookupStamp || lookupStamp.iso !== target.dischargeDay)) return;
        const enriched = {
          ...row,
          ...('personalRun' in target ? { run: target.personalRun ?? '' } : {}),
          encounterId,
          exactEpisodeVerification: 'verified' as const,
          ...(evidence
            ? {
                admissionDay: exactDay(evidence.admissionAt),
                admissionTime: exactTime(evidence.admissionAt),
                ...correctedEgresoFields(
                  exactDay(evidence.dischargeAt),
                  exactTime(evidence.dischargeAt)
                ),
              }
            : lookupStamp
              ? correctedEgresoFields(lookupStamp.calendarIso, lookupStamp.hhmm)
              : {}),
          ...('fromClinicalCrib' in target && target.fromClinicalCrib
            ? { fromClinicalCrib: true }
            : {}),
          ...(evidence?.isDead === undefined
            ? {}
            : { dischargeStatus: evidence.isDead ? ('Fallecido' as const) : ('Vivo' as const) }),
        };
        if (target.encounterId) {
          const verified = verifiedByRow.get(row) ?? [];
          if (!verified.some(entry => entry.encounterId === enriched.encounterId)) {
            verifiedByRow.set(row, [...verified, enriched]);
          }
        } else {
          enrichedByKey.set(key, enriched);
        }
      } catch {
        // Preserve discovery evidence, but never let it mutate an episode without exact proof.
      }
    })
  );

  return rows.map(withVerificationState);
};

export const enrichReportOnlyDischarges = async (
  rows: readonly EgresoReportRow[],
  reportDate: string,
  dependencies: ReportOnlyDischargeDependencies
): Promise<EgresoReportRow[]> => {
  const enriched = await enrichFromGestionCamas(rows, reportDate, dependencies);
  return dependencies.allReportDays && dependencies.lookupHospitalizations
    ? recoverHistoricalReportEpisodes(enriched, reportDate, {
        ...dependencies,
        lookupHospitalizations: dependencies.lookupHospitalizations,
        extractText: dependencies.extractText ?? extractPdfTextFromBuffer,
      })
    : enriched;
};
