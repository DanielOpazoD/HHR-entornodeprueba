import type { PatientData } from '@/types/domain/patient';

/**
 * View-model for the census "Scores" column (nursing risk scales). Pure and testable: given the
 * patient and the census day it derives what the cell and detail modal display. Eloísa owns the
 * visible risk classification; HHR's local rules continue to own planned care and reapplication
 * cadence ("faltan X días" → "Reaplicar hoy" → "Vencida hace X días").
 */

import {
  assessBraden,
  bradenReapplicationStatus,
  type BradenAssessment,
  type ReapplicationStatus,
  type ReapplicationUrgency,
} from '@/features/census/domain/bradenRisk';
import type {
  BradenRiskLevel,
  EvaluationScaleApplicationEvidence,
  EvaluationScoreEntry,
  ImportedCudyr,
  PatientEvaluationScores,
} from '@/types/domain/evaluationScores';
import { importedCudyrBelongsToCensus } from '@/domain/evaluationScales/importedCudyr';
import { evaluationScaleStampInRapaNui } from '@/features/census/domain/evaluationScaleClock';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { foldSearchText, removeAccents } from '@/utils/stringUtils';

/**
 * Maps the severity classification reported by Eloísa to the three visual risk bands used by HHR.
 * The original source label remains authoritative and is displayed verbatim; this mapper only
 * selects its color family. It must not be used to derive reapplication cadence.
 */
const parseSourceRiskLevel = (severity: string | null): BradenRiskLevel | null => {
  const value = foldSearchText(severity ?? '');

  if (value.includes('alto') || value.includes('sever')) return 'alto';
  if (value.includes('medio') || value.includes('moderad')) return 'medio';
  if (value.includes('bajo') || value.includes('leve') || value.includes('sin riesgo'))
    return 'bajo';
  return null;
};

export interface BradenCellModel {
  entry: EvaluationScoreEntry;
  application: EvaluationScaleApplicationEvidence;
  total: number;
  /** Eloísa classification used only for the visible label and color. */
  displayLevel: BradenRiskLevel | null;
  severityLabel: string;
  /** Local HHR assessment used only for care planning and reapplication cadence. */
  assessment: BradenAssessment;
  /** Short in-cell countdown chip, e.g. "5d" | "hoy" | "-2d". */
  chipCountdown: string;
  /** Full countdown sentence for the detail view, e.g. "Faltan 5 días para repetir la escala". */
  countdownLabel: string;
}

export interface DowntonCellModel {
  entry: EvaluationScoreEntry;
  application: EvaluationScaleApplicationEvidence;
  total: number;
  /** Eloísa classification used only for the visible label and color. */
  displayLevel: BradenRiskLevel | null;
  severityLabel: string;
  /** Reapplication follows the same cadence as Braden (bajo 7d · medio 3d · alto diario). */
  reapplication: ReapplicationStatus | null;
  chipCountdown: string | null;
  countdownLabel: string | null;
}

/** CUDYR (CRD) result imported from the official Gestión de Camas work list. */
export interface CudyrCellModel {
  entry: ImportedCudyr;
  category: string;
  /** First letter of the category (A/B/C/D) — drives the chip color. Null if not A–D. */
  band: 'A' | 'B' | 'C' | 'D' | null;
}

export interface ScoresCellModel {
  hasAny: boolean;
  braden: BradenCellModel | null;
  downton: DowntonCellModel | null;
  cudyr: CudyrCellModel | null;
  /** Unified stay history (most-recent-first) for the detail modal's risk timeline. */
  history: EvaluationScoreEntry[];
}

const DAYS_PER_YEAR = 365.2425;

/**
 * Completed years in a stored age text, honouring its leading unit: "29d" → 0, "3m 8d" → 0,
 * "20m" → 1, "2a 4m" → 2, "45a" / "45 años" / "45" → 45. Empty or unreadable text ("RN") → null.
 */
const completedYearsFromAgeText = (age: string | undefined): number | null => {
  const parts = (age ?? '')
    .trim()
    .toLowerCase()
    .match(/^(\d+)\s*([^\d\s,]*)/);
  if (!parts) return null;
  const [, digits = '', unitText = ''] = parts;
  const amount = Number(digits);
  const unit = unitText.replace(/[().]/g, '');
  if (/^(?:a|años?)?$/.test(unit)) return amount;
  if (/^m(?:es|eses)?$/.test(unit)) return Math.floor(amount / 12);
  if (/^d(?:[ií]as?)?$/.test(unit)) return Math.floor(amount / DAYS_PER_YEAR);
  return null;
};

const ZONED_INSTANT = /T.*(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Year, month and day of a stored date, or null when that day does not exist. A calendar date
 * keeps its label; an instant with a zone is read on the Rapa Nui calendar (TIME-02).
 */
const calendarDayParts = (value: string): [number, number, number] | null => {
  const text = value.trim();
  const instant = ZONED_INSTANT.test(text) ? new Date(text) : null;
  if (instant && Number.isNaN(instant.getTime())) return null;
  const [written = ''] = text.split('T');
  const day = instant ? getClinicalCalendarDateISO(instant) : written;
  const [, yearText = '', monthText = '', dateText = ''] =
    /^(\d{4})-(\d{2})-(\d{2})$/.exec(day) ?? [];
  const [year, month, date] = [Number(yearText), Number(monthText), Number(dateText)];
  const check = new Date(Date.UTC(year, month - 1, date));
  const exists =
    check.getUTCFullYear() === year &&
    check.getUTCMonth() === month - 1 &&
    check.getUTCDate() === date;
  return yearText && exists ? [year, month, date] : null;
};

/** Age in years at `referenceDate`: a birth date that exists when available, else the stored age text. */
export const resolveAgeYears = (patient: PatientData, referenceDate: string): number | null => {
  const born = patient.birthDate ? calendarDayParts(patient.birthDate) : null;
  const reference = calendarDayParts(referenceDate);
  if (born && reference) {
    const [bornYear, bornMonth, bornDate] = born;
    const [year, month, date] = reference;
    const beforeBirthday = month < bornMonth || (month === bornMonth && date < bornDate);
    const years = year - bornYear - (beforeBirthday ? 1 : 0);
    if (years >= 0) return years;
  }
  return completedYearsFromAgeText(patient.age);
};

const plural = (n: number, singular: string, pluralForm: string): string =>
  `${n} ${n === 1 ? singular : pluralForm}`;

const buildCountdownLabel = (daysUntilDue: number, urgency: ReapplicationUrgency): string => {
  if (urgency === 'due') return 'Reaplicar hoy';
  if (urgency === 'overdue')
    return `Vencida hace ${plural(Math.abs(daysUntilDue), 'día', 'días')} — reaplicar`;
  return `${daysUntilDue === 1 ? 'Falta' : 'Faltan'} ${plural(daysUntilDue, 'día', 'días')} para repetir la escala`;
};

const countdown = ({ daysUntilDue, urgency }: ReapplicationStatus) => ({
  chipCountdown: urgency === 'due' ? 'hoy' : `${daysUntilDue}d`,
  countdownLabel: buildCountdownLabel(daysUntilDue, urgency),
});

/** Preserve the existing Downton reapplication behavior independently from presentation. */
const parseDowntonCadenceLevel = (severity: string | null): BradenRiskLevel | null => {
  const value = (severity ?? '').toLowerCase();
  if (value.includes('alto')) return 'alto';
  if (value.includes('medio') || value.includes('moderado')) return 'medio';
  if (value.includes('bajo')) return 'bajo';
  return null;
};

const applicationEvidence = (entry: EvaluationScoreEntry): EvaluationScaleApplicationEvidence =>
  entry.latestApplication ?? {
    recordedDate: entry.recordedDate,
    recordedAt: entry.recordedAt,
    ...(entry.author ? { author: entry.author } : {}),
    ...(entry.authorRole ? { authorRole: entry.authorRole } : {}),
    ...(entry.archived ? { archived: true } : {}),
  };

const clockParts = (
  value: string
): { minute: string; seconds: number; hasSeconds: boolean } | null => {
  const match = value.match(/(?:^|[T\s])(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? '0');
  if (hour > 23 || minute > 59 || second > 59) return null;
  return {
    minute: `${String(hour).padStart(2, '0')}:${match[2]}`,
    seconds: hour * 3600 + minute * 60 + second,
    hasSeconds: match[3] != null,
  };
};

const normalizedProfessional = (value: string | undefined): string =>
  removeAccents(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const professionalsAreCompatible = (
  left: EvaluationScoreEntry,
  right: EvaluationScoreEntry
): boolean => {
  const a = normalizedProfessional(left.author);
  const b = normalizedProfessional(right.author);
  return !a || !b || a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
};

const itemAnswers = (entry: EvaluationScoreEntry): Map<string, string> =>
  new Map((entry.items ?? []).map(item => [item.id, JSON.stringify([item.value, item.valueName])]));

const itemPayloadsAreCompatible = (
  left: EvaluationScoreEntry,
  right: EvaluationScoreEntry
): boolean => {
  const leftAnswers = itemAnswers(left);
  const rightAnswers = itemAnswers(right);
  if (leftAnswers.size === 0 || rightAnswers.size === 0) return true;
  const [smaller, larger] =
    leftAnswers.size <= rightAnswers.size
      ? [leftAnswers, rightAnswers]
      : [rightAnswers, leftAnswers];
  return [...smaller].every(([id, answer]) => larger.get(id) === answer);
};

const sameStableApplication = (left: EvaluationScoreEntry, right: EvaluationScoreEntry): boolean =>
  left.encounterEventId > 0 && left.encounterEventId === right.encounterEventId;

const sameCrossSourceApplication = (
  left: EvaluationScoreEntry,
  right: EvaluationScoreEntry
): boolean => {
  if (
    left.code !== right.code ||
    left.recordedDate !== right.recordedDate ||
    left.total !== right.total
  )
    return false;
  if (left.severity != null && right.severity != null && left.severity !== right.severity)
    return false;

  const leftClock = clockParts(left.recordedAt);
  const rightClock = clockParts(right.recordedAt);
  if (!leftClock || !rightClock || leftClock.minute !== rightClock.minute) return false;

  const exactClock =
    leftClock.hasSeconds && rightClock.hasSeconds && leftClock.seconds === rightClock.seconds;
  // Distintos formularios pueden atribuir una misma aplicación a profesionales diferentes.
  // Si cambian los segundos se conservan ambas evaluaciones.
  if (exactClock) {
    return sameStableApplication(left, right) && itemPayloadsAreCompatible(left, right);
  }

  // Resumen omits seconds while Historial preserves them. Professional compatibility keeps this
  // deliberately broader minute match from joining two real applications by different nurses.
  return leftClock.hasSeconds !== rightClock.hasSeconds && professionalsAreCompatible(left, right);
};

const mergeHistoryCopies = (
  left: EvaluationScoreEntry,
  right: EvaluationScoreEntry
): EvaluationScoreEntry => {
  const leftPrecise = clockParts(left.recordedAt)?.hasSeconds === true;
  const rightPrecise = clockParts(right.recordedAt)?.hasSeconds === true;
  const preferred = rightPrecise && !leftPrecise ? right : left;
  const complement = preferred === left ? right : left;
  return {
    ...preferred,
    author: preferred.author || complement.author,
    authorRole: preferred.authorRole || complement.authorRole,
    severity: preferred.severity ?? complement.severity,
    archived: Boolean(preferred.archived && complement.archived),
  };
};

/** Defensive migration for histories stored before Resumen/Historial minute matching was added. */
export const dedupeScoreHistory = (entries: EvaluationScoreEntry[]): EvaluationScoreEntry[] => {
  const deduped: EvaluationScoreEntry[] = [];
  const buckets = new Map<string, number[]>();
  for (const entry of entries) {
    const clock = clockParts(entry.recordedAt);
    if (!clock) {
      deduped.push(entry);
      continue;
    }
    const bucketKey = `${entry.code}|${entry.recordedDate}|${entry.total ?? ''}|${clock.minute}`;
    const candidateIndices = buckets.get(bucketKey);
    const duplicateIndex = candidateIndices?.find(idx => {
      const candidate = deduped[idx];
      return candidate !== undefined && sameCrossSourceApplication(candidate, entry);
    });
    const existing = duplicateIndex !== undefined ? deduped[duplicateIndex] : undefined;
    if (duplicateIndex === undefined || !existing) {
      const nextIndex = deduped.length;
      deduped.push(entry);
      if (candidateIndices) candidateIndices.push(nextIndex);
      else buckets.set(bucketKey, [nextIndex]);
    } else {
      deduped[duplicateIndex] = mergeHistoryCopies(existing, entry);
    }
  }
  return deduped;
};

const applicationSortKey = (evidence: EvaluationScaleApplicationEvidence): number => {
  const day = evidence.recordedDate.replace(/-/g, '');
  const clock = evidence.recordedAt.match(/(?:^|[T\s])(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  const time = clock
    ? `${String(Number(clock[1])).padStart(2, '0')}${clock[2]}${clock[3] ?? '00'}`
    : '000000';
  const key = Number(`${day}${time}`);
  return Number.isSafeInteger(key) ? key : 0;
};

const latestApplicationEvidence = (
  entry: EvaluationScoreEntry,
  history: EvaluationScoreEntry[]
): EvaluationScaleApplicationEvidence => {
  let latest = applicationEvidence(entry);
  if (!history.length) return latest;
  let latestKey = applicationSortKey(latest);
  // La última aplicación completa fija el plazo, aunque el resumen muestre otro puntaje.
  for (const candidate of history) {
    if (candidate.code !== entry.code || candidate.total == null) continue;
    const evidence = applicationEvidence(candidate);
    const key = applicationSortKey(evidence);
    if (key > latestKey) {
      latest = evidence;
      latestKey = key;
    }
  }
  return latest;
};

/** Day and clock of an application on the hospital clock; its stored value stays as printed. */
const inRapaNui = <T extends { recordedDate: string; recordedAt: string }>(value: T): T => {
  const stamp = evaluationScaleStampInRapaNui(value.recordedAt);
  return stamp ? { ...value, recordedDate: stamp.slice(0, 10), recordedAt: stamp } : value;
};

const scaleInRapaNui = (entry: EvaluationScoreEntry): EvaluationScoreEntry => ({
  ...inRapaNui(entry),
  ...(entry.latestApplication && { latestApplication: inRapaNui(entry.latestApplication) }),
});

const scoresCellModelCache = new WeakMap<PatientEvaluationScores, Map<string, ScoresCellModel>>();

const computeScoresCellModel = (
  patient: PatientData,
  stored: PatientEvaluationScores,
  censusIsoDay: string,
  nursingScalesVisible: boolean
): ScoresCellModel => {
  let cudyr: CudyrCellModel | null = null;
  const importedCudyr = stored.cudyr;
  const category = importedCudyr?.category.trim().toUpperCase();
  if (
    importedCudyr &&
    importedCudyrBelongsToCensus(importedCudyr, censusIsoDay) &&
    category &&
    /^[A-D][1-3]$/.test(category)
  ) {
    const first = category.charAt(0);
    cudyr = {
      entry: importedCudyr,
      category,
      band: first === 'A' || first === 'B' || first === 'C' || first === 'D' ? first : null,
    };
  }

  if (!nursingScalesVisible || (!stored.braden && !stored.downton && !stored.history?.length)) {
    return {
      hasAny: cudyr != null,
      braden: null,
      downton: null,
      cudyr,
      history: [],
    };
  }

  // Braden and Downton keep the mainland clock Eloísa printed (TIME-02); CUDYR reads its own.
  const bradenEntry = stored.braden && scaleInRapaNui(stored.braden);
  const downtonEntry = stored.downton && scaleInRapaNui(stored.downton);
  // Defensive filter for records persisted before census-day bounded histories were introduced.
  const history = dedupeScoreHistory(
    (stored.history ?? [])
      .map(scaleInRapaNui)
      .filter(
        entry =>
          !/^\d{4}-\d{2}-\d{2}$/.test(entry.recordedDate) || entry.recordedDate <= censusIsoDay
      )
  );

  let braden: BradenCellModel | null = null;
  const ageYears = bradenEntry?.total != null ? resolveAgeYears(patient, censusIsoDay) : null;
  if (bradenEntry?.total != null && ageYears != null) {
    const application = latestApplicationEvidence(bradenEntry, history);
    const assessment = assessBraden(
      bradenEntry.total,
      ageYears,
      application.recordedDate,
      censusIsoDay
    );
    const sourceSeverity = bradenEntry.severity?.trim() ?? '';
    braden = {
      entry: bradenEntry,
      application,
      total: bradenEntry.total,
      displayLevel: sourceSeverity ? parseSourceRiskLevel(sourceSeverity) : assessment.riskLevel,
      severityLabel: sourceSeverity || assessment.conducta.riskLabel,
      assessment,
      ...countdown(assessment.reapplication),
    };
  }

  let downton: DowntonCellModel | null = null;
  if (downtonEntry?.total != null) {
    const application = latestApplicationEvidence(downtonEntry, history);
    const cadenceLevel = parseDowntonCadenceLevel(downtonEntry.severity);
    // Downton reapplies with the SAME cadence as Braden by risk level (bajo 7d · medio 3d · alto 1d).
    const reapplication = cadenceLevel
      ? bradenReapplicationStatus(application.recordedDate, cadenceLevel, censusIsoDay)
      : null;
    downton = {
      entry: downtonEntry,
      application,
      total: downtonEntry.total,
      displayLevel: parseSourceRiskLevel(downtonEntry.severity),
      severityLabel: downtonEntry.severity?.trim() ?? '',
      reapplication,
      ...(reapplication ? countdown(reapplication) : { chipCountdown: null, countdownLabel: null }),
    };
  }

  return {
    hasAny: braden != null || downton != null || cudyr != null || history.length > 0,
    braden,
    downton,
    cudyr,
    history,
  };
};

const EMPTY_SCORES_CELL_MODEL: ScoresCellModel = Object.freeze({
  hasAny: false,
  braden: null,
  downton: null,
  cudyr: null,
  history: [],
});

export const buildScoresCellModel = (
  patient: PatientData,
  censusIsoDay: string,
  nursingScalesVisible = true
): ScoresCellModel => {
  const stored = patient.evaluationScores;
  if (!stored) return EMPTY_SCORES_CELL_MODEL;

  const cacheKey = `${censusIsoDay}|${nursingScalesVisible ? '1' : '0'}|${patient.birthDate ?? ''}|${patient.age ?? ''}`;
  let byContext = scoresCellModelCache.get(stored);
  const cached = byContext?.get(cacheKey);
  if (cached) return cached;

  const model = computeScoresCellModel(patient, stored, censusIsoDay, nursingScalesVisible);
  if (!byContext) {
    byContext = new Map();
    scoresCellModelCache.set(stored, byContext);
  }
  byContext.set(cacheKey, model);
  return model;
};
