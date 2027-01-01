import {
  CLINICAL_SYNC_CHECKPOINT_VERSION,
  CLINICAL_SYNC_COMPATIBLE_CHECKPOINT_VERSIONS,
  CLINICAL_SYNC_FINGERPRINT_VERSION,
  type ClinicalSyncCheckpoint,
  type ClinicalSyncFactCheckpoint,
  type ClinicalSyncSource,
  type ClinicalSyncSourceCheckpoint,
} from '@/types/domain/clinicalSync';

const MAX_CHECKPOINT_FACTS_PER_SOURCE = 128;

export interface ClinicalSourceFact {
  /** Stable source id when available. Falls back to the content fingerprint. */
  sourceId?: string | number | null;
  /** Non-identifying ordering key such as an event id or ISO timestamp. */
  watermark?: string | number | null;
  value: unknown;
}

export interface ClinicalIncrementalMetrics {
  received: number;
  newFacts: number;
  duplicates: number;
  corrections: number;
}

export const canonicalizeClinicalValue = (value: unknown): string => {
  if (value === undefined) return 'undefined';
  if (value == null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalizeClinicalValue).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => `${JSON.stringify(key)}:${canonicalizeClinicalValue(item)}`)
    .join(',')}}`;
};

export const clinicalValuesEqual = (left: unknown, right: unknown): boolean =>
  canonicalizeClinicalValue(left) === canonicalizeClinicalValue(right);

/** Compact deterministic hash. It is an identity key, not a security primitive. */
export const fingerprint = (value: unknown): string => {
  const input = canonicalizeClinicalValue(value);
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `v${CLINICAL_SYNC_FINGERPRINT_VERSION}-${(hash >>> 0).toString(36)}`;
};

const normalizeWatermark = (watermark: ClinicalSourceFact['watermark']): string =>
  watermark == null ? '' : String(watermark);

const toFactCheckpoint = (fact: ClinicalSourceFact): ClinicalSyncFactCheckpoint => {
  const valueFingerprint = fingerprint(fact.value);
  const watermark = normalizeWatermark(fact.watermark);
  return {
    identity: fingerprint(
      fact.sourceId != null && String(fact.sourceId).trim() !== ''
        ? { sourceId: String(fact.sourceId) }
        : { fallback: valueFingerprint }
    ),
    fingerprint: valueFingerprint,
    ...(watermark ? { watermark } : {}),
  };
};

const compareWatermarks = (left: string, right: string): number => {
  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (left !== '' && right !== '' && Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return leftNumber - rightNumber;
  }
  return left.localeCompare(right);
};

const isCompatibleCheckpoint = (
  checkpoint: ClinicalSyncCheckpoint | undefined
): checkpoint is ClinicalSyncCheckpoint =>
  checkpoint != null &&
  CLINICAL_SYNC_COMPATIBLE_CHECKPOINT_VERSIONS.includes(checkpoint.version) &&
  checkpoint.fingerprintVersion === CLINICAL_SYNC_FINGERPRINT_VERSION;

const FINGERPRINT_PREFIX = `v${CLINICAL_SYNC_FINGERPRINT_VERSION}-`;

const stripPrefix = (value: string): string =>
  value.startsWith(FINGERPRINT_PREFIX) ? value.slice(FINGERPRINT_PREFIX.length) : value;

const packFact = (fact: ClinicalSyncFactCheckpoint): string =>
  `${stripPrefix(fact.identity)}|${stripPrefix(fact.fingerprint)}|${fact.watermark ?? ''}`;

const unpackFact = (packed: string): ClinicalSyncFactCheckpoint | null => {
  const [identity, fingerprintPart, ...rest] = packed.split('|');
  if (!identity || !fingerprintPart) return null;
  const watermark = rest.join('|');
  return {
    identity: `${FINGERPRINT_PREFIX}${identity}`,
    fingerprint: `${FINGERPRINT_PREFIX}${fingerprintPart}`,
    ...(watermark ? { watermark } : {}),
  };
};

/** Lee los hechos de una fuente aceptando la forma v3 (packed) y la legada v2. */
export const readSourceCheckpointFacts = (
  source: ClinicalSyncSourceCheckpoint | undefined
): ClinicalSyncFactCheckpoint[] => {
  if (!source) return [];
  if (source.packedFacts) {
    return source.packedFacts
      .map(unpackFact)
      .filter((fact): fact is ClinicalSyncFactCheckpoint => fact !== null);
  }
  return source.facts ?? [];
};

const sameSourceCheckpoint = (
  left: ClinicalSyncSourceCheckpoint | undefined,
  right: ClinicalSyncSourceCheckpoint
): boolean =>
  left?.watermark === right.watermark &&
  left?.lastFullValidationAt === right.lastFullValidationAt &&
  left?.lastFullValidationLookbackDays === right.lastFullValidationLookbackDays &&
  left?.lastFullValidationAttemptAt === right.lastFullValidationAttemptAt &&
  left?.lastFullValidationAttemptLookbackDays === right.lastFullValidationAttemptLookbackDays &&
  left?.packedFacts !== undefined &&
  left.packedFacts.length === (right.packedFacts?.length ?? 0) &&
  left.packedFacts.every((fact, index) => fact === right.packedFacts?.[index]);

export const mergeClinicalSourceCheckpoint = (
  checkpoint: ClinicalSyncCheckpoint | undefined,
  source: ClinicalSyncSource,
  facts: ClinicalSourceFact[],
  options: {
    fullValidationAt?: string;
    fullValidationAttemptAt?: string;
    fullValidationLookbackDays?: number;
  } = {}
): {
  checkpoint: ClinicalSyncCheckpoint;
  changed: boolean;
  metrics: ClinicalIncrementalMetrics;
} => {
  const compatible = isCompatibleCheckpoint(checkpoint);
  const previous = compatible ? checkpoint.sources[source] : undefined;
  const merged = new Map(readSourceCheckpointFacts(previous).map(fact => [fact.identity, fact]));
  const incoming = new Map<string, ClinicalSyncFactCheckpoint>();
  const watermarks: string[] = [];
  for (const fact of facts) {
    const item = toFactCheckpoint(fact);
    const prior = incoming.get(item.identity);
    const watermark = item.watermark ?? '';
    if (!prior || compareWatermarks(watermark, prior.watermark ?? '') >= 0) {
      incoming.set(item.identity, item);
    }
    if (watermark) watermarks.push(watermark);
  }

  // Vitals can mix numeric event IDs and date fallbacks. Keep their existing sort and tie order.
  const newest = watermarks.sort((a, b) => compareWatermarks(b, a))[0];
  const latestWatermark =
    !newest || (previous?.watermark && compareWatermarks(previous.watermark, newest) >= 0)
      ? previous?.watermark
      : newest;
  const metrics = {
    received: facts.length,
    newFacts: 0,
    duplicates: facts.length - incoming.size,
    corrections: 0,
  };
  for (const [id, item] of incoming) {
    const prior = merged.get(id);
    if (!prior) metrics.newFacts += 1;
    else if (prior.fingerprint === item.fingerprint) metrics.duplicates += 1;
    else metrics.corrections += 1;
    merged.set(id, item);
  }
  const retainedFacts = [...merged.values()]
    .sort(
      (left, right) =>
        compareWatermarks(right.watermark ?? '', left.watermark ?? '') ||
        right.identity.localeCompare(left.identity)
    )
    .slice(0, MAX_CHECKPOINT_FACTS_PER_SOURCE);
  const successfulValidationAt = options.fullValidationAt ?? previous?.lastFullValidationAt;
  const successfulValidationLookbackDays =
    options.fullValidationAt !== undefined
      ? options.fullValidationLookbackDays
      : previous?.lastFullValidationLookbackDays;
  const validationAttemptAt =
    options.fullValidationAttemptAt ?? previous?.lastFullValidationAttemptAt;
  const validationAttemptLookbackDays =
    options.fullValidationAttemptAt !== undefined
      ? options.fullValidationLookbackDays
      : previous?.lastFullValidationAttemptLookbackDays;
  const sourceCheckpoint: ClinicalSyncSourceCheckpoint = {
    ...(latestWatermark ? { watermark: latestWatermark } : {}),
    ...(successfulValidationAt ? { lastFullValidationAt: successfulValidationAt } : {}),
    ...(successfulValidationAt && successfulValidationLookbackDays !== undefined
      ? { lastFullValidationLookbackDays: successfulValidationLookbackDays }
      : {}),
    ...(validationAttemptAt ? { lastFullValidationAttemptAt: validationAttemptAt } : {}),
    ...(validationAttemptAt && validationAttemptLookbackDays !== undefined
      ? { lastFullValidationAttemptLookbackDays: validationAttemptLookbackDays }
      : {}),
    packedFacts: retainedFacts.map(packFact),
  };
  const changed = !compatible || !sameSourceCheckpoint(previous, sourceCheckpoint);
  if (!changed && checkpoint) return { checkpoint, changed: false, metrics };

  return {
    checkpoint: {
      version: CLINICAL_SYNC_CHECKPOINT_VERSION,
      fingerprintVersion: CLINICAL_SYNC_FINGERPRINT_VERSION,
      sources: {
        ...(compatible ? checkpoint.sources : {}),
        [source]: sourceCheckpoint,
      },
    },
    changed: true,
    metrics,
  };
};

export const createClinicalCheckpointAccumulator = (
  patient: Pick<import('@/types/domain/patient').PatientData, 'clinicalSyncCheckpoint'>,
  metrics: ClinicalIncrementalMetrics,
  onChange: (checkpoint: ClinicalSyncCheckpoint) => void
) => {
  let checkpoint = patient.clinicalSyncCheckpoint;
  return (
    source: ClinicalSyncSource,
    facts: ClinicalSourceFact[],
    options: {
      fullValidationAt?: string;
      fullValidationAttemptAt?: string;
      fullValidationLookbackDays?: number;
    } = {}
  ): void => {
    const result = mergeClinicalSourceCheckpoint(checkpoint, source, facts, options);
    checkpoint = result.checkpoint;
    metrics.received += result.metrics.received;
    metrics.newFacts += result.metrics.newFacts;
    metrics.duplicates += result.metrics.duplicates;
    metrics.corrections += result.metrics.corrections;
    if (result.changed) onChange(checkpoint);
  };
};
