import type { CudyrReportDataset } from '@/types/domain/cudyrReport';

/** Serializes session cache watermarks, invalidation maps & recent reports with quota-safe trimming. */
export const persistSessionCacheSnapshot = (
  storageKey: string,
  scope: string,
  state: {
    seq: number;
    evidenceInvalidationSeq: Map<string, number>;
    v2EvictedSeq: Map<string, number>;
    explicitEvictionSeq: Map<string, number>;
    incompleteSeq: Map<string, number>;
    fullRevalidationSeq: Map<string, number>;
    monthWatermarks: Map<string, MonthWatermark>;
    reports: Map<string, CudyrReportDataset>;
  },
  computeTag: (report: CudyrReportDataset) => string
): void => {
  try {
    const recent = [...state.reports.values()].slice(-4);
    const tags = recent.map(computeTag);
    const base = {
      scope,
      seq: state.seq,
      evidenceInvalidationSeq: Object.fromEntries(state.evidenceInvalidationSeq),
      v2EvictedSeq: Object.fromEntries(state.v2EvictedSeq),
      explicitEvictionSeq: Object.fromEntries(state.explicitEvictionSeq),
      incompleteSeq: Object.fromEntries(state.incompleteSeq),
      fullRevalidationSeq: Object.fromEntries(state.fullRevalidationSeq),
      monthWatermarks: Object.fromEntries(state.monthWatermarks),
    };
    let serialized = JSON.stringify({ ...base, reports: recent, tags });
    while (serialized.length > 2_300_000 && recent.length) {
      recent.shift();
      tags.shift();
      serialized = JSON.stringify({ ...base, reports: recent, tags });
    }
    sessionStorage.setItem(storageKey, serialized);
  } catch {
    /* Quota failures leave the in-memory cache usable. */
  }
};

/**
 * R23-01 & R23-06: Per-month authoritative watermark retained independently of the 12-entry
 * payload LRU and of cross-month combined-entry invalidations.
 */
export interface MonthWatermark {
  seq: number;
  policyVersion: 2 | 3;
  monthRevision?: number;
  officialVersion?: string;
  officialSavedAt?: string;
  generatedAt?: string;
  hasOfficial: boolean;
}

export const restoreMonthWatermarks = (
  raw: unknown,
  target: Map<string, MonthWatermark>
): number => {
  let maxSeq = 0;
  if (!raw || typeof raw !== 'object') return maxSeq;
  for (const [m, item] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}$/.test(m) || !item || typeof item !== 'object') continue;
    const rec = item as Partial<MonthWatermark>;
    if (
      typeof rec.seq !== 'number' ||
      !Number.isFinite(rec.seq) ||
      rec.seq <= 0 ||
      (rec.policyVersion !== 2 && rec.policyVersion !== 3)
    ) {
      continue;
    }
    const wm: MonthWatermark = {
      seq: rec.seq,
      policyVersion: rec.policyVersion,
      hasOfficial: Boolean(rec.hasOfficial),
      ...(typeof rec.monthRevision === 'number' && Number.isFinite(rec.monthRevision)
        ? { monthRevision: rec.monthRevision }
        : {}),
      ...(typeof rec.officialVersion === 'string' && rec.officialVersion
        ? { officialVersion: rec.officialVersion }
        : {}),
      ...(typeof rec.officialSavedAt === 'string' && rec.officialSavedAt
        ? { officialSavedAt: rec.officialSavedAt }
        : {}),
      ...(typeof rec.generatedAt === 'string' && rec.generatedAt
        ? { generatedAt: rec.generatedAt }
        : {}),
    };
    target.set(m, wm);
    if (wm.seq > maxSeq) maxSeq = wm.seq;
  }
  return maxSeq;
};

/** R30-03: Canonical non-empty official version validator shared across cache, watermarks & indicator. */
export const isValidOfficialVersionString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** R31-04 & R32-02: Strict ISO-8601 timestamp validator rejecting non-ISO strings and calendar rollover dates. */
export const isValidStrictIsoTimestamp = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
      trimmed
    );
  if (!match || !Number.isFinite(Date.parse(trimmed))) return false;
  const y = Number(match[1]);
  const mo = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(y, mo - 1, day));
  return (
    check.getUTCFullYear() === y && check.getUTCMonth() === mo - 1 && check.getUTCDate() === day
  );
};

export const recordReportWatermarks = (
  watermarks: Map<string, MonthWatermark>,
  report: CudyrReportDataset,
  spannedMonths: readonly string[],
  seq: number
): void => {
  const isSingle = report.from.slice(0, 7) === report.to.slice(0, 7);
  if (isSingle) {
    // R24-02 & R30-03: Only authoritative Policy v2 official (with valid version) OR Policy v3
    // reports with numeric `monthRevision` may create/update a month watermark!
    const validSnapVersion = isValidOfficialVersionString(report.officialSnapshot?.version)
      ? report.officialSnapshot!.version.trim()
      : '';
    if (report.officialSnapshot && !validSnapVersion) return;
    const isAuthV2 =
      Boolean(validSnapVersion) &&
      (report.policyVersion === 2 || report.policyVersion === undefined);
    const isAuthV3 = report.policyVersion === 3 && typeof report.monthRevision === 'number';
    if (!isAuthV2 && !isAuthV3) return;
    const m = report.from.slice(0, 7);
    watermarks.set(m, {
      seq,
      policyVersion: isAuthV2 ? 2 : 3,
      ...(isAuthV3 ? { monthRevision: report.monthRevision } : {}),
      ...(validSnapVersion ? { officialVersion: validSnapVersion } : {}),
      ...(validSnapVersion && report.officialSnapshot?.savedAt
        ? { officialSavedAt: report.officialSnapshot.savedAt }
        : {}),
      ...(report.generatedAt ? { generatedAt: report.generatedAt } : {}),
      hasOfficial: Boolean(validSnapVersion),
    });
    return;
  }
  for (const m of spannedMonths) {
    const hasV3 = report.policyVersion === 3 && typeof report.monthRevisions?.[m] === 'number';
    const rawOffVer = report.officialMonthVersions?.[m];
    const offVer = isValidOfficialVersionString(rawOffVer) ? rawOffVer.trim() : '';
    const hasOff = Boolean(
      report.officialMonths?.includes(m) && (offVer || rawOffVer === undefined)
    );
    if (!hasV3 && !hasOff) continue;
    const prev = watermarks.get(m);
    // R31-03: Never let a versionless (or malformed-version) official month in a combined report
    // overwrite or erase an existing known versioned official watermark!
    if (
      report.officialMonths?.includes(m) &&
      !offVer &&
      prev?.hasOfficial &&
      prev.officialVersion
    ) {
      continue;
    }
    const preservedSavedAt =
      hasOff && offVer && prev?.officialVersion === offVer ? prev.officialSavedAt : undefined;
    watermarks.set(m, {
      seq,
      policyVersion: hasV3 ? 3 : 2,
      ...(hasV3 ? { monthRevision: report.monthRevisions![m] } : {}),
      ...(offVer ? { officialVersion: offVer } : {}),
      ...(preservedSavedAt ? { officialSavedAt: preservedSavedAt } : {}),
      ...(report.generatedAt ? { generatedAt: report.generatedAt } : {}),
      hasOfficial: hasOff,
    });
  }
};

export const invalidateWatermarkMonth = (
  watermarks: Map<string, MonthWatermark>,
  target: string,
  seq: number,
  evictV2: boolean
): void => {
  const applyOne = (m: string, wm: MonthWatermark) => {
    if (evictV2 && wm.policyVersion === 2) {
      watermarks.delete(m);
    } else {
      watermarks.set(m, {
        seq,
        policyVersion: wm.policyVersion,
        ...(typeof wm.monthRevision === 'number' ? { monthRevision: wm.monthRevision } : {}),
        ...(wm.generatedAt ? { generatedAt: wm.generatedAt } : {}),
        hasOfficial: false,
      });
    }
  };
  if (target === '*') {
    for (const [m, wm] of [...watermarks.entries()]) applyOne(m, wm);
    return;
  }
  const existing = watermarks.get(target);
  if (existing) applyOne(target, existing);
};

export const isIncomingSupersededByWatermark = (
  wm: MonthWatermark | undefined,
  incoming: CudyrReportDataset,
  targetMonth: string,
  startedAtSeq?: number
): boolean => {
  if (!wm) return false;
  const isSingle = incoming.from.slice(0, 7) === incoming.to.slice(0, 7);
  const incomingIsUnversionedLegacy = isSingle
    ? incoming.policyVersion !== 2 && incoming.policyVersion !== 3 && !incoming.officialSnapshot
    : incoming.policyVersion !== 3 && !incoming.officialMonths?.includes(targetMonth);
  if (incomingIsUnversionedLegacy) {
    // R24-02: Never let an unversioned legacy client reconstruction displace an authoritative v3 or v2 watermark!
    return Boolean(
      (wm.policyVersion === 3 && typeof wm.monthRevision === 'number') ||
      (wm.policyVersion === 2 && wm.hasOfficial)
    );
  }
  const incomingIsV3 = isSingle
    ? incoming.policyVersion === 3
    : typeof incoming.monthRevisions?.[targetMonth] === 'number';
  const incomingRev = isSingle ? incoming.monthRevision : incoming.monthRevisions?.[targetMonth];
  const incomingHasOff = isSingle
    ? Boolean(incoming.officialSnapshot)
    : Boolean(incoming.officialMonths?.includes(targetMonth));
  const incomingOffVer = isSingle
    ? incoming.officialSnapshot?.version || ''
    : incoming.officialMonthVersions?.[targetMonth] || '';
  const incomingSavedAt = isSingle ? incoming.officialSnapshot?.savedAt || '' : '';
  // R31-03: A versionless (or malformed-version) official month NEVER displaces an existing
  // known versioned official watermark!
  if (
    incomingHasOff &&
    !isValidOfficialVersionString(incomingOffVer) &&
    wm.hasOfficial &&
    wm.officialVersion
  ) {
    return true;
  }
  const wonConcurrently = startedAtSeq !== undefined && wm.seq > startedAtSeq;

  if (incomingIsV3) {
    if (wm.policyVersion === 2 && wm.hasOfficial) {
      if (wonConcurrently) return true;
      if (
        startedAtSeq === undefined &&
        wm.officialSavedAt &&
        (!incoming.generatedAt ||
          Date.parse(wm.officialSavedAt) >= Date.parse(incoming.generatedAt))
      ) {
        return true;
      }
      return false;
    }
    if (
      wm.policyVersion === 3 &&
      typeof wm.monthRevision === 'number' &&
      typeof incomingRev === 'number'
    ) {
      if (wm.monthRevision > incomingRev) return true;
      if (
        wm.monthRevision === incomingRev &&
        (wm.hasOfficial !== incomingHasOff || (wm.officialVersion || '') !== incomingOffVer)
      ) {
        if (
          wonConcurrently ||
          (Boolean(incoming.generatedAt) &&
            Boolean(wm.generatedAt) &&
            Date.parse(wm.generatedAt!) > Date.parse(incoming.generatedAt))
        ) {
          return true;
        }
      }
    }
    return false;
  }

  // Incoming month is Policy v2 official (single-month or combined).
  if (wm.policyVersion === 3) {
    if (!wonConcurrently) return false;
    if (!isSingle) return true;
    const v2At = Date.parse(incomingSavedAt || incoming.generatedAt || '');
    const v3At = Date.parse(wm.generatedAt || '');
    return !Number.isFinite(v2At) || !Number.isFinite(v3At) || v3At >= v2At;
  }
  if (wm.policyVersion === 2 && wm.hasOfficial) {
    if (wm.officialVersion && incomingOffVer && wm.officialVersion === incomingOffVer) {
      return false;
    }
    if (wm.officialVersion && incomingOffVer && wm.officialVersion !== incomingOffVer) {
      if (wm.officialSavedAt && incomingSavedAt) {
        const wmAt = Date.parse(wm.officialSavedAt);
        const inAt = Date.parse(incomingSavedAt);
        if (Number.isFinite(wmAt) && Number.isFinite(inAt)) {
          if (wmAt > inAt) return true;
          if (inAt > wmAt) return false;
        }
      }
      if (wonConcurrently) return true;
    }
    return false;
  }
  return false;
};

export const isPartSupersededByWatermark = (
  wm: MonthWatermark | undefined,
  part: CudyrReportDataset,
  sinceSeq: number
): boolean => {
  if (!wm) return false;
  const wonConcurrently = wm.seq > sinceSeq;
  if (part.policyVersion === 3) {
    if (wm.policyVersion === 2 && wm.hasOfficial && wonConcurrently) return true;
    if (
      wm.policyVersion === 3 &&
      typeof wm.monthRevision === 'number' &&
      typeof part.monthRevision === 'number'
    ) {
      if (wm.monthRevision > part.monthRevision) return true;
      if (
        wm.monthRevision === part.monthRevision &&
        wonConcurrently &&
        (wm.hasOfficial !== Boolean(part.officialSnapshot) ||
          (wm.officialVersion || '') !== (part.officialSnapshot?.version || ''))
      ) {
        return true;
      }
    }
    return false;
  }
  if (part.officialSnapshot) {
    if (wm.policyVersion === 3 && wonConcurrently) return true;
    if (
      wm.policyVersion === 2 &&
      wm.hasOfficial &&
      wm.officialVersion &&
      wm.officialVersion !== part.officialSnapshot.version
    ) {
      if (
        wonConcurrently ||
        (wm.officialSavedAt &&
          Date.parse(wm.officialSavedAt) >= Date.parse(part.officialSnapshot.savedAt))
      ) {
        return true;
      }
    }
    return false;
  }
  // R26-02: Unversioned legacy reconstructions are unconditionally displaced by any
  // authoritative Policy v3 or Policy v2 official watermark!
  if (wm.policyVersion === 3 || (wm.policyVersion === 2 && wm.hasOfficial)) {
    return true;
  }
  return false;
};

/**
 * R6-10, R7-11, R7-12, R8-09, R8-10 & R21-01: Finds any cached entry (single-month OR combined)
 * that supersedes an incoming single-month Policy v2 official reply.
 */
export const findSupersedingForIncomingV2 = <T extends CudyrReportDataset & { storedSeq?: number }>(
  reports: Iterable<T>,
  report: CudyrReportDataset,
  reportMonth: string,
  startedAtSeq?: number
): T | undefined => {
  if (!report.officialSnapshot) return undefined;
  const v2At = Date.parse(report.officialSnapshot.savedAt || report.generatedAt || '');
  for (const existing of reports) {
    const existingSingle =
      existing.from.slice(0, 7) === reportMonth && existing.to.slice(0, 7) === reportMonth;
    const existingSpans =
      existing.from.slice(0, 7) <= reportMonth && existing.to.slice(0, 7) >= reportMonth;
    if (!existingSpans) continue;
    const existingWonConcurrently =
      startedAtSeq !== undefined && (existing.storedSeq ?? 0) > startedAtSeq;
    if (existingSingle && existing.policyVersion === 3) {
      const v3At = Date.parse(existing.generatedAt || '');
      if (
        existingWonConcurrently &&
        (!Number.isFinite(v2At) || !Number.isFinite(v3At) || v3At >= v2At)
      ) {
        return existing;
      }
    } else if (
      !existingSingle &&
      existing.policyVersion === 3 &&
      existing.monthRevisions?.[reportMonth] !== undefined
    ) {
      const v3At = Date.parse(existing.generatedAt || '');
      if (
        existingWonConcurrently &&
        (!Number.isFinite(v2At) || !Number.isFinite(v3At) || v3At >= v2At)
      ) {
        return existing;
      }
    } else if (existingSingle && existing.policyVersion === 2 && existing.officialSnapshot) {
      if (existing.officialSnapshot.version === report.officialSnapshot.version) continue;
      const existingSavedAt = Date.parse(existing.officialSnapshot.savedAt || '');
      if (Number.isFinite(existingSavedAt) && Number.isFinite(v2At)) {
        if (existingSavedAt > v2At) return existing;
        if (v2At > existingSavedAt) continue;
      }
      if (existingWonConcurrently) return existing;
    } else if (
      !existingSingle &&
      existing.officialMonths?.includes(reportMonth) &&
      existing.officialMonthVersions?.[reportMonth] &&
      existing.officialMonthVersions[reportMonth] !== report.officialSnapshot.version &&
      existingWonConcurrently
    ) {
      return existing;
    }
  }
  return undefined;
};

export type ObservedWatermarkOutcome = 'noop' | 'reconfirmed' | 'changed';

const hasInvalidOfficialVersion = (officialVersion: unknown): boolean =>
  officialVersion !== undefined && !isValidOfficialVersionString(officialVersion);

/** R24-03, R27-02, R28-01, R29-05 & R30-03: Advances a month's Policy v3 watermark from an authoritative observation. */
export const applyObservedV3Watermark = (
  watermarks: Map<string, MonthWatermark>,
  month: string,
  revision: number,
  hasOfficial: boolean,
  nextSeq: number,
  sinceSeq?: number,
  officialVersion?: string
): ObservedWatermarkOutcome => {
  if (!Number.isInteger(revision) || revision < 1) return 'noop';
  // R29-05 & R30-03: Reject empty/whitespace/non-string `officialVersion` before mutating watermarks!
  if (hasInvalidOfficialVersion(officialVersion)) return 'noop';
  // R31-01: When `hasOfficial` is false (provisional or evidence-clamped), ignore any carried
  // `officialVersion` so comparing against a provisional watermark settles on `'reconfirmed'`.
  const normalizedVer =
    hasOfficial && isValidOfficialVersionString(officialVersion)
      ? officialVersion.trim()
      : undefined;
  const wm = watermarks.get(month);
  if (wm?.policyVersion === 2 && wm.hasOfficial && sinceSeq !== undefined && wm.seq > sinceSeq) {
    return 'noop';
  }
  // R30-03: A versionless official observation MUST NEVER displace or reconfirm ANY existing
  // known versioned official watermark (whether same rev, higher rev, or v2 -> v3 transition),
  // while preserving legitimate officiality withdrawals (`hasOfficial === false`).
  if (hasOfficial && wm?.hasOfficial && wm.officialVersion && !normalizedVer) {
    return 'noop';
  }
  if (wm?.policyVersion === 3 && typeof wm.monthRevision === 'number') {
    if (revision < wm.monthRevision) return 'noop';
    if (revision === wm.monthRevision) {
      if (sinceSeq !== undefined && wm.seq > sinceSeq) return 'noop';
      const sameVersion = !wm.officialVersion
        ? !normalizedVer
        : wm.officialVersion === normalizedVer;
      if (wm.hasOfficial === hasOfficial && sameVersion) {
        watermarks.set(month, { ...wm, seq: nextSeq });
        return 'reconfirmed';
      }
    }
  }
  const resolvedOfficialVersion = hasOfficial
    ? normalizedVer || (wm?.monthRevision === revision ? wm.officialVersion : undefined)
    : undefined;
  watermarks.set(month, {
    seq: nextSeq,
    policyVersion: 3,
    monthRevision: revision,
    hasOfficial,
    ...(resolvedOfficialVersion ? { officialVersion: resolvedOfficialVersion } : {}),
  });
  return 'changed';
};

/** R27-01, R28-01, R29-05 & R30-03: Advances a month's Policy v2 official watermark, rejecting invalid/missing versions against ANY known official mark. */
export const applyObservedV2Watermark = (
  watermarks: Map<string, MonthWatermark>,
  month: string,
  officialVersion: string | undefined,
  nextSeq: number,
  sinceSeq?: number
): ObservedWatermarkOutcome => {
  if (hasInvalidOfficialVersion(officialVersion)) return 'noop';
  const normalizedVer = isValidOfficialVersionString(officialVersion)
    ? officialVersion.trim()
    : undefined;
  const wm = watermarks.get(month);
  if (wm && sinceSeq !== undefined && wm.seq > sinceSeq) {
    return 'noop';
  }
  // R30-03: Reject missing `officialVersion` whenever ANY existing mark (v2 OR v3) has a known version!
  if (wm?.hasOfficial && wm.officialVersion && !normalizedVer) {
    return 'noop';
  }
  if (wm?.policyVersion === 2 && wm.hasOfficial) {
    if (!wm.officialVersion ? !normalizedVer : wm.officialVersion === normalizedVer) {
      watermarks.set(month, { ...wm, seq: nextSeq });
      return 'reconfirmed';
    }
  }
  watermarks.set(month, {
    seq: nextSeq,
    policyVersion: 2,
    hasOfficial: true,
    ...(normalizedVer ? { officialVersion: normalizedVer } : {}),
  });
  return 'changed';
};

/**
 * R25-01: True when a cached report (single-month OR combined) is displaced for `month` by an
 * authoritative watermark (higher v3 revision, withdrawn/changed officiality, or policy flip).
 */
export const isCachedReportDisplacedByWatermark = (
  wm: MonthWatermark | undefined,
  report: CudyrReportDataset & { storedSeq?: number },
  month: string
): boolean => {
  if (!wm) return false;
  const single = report.from.slice(0, 7) === month && report.to.slice(0, 7) === month;
  if (single) {
    return isPartSupersededByWatermark(wm, report, report.storedSeq ?? 0);
  }
  // R26-02: Multi-month unversioned legacy reconstructions are also displaced by any
  // authoritative Policy v3 or Policy v2 official watermark.
  if (
    report.policyVersion !== 3 &&
    report.policyVersion !== 2 &&
    !report.officialSnapshot &&
    !report.officialMonths?.length
  ) {
    return wm.policyVersion === 3 || (wm.policyVersion === 2 && wm.hasOfficial);
  }
  const reportHasV3 = typeof report.monthRevisions?.[month] === 'number';
  const reportRev = report.monthRevisions?.[month];
  const reportHasOff = Boolean(report.officialMonths?.includes(month));
  const reportOffVer = report.officialMonthVersions?.[month] || '';
  const wonLater = wm.seq > (report.storedSeq ?? 0);
  if (wm.policyVersion === 3 && typeof wm.monthRevision === 'number') {
    if (!reportHasV3) return wonLater;
    if (wm.monthRevision > reportRev!) return true;
    if (wm.monthRevision === reportRev! && wonLater) {
      if (wm.hasOfficial !== reportHasOff) return true;
      if (wm.officialVersion && wm.officialVersion !== reportOffVer) return true;
    }
    return false;
  }
  if (wm.policyVersion === 2 && wm.hasOfficial) {
    if (reportHasV3) return wonLater;
    if (wm.officialVersion && wm.officialVersion !== reportOffVer) return wonLater;
    return false;
  }
  return false;
};

/** R25-01: Invalidates resident cache entries displaced by an authoritative v3 watermark observation. */
export const invalidateDisplacedReportsForMonth = <
  T extends CudyrReportDataset & { cacheVerificationRequired?: boolean; storedSeq?: number },
>(
  reports: Map<string, T>,
  watermarks: Map<string, MonthWatermark>,
  month: string,
  stripOfficial: (dataset: CudyrReportDataset, m: string) => CudyrReportDataset
): void => {
  const liveWm = watermarks.get(month);
  for (const [id, r] of [...reports.entries()]) {
    if (r.to.slice(0, 7) < month || r.from.slice(0, 7) > month) continue;
    if (!isCachedReportDisplacedByWatermark(liveWm, r, month)) continue;
    if (r.policyVersion === 2 && r.from.slice(0, 7) === month && r.to.slice(0, 7) === month) {
      reports.delete(id);
    } else {
      reports.set(id, {
        ...(stripOfficial(r, month) as T),
        cacheVerificationRequired: true,
      });
    }
  }
};

/** R25-01: Guards any read from `reports` against a newer watermark (stripping displaced official badges). */
export const guardReportAgainstWatermarks = <
  T extends CudyrReportDataset & { cacheVerificationRequired?: boolean; storedSeq?: number },
>(
  watermarks: Map<string, MonthWatermark>,
  report: T,
  spannedMonths: readonly string[],
  stripOfficial: (dataset: CudyrReportDataset, m: string) => CudyrReportDataset
): { report: T; displaced: boolean } => {
  const displacedMonths = spannedMonths.filter(m =>
    isCachedReportDisplacedByWatermark(watermarks.get(m), report, m)
  );
  if (!displacedMonths.length) return { report, displaced: false };
  const stripped = displacedMonths.reduce<CudyrReportDataset>(
    (acc, m) => stripOfficial(acc, m),
    report
  );
  return {
    report: { ...(stripped as T), cacheVerificationRequired: true },
    displaced: true,
  };
};

/** R21-03, R22-05, R22-06 & R23-06: True if ANY cached report OR persisted watermark holds a Policy v2 official after `sinceSeq`. */
export const hasNewerPolicyV2InState = <T extends CudyrReportDataset & { storedSeq?: number }>(
  watermarks: Map<string, MonthWatermark>,
  reports: Iterable<T>,
  month: string,
  sinceSeq: number
): boolean => {
  const wm = watermarks.get(month);
  if (wm && wm.policyVersion === 2 && wm.hasOfficial && wm.seq > sinceSeq) return true;
  for (const r of reports) {
    if ((r.storedSeq ?? 0) <= sinceSeq) continue;
    const singleV2 =
      r.policyVersion === 2 &&
      Boolean(r.officialSnapshot) &&
      r.from.slice(0, 7) === month &&
      r.to.slice(0, 7) === month;
    const combinedV2 =
      r.from.slice(0, 7) !== r.to.slice(0, 7) &&
      r.from.slice(0, 7) <= month &&
      r.to.slice(0, 7) >= month &&
      Boolean(r.officialMonths?.includes(month)) &&
      r.monthRevisions?.[month] === undefined;
    if (singleV2 || combinedV2) return true;
  }
  return false;
};

/** Pure range slicer used by `cudyrReportCache.get()` after watermark & evidence guards. */
export const sliceCachedReportRange = <T extends CudyrReportDataset>(
  report: T,
  baseReport: T,
  from: string,
  to: string,
  rangeInvalidated: boolean,
  displaced: boolean
): T => {
  const rows = report.rows.filter(row => row.date >= from && row.date <= to);
  const episodes = new Set(rows.map(row => row.clinicalEpisodeId));
  const archivedCoverage = report.archivedCoverage?.filter(
    day => day.date >= from && day.date <= to
  );
  const dayIssues = report.dayIssues
    ? Object.fromEntries(
        Object.entries(report.dayIssues).filter(([date]) => date >= from && date <= to)
      )
    : undefined;
  const issues =
    report.dayIssues !== undefined || report.monthIssues !== undefined
      ? [...new Set([...(report.monthIssues || []), ...Object.values(dayIssues || {}).flat()])]
      : report.issues;
  return {
    ...baseReport,
    from,
    to,
    loadedAt: report.loadedAt || report.generatedAt,
    observations: rangeInvalidated
      ? []
      : report.observations.filter(item => item.censusDate >= from && item.censusDate <= to),
    captures: rangeInvalidated
      ? []
      : report.captures.filter(item => episodes.has(item.capture.clinicalEpisodeId)),
    corrections: report.corrections.filter(item => episodes.has(item.clinicalEpisodeId)),
    dischargeAudit: rangeInvalidated
      ? []
      : report.dischargeAudit.filter(item => episodes.has(item.clinicalEpisodeId)),
    exclusions: report.exclusions?.filter(item => item.date >= from && item.date <= to),
    coverage: baseReport.coverage.filter(day => day.date >= from && day.date <= to),
    ...(report.dayStatuses && baseReport.dayStatuses
      ? {
          dayStatuses: Object.fromEntries(
            Object.entries(baseReport.dayStatuses).filter(([d]) => d >= from && d <= to)
          ),
        }
      : {}),
    ...(archivedCoverage ? { archivedCoverage } : {}),
    ...(dayIssues ? { dayIssues } : {}),
    ...(rangeInvalidated
      ? { fullEvidenceLoaded: false, cacheVerificationRequired: true }
      : displaced
        ? { cacheVerificationRequired: true }
        : {}),
    issues,
    rows,
  };
};

/** R27-05: Classifies CUDYR projection RPC errors without letting integrity errors match message regexes. */
export const classifyCudyrProjectionError = (error: unknown) => {
  const code =
    error && typeof error === 'object' && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  const message = error instanceof Error ? error.message : '';
  const isDataLoss = code === 'functions/data-loss' || code === 'data-loss';
  const isTransportFailure = [
    'functions/unavailable',
    'unavailable',
    'functions/deadline-exceeded',
    'deadline-exceeded',
    'functions/internal',
    'internal',
  ].includes(code);
  const isLegacyCompatError =
    !isDataLoss &&
    (code === 'functions/invalid-argument' ||
      code === 'invalid-argument' ||
      code === 'app/no-app' ||
      (!code && /Firebase|app\/no-app|auth.*no.*iniciado|not initialized/i.test(message)));
  return { code, message, isDataLoss, isTransportFailure, isLegacyCompatError };
};

/** R24-06: Tracks which calendar month originated a `data-loss` error without mutating frozen errors. */
const dataLossOriginMonths = new WeakMap<object, string>();
export const markCudyrDataLossMonth = (err: unknown, month: string): void => {
  if (err && typeof err === 'object') dataLossOriginMonths.set(err, month);
};
export const getCudyrDataLossMonth = (err: unknown): string | undefined =>
  err && typeof err === 'object' ? dataLossOriginMonths.get(err) : undefined;

export const isFullyOfficialCudyrRange = (
  dataset: CudyrReportDataset,
  rangeMonths: readonly string[]
): boolean =>
  Boolean(dataset.officialSnapshot) ||
  (rangeMonths.length > 0 && rangeMonths.every(m => Boolean(dataset.officialMonths?.includes(m))));

/** R12-14, R13-03 & R30-02: Evicts v2/officialMonths entries and marks remaining overlapping entries unverified. */
export const evictOrInvalidateReportsForMonth = <
  T extends CudyrReportDataset & { cacheVerificationRequired?: boolean },
>(
  reports: Map<string, T>,
  month: string,
  stripOfficial: (dataset: CudyrReportDataset, m: string) => CudyrReportDataset
): void => {
  for (const [id, report] of reports) {
    if (report.to.slice(0, 7) < month || report.from.slice(0, 7) > month) continue;
    if (
      (report.policyVersion === 2 &&
        report.from.slice(0, 7) === month &&
        report.to.slice(0, 7) === month) ||
      report.officialMonths?.includes(month)
    ) {
      reports.delete(id);
    } else {
      reports.set(id, {
        ...(stripOfficial(report, month) as T),
        fullEvidenceLoaded: false,
        observations: [],
        captures: [],
        dischargeAudit: [],
        cacheVerificationRequired: true,
      });
    }
  }
};
