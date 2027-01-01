import type { CudyrReportDataset, CudyrReportDayCoverage } from '@/types/domain/cudyrReport';
import type { CudyrVerifiedContext } from './cudyrVerifiedContext';
import { cudyrArchiveCoverage } from './cudyrArchiveCoverage';
import { cudyrDayMatchesClientContentDigest } from './cudyrDayFingerprint';
import { cudyrReportTotals } from './cudyrReportModel';

export interface CudyrCensusApproval {
  policyVersion: 1 | 2 | 3;
  days: Array<{ date: string; fingerprint: string; revision?: number }>;
  approvedAt: string;
  approvedBy: { uid: string; name: string };
  reason: string;
}

/**
 * HHR's authentic daily census (`state: 'disponible'` without documentary reconstruction) is the
 * authoritative patient universe. Documentarily reconstructed days still require explicit human
 * approval (or verified historical census evidence).
 */
export const cudyrCensusAccepted = (day?: CudyrReportDayCoverage): boolean => {
  if (!day) return false;
  if (day.reconstructionApproval || day.censusVerification?.state === 'verified') return true;
  return day.state === 'disponible' && !day.documentaryReconstruction;
};

// Legacy pending placeholder written by the retired daily-census comparison when no file existed.
// Accepted read-only when verifying pre-existing Policy 2 approvals so unchanged months stay approved.
const LEGACY_PENDING_CENSUS_VERIFICATION: NonNullable<
  CudyrReportDayCoverage['censusVerification']
> = {
  state: 'pending',
  missing: 0,
  extra: 0,
  reason: 'Falta contrastar los pacientes con el censo histórico de Eloísa.',
};

// Bind the human approval to the reconstructed clinical contents, not volatile read timestamps.
export const cudyrDayFingerprint = async (
  data: CudyrReportDataset,
  date: string,
  censusVerificationOverride?: CudyrReportDayCoverage['censusVerification']
) => {
  const coverage = data.coverage.find(d => d.date === date);
  const day = {
    date,
    state: coverage?.state,
    censusVerification: censusVerificationOverride ?? coverage?.censusVerification,
    documentaryReconstruction: coverage?.documentaryReconstruction,
  };
  const rows = data.rows
    .filter(r => r.date === date)
    .map(r => ({
      ...r,
      ...(r.verifiedContext ? { verifiedContext: { ...r.verifiedContext, revision: 0 } } : {}),
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const bytes = new TextEncoder().encode(
    JSON.stringify([
      2,
      date,
      rows,
      day,
      data.observations,
      data.captures,
      data.corrections,
      data.dischargeAudit,
      data.exclusions || [],
    ])
  );
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
};

const legacyDayFingerprint = async (data: CudyrReportDataset, date: string) => {
  const rows = data.rows
    .filter(r => r.date === date)
    .map(r => [
      r.key,
      r.clinicalEpisodeId,
      r.patientName,
      r.rut,
      r.documentType,
      r.admissionDate,
      r.admissionTime,
      r.hospitalAdmissionAt || '',
      r.bedId,
      r.bedName,
      r.group,
      r.modality,
      r.eligibility,
      r.eligibilityReason,
      r.resolvedSystemDeparture || false,
      r.cudyrStatus,
      r.evaluation,
      r.exclusion || null,
    ])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  const bytes = new TextEncoder().encode(JSON.stringify([1, date, rows]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
};

export const prepareCudyrCensusApproval = async (data: CudyrReportDataset) => {
  const month = data.from.slice(0, 7);
  const [yearNum = 0, monthNum = 0] = month.split('-').map(Number);
  const lastDayNum = new Date(Date.UTC(yearNum, monthNum, 0)).getUTCDate();
  const last = `${month}-${String(lastDayNum).padStart(2, '0')}`;
  const expectedDates = Array.from(
    { length: lastDayNum },
    (_, idx) => `${month}-${String(idx + 1).padStart(2, '0')}`
  );
  const days = cudyrArchiveCoverage(data, new Date());
  const coverageDates = [...data.coverage].map(d => d.date).sort();
  if (
    data.from !== month + '-01' ||
    data.to !== last ||
    data.readIncomplete === true ||
    data.issues.length ||
    days.length !== expectedDates.length ||
    days.some((d, idx) => d.date !== expectedDates[idx] || d.state !== 'complete') ||
    data.coverage.length !== expectedDates.length ||
    coverageDates.some((d, idx) => d !== expectedDates[idx]) ||
    data.coverage.some(d => d.state !== 'disponible') ||
    data.rows.some(
      r =>
        r.date < data.from ||
        r.date > data.to ||
        r.eligibility === 'por_revisar' ||
        r.cudyrStatus === 'guardado_pendiente'
    )
  )
    throw new Error('Complete las verificaciones del mes antes de aprobar la reconstrucción.');
  if (data.policyVersion === 3 && data.dayStatuses) {
    if (Object.keys(data.dayStatuses).length !== days.length) {
      throw new Error('Complete las verificaciones del mes antes de aprobar la reconstrucción.');
    }
    const rowsByDate = new Map<string, typeof data.rows>();
    for (const row of data.rows) {
      const list = rowsByDate.get(row.date);
      if (list) list.push(row);
      else rowsByDate.set(row.date, [row]);
    }
    return Promise.all(
      days.map(async ({ date }) => {
        const status = data.dayStatuses?.[date];
        const dayRows = rowsByDate.get(date) || [];
        const totals = cudyrReportTotals(dayRows);
        const contentMatches = status
          ? await cudyrDayMatchesClientContentDigest(data, date, status.contentDigest)
          : false;
        if (
          !status ||
          status.dirty ||
          status.reason === 'local_unsaved' ||
          !status.approvable ||
          !status.revision ||
          !status.fingerprint ||
          !contentMatches ||
          totals.eligible !== Number(status.eligible || 0) ||
          totals.categorized !== Number(status.categorized || 0) ||
          totals.review !== Number(status.review || 0) ||
          totals.excluded !== Number(status.excluded || 0)
        ) {
          throw new Error(
            'Complete las verificaciones del mes antes de aprobar la reconstrucción.'
          );
        }
        return {
          date,
          revision: status.revision,
          fingerprint: status.fingerprint,
        };
      })
    );
  }
  return Promise.all(
    days.map(async ({ date }) => ({
      date,
      fingerprint: await cudyrDayFingerprint(data, date),
    }))
  );
};

/** Acceptance does not rewrite the census-source comparison or any clinical row. */
export const applyCudyrCensusApprovals = async (
  data: CudyrReportDataset,
  reviews: CudyrVerifiedContext[]
): Promise<CudyrReportDataset> => {
  const complete = new Set(
    cudyrArchiveCoverage(data, new Date(data.generatedAt))
      .filter(day => day.state === 'complete')
      .map(day => day.date)
  );
  const unresolved = new Set(
    data.rows.filter(row => row.eligibility === 'por_revisar').map(row => row.date)
  );
  const coverage = await Promise.all(
    data.coverage.map(async day => {
      const { reconstructionApproval: _prior, ...base } = day;
      const approval = reviews.find(r => r.month === day.date.slice(0, 7))?.censusApproval;
      const expected = approval?.days.find(d => d.date === day.date);
      if (
        data.issues.length ||
        !complete.has(day.date) ||
        unresolved.has(day.date) ||
        day.state !== 'disponible' ||
        !approval ||
        ![1, 2].includes(approval?.policyVersion || 0) ||
        !expected
      )
        return base;
      const actualFingerprint = await (approval.policyVersion === 1
        ? legacyDayFingerprint(data, day.date)
        : cudyrDayFingerprint(data, day.date));
      const fingerprintMatches =
        expected.fingerprint === actualFingerprint ||
        (approval.policyVersion === 2 &&
          !day.censusVerification &&
          expected.fingerprint ===
            (await cudyrDayFingerprint(data, day.date, LEGACY_PENDING_CENSUS_VERIFICATION)));
      if (!fingerprintMatches) return base;
      return {
        ...base,
        reconstructionApproval: {
          approvedAt: approval.approvedAt,
          approvedBy: approval.approvedBy.name,
          reason: approval.reason,
        },
      };
    })
  );
  return { ...data, coverage };
};
