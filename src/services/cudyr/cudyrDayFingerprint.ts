import type {
  CudyrReportDataset,
  CudyrReportDayCoverage,
  CudyrReportRow,
} from '@/types/domain/cudyrReport';
import type { CudyrArchiveDay } from './cudyrArchiveCoverage';

/** Deterministic JSON stringification with recursively sorted object keys (Node 22 + browser). */
export const canonicalJsonStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(item => canonicalJsonStringify(item)).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter(key => record[key] !== undefined)
    .sort();
  return `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJsonStringify(record[key])}`).join(',')}}`;
};

/** SHA-256 hex digest of a canonical value using WebCrypto (available in Node 22 and browsers). */
export const sha256CanonicalHex = async (value: unknown): Promise<string> => {
  const bytes = new TextEncoder().encode(canonicalJsonStringify(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
};

/**
 * R11-10: Client-verifiable SHA-256 content digest covering every client-visible field of one day
 * (rows, stable coverage, archive, exclusions, issues). Used to detect tampered browser cache or
 * skewed server responses before reusing `knownDays` or preparing official approval.
 */
export const cudyrDayClientContentDigest = async (payload: {
  date: string;
  rows: readonly CudyrReportRow[];
  coverage?: CudyrReportDayCoverage;
  archive?: CudyrArchiveDay;
  exclusions?: readonly unknown[];
  issues?: readonly string[];
}): Promise<string> => {
  const {
    reconstructionApproval: _approval,
    recordVersion: _version,
    ...stableCoverage
  } = payload.coverage || {
    date: payload.date,
    state: 'sin_censo' as const,
    lastSyncedAt: '',
    runId: '',
  };
  const normalizedRows = [...payload.rows]
    .map(row => ({
      ...row,
      ...(row.verifiedContext ? { verifiedContext: { ...row.verifiedContext, revision: 0 } } : {}),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const sortedIssues = [...new Set(payload.issues ?? [])].sort();
  return sha256CanonicalHex({
    contentDigestVersion: 1,
    date: payload.date,
    rows: normalizedRows,
    coverage: stableCoverage,
    archive: payload.archive ?? null,
    exclusions: payload.exclusions ?? [],
    ...(sortedIssues.length ? { issues: sortedIssues } : {}),
  });
};

/** R11-10 & R12-09: Verifies one day inside a Policy v3 client dataset matches a required 64-hex SHA-256 contentDigest. */
export const cudyrDayMatchesClientContentDigest = async (
  dataset: Pick<
    CudyrReportDataset,
    'rows' | 'coverage' | 'archivedCoverage' | 'exclusions' | 'dayIssues'
  >,
  date: string,
  expectedDigest?: string
): Promise<boolean> => {
  if (typeof expectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDigest)) return false;
  const rows = dataset.rows.filter(r => r.date === date);
  const coverage = dataset.coverage.find(c => c.date === date);
  const archive = dataset.archivedCoverage?.find(a => a.date === date);
  const exclusions = (dataset.exclusions || []).filter(e => e.date === date);
  const issues = dataset.dayIssues?.[date] || [];
  const actual = await cudyrDayClientContentDigest({
    date,
    rows,
    coverage,
    archive,
    exclusions,
    issues,
  });
  return actual === expectedDigest;
};

/**
 * Policy v3 per-day fingerprint: binds exclusively to this day's clinical rows, coverage
 * (excluding volatile approval/load stamps), archival status, exclusions, and evidence refs.
 */
export const cudyrDayV3Fingerprint = async (payload: {
  date: string;
  rows: readonly CudyrReportRow[];
  coverage?: CudyrReportDayCoverage;
  archive: CudyrArchiveDay;
  exclusions?: readonly unknown[];
  evidence?: unknown;
  issues?: readonly string[];
  context?: unknown;
}): Promise<string> => {
  const {
    reconstructionApproval: _approval,
    recordVersion: _version,
    ...stableCoverage
  } = payload.coverage || {
    date: payload.date,
    state: 'sin_censo' as const,
    lastSyncedAt: '',
    runId: '',
  };
  const normalizedRows = [...payload.rows]
    .map(row => ({
      ...row,
      ...(row.verifiedContext ? { verifiedContext: { ...row.verifiedContext, revision: 0 } } : {}),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const sortedIssues = [...new Set(payload.issues ?? [])].sort();
  return sha256CanonicalHex({
    policyVersion: 3,
    date: payload.date,
    rows: normalizedRows,
    coverage: stableCoverage,
    archive: payload.archive,
    exclusions: payload.exclusions ?? [],
    evidence: payload.evidence ?? null,
    ...(sortedIssues.length ? { issues: sortedIssues } : {}),
    ...(payload.context !== undefined ? { context: payload.context } : {}),
  });
};
