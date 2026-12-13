import type {
  ClinicalDocumentAuditActor,
  ClinicalDocumentRecord,
  ClinicalDocumentVersionMeta,
  ClinicalDocumentVersionSectionSnapshot,
} from '@/domain/clinical-documents/entities';

export const MAX_CLINICAL_DOCUMENT_VERSION_HISTORY = 30;
export const CLINICAL_DOCUMENT_FULL_SNAPSHOT_TAIL = 10;
export const CLINICAL_DOCUMENT_AUTOSAVE_COALESCE_WINDOW_MS = 5 * 60 * 1000;

export const compactClinicalDocumentVersionHistory = (
  history: ClinicalDocumentVersionMeta[] | undefined
): ClinicalDocumentVersionMeta[] => {
  if (!Array.isArray(history) || history.length === 0) {
    return [];
  }

  const bounded =
    history.length > MAX_CLINICAL_DOCUMENT_VERSION_HISTORY
      ? history.slice(-MAX_CLINICAL_DOCUMENT_VERSION_HISTORY)
      : history;

  const fullSnapshotStartIndex = Math.max(0, bounded.length - CLINICAL_DOCUMENT_FULL_SNAPSHOT_TAIL);
  return bounded.map((entry, index) => {
    if (index >= fullSnapshotStartIndex || !entry.sectionSnapshots?.length) {
      return entry;
    }
    const { sectionSnapshots: _omitted, ...metadataOnly } = entry;
    return metadataOnly;
  });
};

export const buildClinicalDocumentVersionSectionSnapshots = (
  record: Pick<ClinicalDocumentRecord, 'sections'>
): ClinicalDocumentVersionSectionSnapshot[] =>
  [...record.sections]
    .sort((left, right) => left.order - right.order)
    .map(section => ({
      sectionId: section.id,
      title: section.title,
      content: section.content,
      order: section.order,
      kind: section.kind,
    }));

export const resolveClinicalDocumentVersionChangedSectionIds = (
  record: ClinicalDocumentRecord,
  previousVersion?: ClinicalDocumentVersionMeta
): string[] => {
  const currentSnapshots = buildClinicalDocumentVersionSectionSnapshots(record);
  const previousById = new Map(
    (previousVersion?.sectionSnapshots || []).map(snapshot => [snapshot.sectionId, snapshot])
  );

  if (previousVersion && previousById.size === 0) {
    return [];
  }

  if (previousById.size === 0) {
    return currentSnapshots.map(snapshot => snapshot.sectionId);
  }

  return currentSnapshots
    .filter(snapshot => {
      const previous = previousById.get(snapshot.sectionId);
      return (
        !previous ||
        previous.title !== snapshot.title ||
        previous.content !== snapshot.content ||
        previous.order !== snapshot.order ||
        previous.kind !== snapshot.kind
      );
    })
    .map(snapshot => snapshot.sectionId);
};

const canCoalesceAutosaveVersion = (
  previousVersion: ClinicalDocumentVersionMeta | undefined,
  actor: ClinicalDocumentAuditActor,
  reason: ClinicalDocumentVersionMeta['reason'],
  now: string
): boolean => {
  if (reason !== 'autosave' || !previousVersion || previousVersion.reason !== 'autosave') {
    return false;
  }
  if (previousVersion.savedBy.uid !== actor.uid) {
    return false;
  }
  const previousMs = Date.parse(previousVersion.savedAt);
  const nowMs = Date.parse(now);
  if (Number.isNaN(previousMs) || Number.isNaN(nowMs)) {
    return false;
  }
  const deltaMs = nowMs - previousMs;
  return deltaMs >= 0 && deltaMs < CLINICAL_DOCUMENT_AUTOSAVE_COALESCE_WINDOW_MS;
};

export const appendClinicalDocumentVersionHistory = (
  record: ClinicalDocumentRecord,
  actor: ClinicalDocumentAuditActor,
  reason: ClinicalDocumentVersionMeta['reason'],
  now: string
): { currentVersion: number; versionHistory: ClinicalDocumentVersionMeta[] } => {
  const existingHistory = Array.isArray(record.versionHistory) ? record.versionHistory : [];
  const previousVersion = existingHistory.at(-1);
  const nextSnapshots = buildClinicalDocumentVersionSectionSnapshots(record);

  if (canCoalesceAutosaveVersion(previousVersion, actor, reason, now) && previousVersion) {
    const baselineVersion = existingHistory.at(-2);
    const changedSectionIds = baselineVersion
      ? resolveClinicalDocumentVersionChangedSectionIds(record, baselineVersion)
      : Array.from(
          new Set([
            ...(previousVersion.changedSectionIds || []),
            ...resolveClinicalDocumentVersionChangedSectionIds(record, previousVersion),
          ])
        );

    const coalescedEntry: ClinicalDocumentVersionMeta = {
      ...previousVersion,
      savedAt: now,
      savedBy: actor,
      changedSectionIds,
      sectionSnapshots: nextSnapshots,
    };

    return {
      currentVersion: record.currentVersion,
      versionHistory: compactClinicalDocumentVersionHistory([
        ...existingHistory.slice(0, -1),
        coalescedEntry,
      ]),
    };
  }

  const nextVersion = record.currentVersion + 1;
  const nextEntry: ClinicalDocumentVersionMeta = {
    version: nextVersion,
    savedAt: now,
    savedBy: actor,
    reason,
    changedSectionIds: resolveClinicalDocumentVersionChangedSectionIds(record, previousVersion),
    sectionSnapshots: nextSnapshots,
  };

  return {
    currentVersion: nextVersion,
    versionHistory: compactClinicalDocumentVersionHistory([...existingHistory, nextEntry]),
  };
};

export const getClinicalDocumentVersionChangedSectionSnapshots = (
  version: ClinicalDocumentVersionMeta
): ClinicalDocumentVersionSectionSnapshot[] => {
  const changedIds = new Set(version.changedSectionIds || []);
  const snapshots = version.sectionSnapshots || [];

  if (changedIds.size === 0) {
    return [];
  }

  return snapshots.filter(snapshot => changedIds.has(snapshot.sectionId));
};

export const withCurrentClinicalDocumentVersionSnapshotFallback = (
  record: ClinicalDocumentRecord
): ClinicalDocumentVersionMeta[] => {
  const currentSnapshots = buildClinicalDocumentVersionSectionSnapshots(record);

  return record.versionHistory.map(version => {
    if (version.version !== record.currentVersion || version.sectionSnapshots?.length) {
      return version;
    }

    return {
      ...version,
      changedSectionIds:
        version.changedSectionIds && version.changedSectionIds.length > 0
          ? version.changedSectionIds
          : [],
      sectionSnapshots: currentSnapshots,
    };
  });
};
