/**
 * Parser for vital signs exposed by Ficha Médico's clinical-history report
 * (`getPatientEncounterHistoryReportServer`), projected by the extension as `vitalEvents`:
 *   - `vitalSignObsResume` (`LABEL`, `VALUE`, `PUBLISH_DATE`, `HCP_NAME`, `PRACTITIONER_ROLE`, `OBSERVATIONS`)
 *   - `evaluationInstrumentsResume` rows whose `FORM_NAME` matches `/signos?\s*vitales/i`
 *
 * Eloísa's Dec-2026 backend update can leave `encounterFormEntry` (`VITAL_SIGNS`) empty while
 * keeping vital-sign controls in the history report. Combining both sources mirrors
 * `mergeScaleSources` for Braden/Downton with zero extra requests to Eloísa.
 *
 * Clock contract (TIME-02): `vitalSignObsResume` stamps are already Rapa Nui wall clock
 * (`encounterWallClockInRapaNui`); explicit offsets/Z are converted to Rapa Nui.
 */

import type { PatientVitalSigns } from '@/types/domain/vitalSigns';
import { encounterWallClockInRapaNui } from './encounterWallClock';
import { FIELD_IDS, INSULIN_QUADRANT_IDS } from './parseVitalSigns';
import { str } from './parseEvaluationScales';

interface RawHistoryVitalObsItem {
  LABEL?: unknown;
  PARAMETER?: unknown;
  NAME?: unknown;
  VALUE?: unknown;
  PUBLISH_DATE?: unknown;
  PUBLISH_DATETIME?: unknown;
  HCP_NAME?: unknown;
  PRACTITIONER_ROLE?: unknown;
  HCPR_NAME?: unknown;
  HCPR_ROLE?: unknown;
  HCP_ROLE?: unknown;
  OBSERVATIONS?: unknown;
  OBSERVATION?: unknown;
  OBS?: unknown;
  ARCHIVED?: unknown;
  IS_CROSSED_OUT?: unknown;
}

interface RawHistoryVitalInstrumentItem {
  FORM_NAME?: unknown;
  LABEL?: unknown;
  VALUE?: unknown;
  MCAM_ID?: unknown;
  PUBLISH_DATE_HCP_NAME?: unknown;
  HCP_NAME?: unknown;
  PRACTITIONER_ROLE?: unknown;
  HCPR_NAME?: unknown;
  HCPR_ROLE?: unknown;
  HCP_ROLE?: unknown;
  ARCHIVED?: unknown;
  IS_CROSSED_OUT?: unknown;
}

interface RawHistoryVitalEvent {
  encounterEventId?: unknown;
  publishDatetime?: unknown;
  vitalSignObsResume?: unknown;
  evaluationInstrumentsResume?: unknown;
}

type VitalFieldKey =
  | 'bloodPressure'
  | 'systolic'
  | 'diastolic'
  | 'meanArterialPressure'
  | 'heartRate'
  | 'spo2'
  | 'temperature'
  | 'respiratoryRate'
  | 'painEva'
  | 'hgt'
  | 'insulinUnits'
  | 'insulinQuadrant'
  | 'observations';

const VITAL_FORM_RE = /signos?\s*vitales/i;
const PUBLISHED_LABEL_RE =
  /^(\d{1,2})-(\d{1,2})-(\d{4})\s+-\s+(\d{1,2}:\d{2}(?::\d{2})?)\s+-\s+(.+?)(?:\s+-\s+(.+))?$/;

const flag = (value: unknown): boolean =>
  value === true || value === 1 || /^(?:true|1|s|si|sí)$/i.test(str(value));

const roundedPam = (systolic: number | null, diastolic: number | null): number | null =>
  systolic != null && diastolic != null && systolic > 0 && diastolic > 0 && diastolic < systolic
    ? Math.round((systolic + 2 * diastolic) / 3)
    : null;

const normalizeLabel = (raw: string): string =>
  raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/[º°]/g, '')
    .replace(/₂/g, '2')
    .replace(/[.:/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const ALIAS_TABLE: ReadonlyArray<readonly [VitalFieldKey, readonly string[]]> = [
  ['bloodPressure', ['pa', 'presion', 'presion arterial', 'p arterial', 'ta', 'tension arterial']],
  [
    'systolic',
    [
      'pas',
      'presion sistolica',
      'presion arterial sistolica',
      'pa sistolica',
      'sistolica',
      'p arterial sistolica',
    ],
  ],
  [
    'diastolic',
    [
      'pad',
      'presion diastolica',
      'presion arterial diastolica',
      'pa diastolica',
      'diastolica',
      'p arterial diastolica',
    ],
  ],
  ['meanArterialPressure', ['pam', 'presion arterial media', 'presion media', 'pa media']],
  [
    'heartRate',
    [
      'fc',
      'frecuencia cardiaca',
      'fre cardiaca',
      'frec cardiaca',
      'pulso',
      'pulso arterial',
      'f cardiaca',
    ],
  ],
  [
    'spo2',
    [
      'sato2',
      'spo2',
      'saturacion',
      'saturacion o2',
      'saturacion de o2',
      'saturacion de oxigeno',
      'saturacion oxigeno',
      'sat o2',
    ],
  ],
  [
    'temperature',
    [
      't',
      'tax',
      'temp',
      'temperatura',
      't axilar',
      't ax',
      'temp axilar',
      'temperatura axilar',
      't bucal',
      'temperatura bucal',
      't oral',
      'temperatura oral',
      't rectal',
      'temperatura rectal',
      't timpanica',
      'temperatura timpanica',
      't otica',
      'temperatura otica',
      't oido',
      'temperatura oido',
    ],
  ],
  [
    'respiratoryRate',
    [
      'fr',
      'frecuencia respiratoria',
      'fre respiratoria',
      'frec respiratoria',
      'f respiratoria',
      'resp',
    ],
  ],
  [
    'painEva',
    [
      'eva',
      'escala visual analoga',
      'escala visual analoga eva',
      'escala eva',
      'dolor',
      'escala de dolor',
      'escala del dolor',
      'ena',
    ],
  ],
  ['hgt', ['hgt', 'hemoglucotest', 'glicemia', 'glicemia capilar', 'glucemia', 'glucemia capilar']],
  [
    'insulinUnits',
    [
      'insulina',
      'insulina rapida',
      'insulina cristalina',
      'insulina uic',
      'administracion insulina',
      'unidades insulina',
      'insulina sc',
    ],
  ],
  ['insulinQuadrant', ['cuadrante', 'cuadrante insulina', 'sitio puncion insulina']],
  ['observations', ['observaciones', 'observacion']],
];

const FIELD_BY_ALIAS = new Map<string, VitalFieldKey>();
for (const [key, aliases] of ALIAS_TABLE) {
  for (const alias of aliases) FIELD_BY_ALIAS.set(alias, key);
}

const FIELD_BY_MCAM_ID = new Map<string, VitalFieldKey>([
  ...FIELD_IDS.systolic.map(id => [id.toLowerCase(), 'systolic'] as const),
  ...FIELD_IDS.diastolic.map(id => [id.toLowerCase(), 'diastolic'] as const),
  ...FIELD_IDS.heartRate.map(id => [id.toLowerCase(), 'heartRate'] as const),
  ...FIELD_IDS.spo2.map(id => [id.toLowerCase(), 'spo2'] as const),
  ...FIELD_IDS.temperature.map(id => [id.toLowerCase(), 'temperature'] as const),
  ...FIELD_IDS.respiratoryRate.map(id => [id.toLowerCase(), 'respiratoryRate'] as const),
  ...FIELD_IDS.painEva.map(id => [id.toLowerCase(), 'painEva'] as const),
  ...FIELD_IDS.hgt.map(id => [id.toLowerCase(), 'hgt'] as const),
  ...FIELD_IDS.insulinUnits.map(id => [id.toLowerCase(), 'insulinUnits'] as const),
  ...INSULIN_QUADRANT_IDS.map(id => [id.toLowerCase(), 'insulinQuadrant'] as const),
  ['global_observaciones', 'observations'],
]);

const identifyField = (label: string, mcamId = ''): VitalFieldKey | null => {
  const byId = mcamId ? FIELD_BY_MCAM_ID.get(mcamId.toLowerCase()) : undefined;
  if (byId) return byId;
  const normalized = normalizeLabel(label);
  return normalized ? (FIELD_BY_ALIAS.get(normalized) ?? null) : null;
};

const parseNumericReading = (raw: string): number | null => {
  const match = raw.trim().match(/^-?\d+(?:[.,]\d+)?/);
  if (!match) return null;
  const parsed = Number(match[0].replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
};

const parseBloodPressure = (raw: string): { systolic: number; diastolic: number } | null => {
  const match = raw.trim().match(/^(\d{2,3})\s*\/\s*(\d{2,3})\b/);
  if (!match) return null;
  const systolic = Number(match[1]);
  const diastolic = Number(match[2]);
  if (
    !Number.isFinite(systolic) ||
    !Number.isFinite(diastolic) ||
    systolic <= 0 ||
    diastolic <= 0 ||
    diastolic >= systolic
  ) {
    return null;
  }
  return { systolic, diastolic };
};

const wallClockParts = (
  raw: string
): { recordedDate: string; recordedAt: string; sortKey: string } | null => {
  const stamp = encounterWallClockInRapaNui(raw);
  if (!stamp) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(stamp);
  if (!match) return null;
  const [, yyyy, mm, dd, hh, mi] = match;
  return {
    recordedDate: `${yyyy}-${mm}-${dd}`,
    recordedAt: `${dd}-${mm}-${yyyy} ${hh}:${mi}`,
    sortKey: `${yyyy}-${mm}-${dd}T${hh}:${mi}`,
  };
};

interface VitalBucket {
  recordedDate: string;
  recordedAt: string;
  sortKey: string;
  eventId: string;
  systolic: number | null;
  diastolic: number | null;
  explicitPam: number | null;
  heartRate: number | null;
  spo2: number | null;
  temperature: number | null;
  respiratoryRate: number | null;
  painEva: number | null;
  hgt: number | null;
  insulinUnits: number | null;
  insulinQuadrant: string | null;
  observations: string | null;
  author: string;
  authorRole: string;
}

const applyFieldReading = (bucket: VitalBucket, field: VitalFieldKey, rawValue: string): void => {
  const value = rawValue.replace(/[.:]+$/, '').trim();
  if (!value || /^[-–—n/a]+$/i.test(value)) return;
  if (field === 'bloodPressure') {
    const bp = parseBloodPressure(value);
    if (bp) {
      bucket.systolic = bp.systolic;
      bucket.diastolic = bp.diastolic;
    }
    return;
  }
  if (field === 'insulinQuadrant') {
    bucket.insulinQuadrant = value;
    return;
  }
  if (field === 'observations') {
    bucket.observations = value;
    return;
  }
  const numeric = parseNumericReading(value);
  if (numeric == null) return;
  if (field === 'meanArterialPressure') {
    bucket.explicitPam = Math.round(numeric);
    return;
  }
  bucket[field] = numeric;
};

const hasAnyReading = (record: PatientVitalSigns): boolean =>
  record.meanArterialPressure != null ||
  record.systolic != null ||
  record.diastolic != null ||
  record.heartRate != null ||
  record.spo2 != null ||
  record.temperature != null ||
  record.respiratoryRate != null ||
  record.painEva != null ||
  record.hgt != null ||
  record.insulinUnits != null ||
  !!record.insulinQuadrant;

/** Parse slimmed history `vitalEvents` into `PatientVitalSigns[]`, sorted most-recent-first. */
export const parseHistoryVitalSigns = (rawEvents: unknown): PatientVitalSigns[] => {
  const events: RawHistoryVitalEvent[] = Array.isArray(rawEvents)
    ? (rawEvents as RawHistoryVitalEvent[])
    : [];
  const buckets = new Map<string, VitalBucket>();
  const eventBucketKeys = new Map<string, Set<string>>();

  const getBucket = (
    parts: { recordedDate: string; recordedAt: string; sortKey: string },
    eventId: string,
    author: string,
    authorRole: string
  ): VitalBucket => {
    const key = `${parts.recordedDate}|${parts.recordedAt}|${eventId}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        recordedDate: parts.recordedDate,
        recordedAt: parts.recordedAt,
        sortKey: parts.sortKey,
        eventId,
        systolic: null,
        diastolic: null,
        explicitPam: null,
        heartRate: null,
        spo2: null,
        temperature: null,
        respiratoryRate: null,
        painEva: null,
        hgt: null,
        insulinUnits: null,
        insulinQuadrant: null,
        observations: null,
        author: '',
        authorRole: '',
      };
      buckets.set(key, bucket);
    }
    if (eventId) {
      const keys = eventBucketKeys.get(eventId) ?? new Set<string>();
      keys.add(key);
      eventBucketKeys.set(eventId, keys);
    }
    if (!bucket.author && author) bucket.author = author;
    if (!bucket.authorRole && authorRole) bucket.authorRole = authorRole;
    return bucket;
  };

  for (const event of events) {
    if (!event) continue;
    const eventId = str(event.encounterEventId);
    const eventPublish = str(event.publishDatetime);

    const obsItems: RawHistoryVitalObsItem[] = Array.isArray(event.vitalSignObsResume)
      ? (event.vitalSignObsResume as RawHistoryVitalObsItem[])
      : [];
    for (const item of obsItems) {
      if (!item || flag(item.ARCHIVED) || flag(item.IS_CROSSED_OUT)) continue;
      const label = str(item.LABEL || item.PARAMETER || item.NAME);
      const field = identifyField(label);
      const value = str(item.VALUE);
      const obs = str(item.OBSERVATIONS || item.OBSERVATION || item.OBS);
      if (!field && !obs) continue;
      const parts = wallClockParts(
        str(item.PUBLISH_DATE) || str(item.PUBLISH_DATETIME) || eventPublish
      );
      if (!parts) continue;
      const bucket = getBucket(
        parts,
        eventId,
        str(item.HCP_NAME),
        str(item.PRACTITIONER_ROLE || item.HCPR_NAME || item.HCPR_ROLE || item.HCP_ROLE)
      );
      if (field && value) applyFieldReading(bucket, field, value);
      if (obs && !bucket.observations) bucket.observations = obs;
    }

    const formItems: RawHistoryVitalInstrumentItem[] = Array.isArray(
      event.evaluationInstrumentsResume
    )
      ? (event.evaluationInstrumentsResume as RawHistoryVitalInstrumentItem[])
      : [];
    for (const item of formItems) {
      if (!item || flag(item.ARCHIVED) || flag(item.IS_CROSSED_OUT)) continue;
      const formName = str(item.FORM_NAME);
      if (formName && !VITAL_FORM_RE.test(formName)) continue;
      const field = identifyField(str(item.LABEL), str(item.MCAM_ID));
      const value = str(item.VALUE);
      if (!field || !value) continue;

      const published = PUBLISHED_LABEL_RE.exec(str(item.PUBLISH_DATE_HCP_NAME));
      const rawClock = published
        ? `${published[1]}-${published[2]}-${published[3]} ${published[4]}`
        : eventPublish;
      const parts = wallClockParts(rawClock);
      if (!parts) continue;

      const author = str(item.HCP_NAME) || str(published?.[5]);
      const role =
        str(item.PRACTITIONER_ROLE || item.HCPR_NAME || item.HCPR_ROLE || item.HCP_ROLE) ||
        str(published?.[6]);
      const bucket = getBucket(parts, eventId, author, role);
      applyFieldReading(bucket, field, value);
    }
  }

  const records: Array<{ sortKey: string; record: PatientVitalSigns }> = [];
  for (const bucket of buckets.values()) {
    const { eventId } = bucket;
    const stableSourceEventId =
      eventId && eventBucketKeys.get(eventId)?.size !== 1
        ? `${eventId}@${bucket.recordedAt}`
        : eventId;

    const record: PatientVitalSigns = {
      ...(stableSourceEventId ? { sourceEventId: stableSourceEventId } : {}),
      recordedDate: bucket.recordedDate,
      recordedAt: bucket.recordedAt,
      meanArterialPressure:
        roundedPam(bucket.systolic, bucket.diastolic) ?? bucket.explicitPam ?? null,
      systolic: bucket.systolic,
      diastolic: bucket.diastolic,
      heartRate: bucket.heartRate,
      spo2: bucket.spo2,
      temperature: bucket.temperature,
      respiratoryRate: bucket.respiratoryRate,
      painEva: bucket.painEva,
      hgt: bucket.hgt,
      insulinUnits: bucket.insulinUnits,
      insulinQuadrant: bucket.insulinQuadrant,
      observations: bucket.observations,
      author: bucket.author,
      authorRole: bucket.authorRole,
    };
    if (!hasAnyReading(record)) continue;
    records.push({ sortKey: bucket.sortKey, record });
  }

  return records
    .sort((left, right) => right.sortKey.localeCompare(left.sortKey))
    .map(entry => entry.record);
};

const fillMissingVitals = (
  primary: PatientVitalSigns,
  secondary: PatientVitalSigns
): PatientVitalSigns => {
  const systolic = primary.systolic ?? secondary.systolic;
  const diastolic = primary.diastolic ?? secondary.diastolic;
  return {
    ...primary,
    systolic,
    diastolic,
    meanArterialPressure:
      primary.meanArterialPressure ??
      roundedPam(systolic, diastolic) ??
      secondary.meanArterialPressure ??
      null,
    heartRate: primary.heartRate ?? secondary.heartRate,
    spo2: primary.spo2 ?? secondary.spo2,
    temperature: primary.temperature ?? secondary.temperature,
    respiratoryRate: primary.respiratoryRate ?? secondary.respiratoryRate,
    painEva: primary.painEva ?? secondary.painEva,
    hgt: primary.hgt ?? secondary.hgt,
    insulinUnits: primary.insulinUnits ?? secondary.insulinUnits,
    insulinQuadrant: primary.insulinQuadrant ?? secondary.insulinQuadrant,
    observations: primary.observations ?? secondary.observations,
    author: primary.author || secondary.author,
    authorRole: primary.authorRole || secondary.authorRole,
  };
};

/**
 * Union `encounterFormEntry` (`VITAL_SIGNS`) and history (`vitalEvents`) readings.
 * Prefer event identity. Only use the minute for a unique pair missing at least one id.
 * The form reading stays authoritative while history fills any missing parameters.
 */
export const mergeVitalSources = (
  formVitals: PatientVitalSigns[],
  historyVitals: PatientVitalSigns[]
): PatientVitalSigns[] => {
  if (historyVitals.length === 0) return formVitals;
  if (formVitals.length === 0) return historyVitals;

  const merged = [...formVitals];
  const stamp = (r: PatientVitalSigns) => `${r.recordedDate}|${r.recordedAt}`;
  const id = (r: PatientVitalSigns) => r.sourceEventId?.trim();
  const uniqueIndex = (rows: PatientVitalSigns[], key: typeof id) => {
    const index = new Map<string, number>();
    rows.forEach((row, i) => {
      const value = key(row);
      if (value) index.set(value, index.has(value) ? -1 : i);
    });
    return index;
  };
  const formsById = uniqueIndex(formVitals, id);
  const formsByStamp = uniqueIndex(formVitals, stamp);
  const historyById = uniqueIndex(historyVitals, id);
  const historyByStamp = uniqueIndex(historyVitals, stamp);

  for (const incoming of historyVitals) {
    const eventId = id(incoming);
    let index = eventId ? formsById.get(eventId) : undefined;
    if (eventId && historyById.get(eventId) === -1) index = -1;
    if (index === undefined && historyByStamp.get(stamp(incoming)) !== -1) {
      const at = formsByStamp.get(stamp(incoming));
      const form = at == null ? undefined : formVitals[at];
      // A minute-only match must never consume a form reserved by an exact id elsewhere.
      if (form) {
        const formId = id(form);
        if (!formId || (!eventId && !historyById.has(formId))) index = at;
      }
    }
    const existing = index == null ? undefined : merged[index];
    if (index != null && existing) merged[index] = fillMissingVitals(existing, incoming);
    else merged.push(incoming);
  }

  return merged.sort((left, right) =>
    `${right.recordedDate}|${right.recordedAt}`.localeCompare(
      `${left.recordedDate}|${left.recordedAt}`
    )
  );
};
