// patchDailyRecordWithClinicalAuthority: one transaction that writes only the patched paths.
const { HttpsError } = require('firebase-functions/v2/https');
const {
  resolveCurrentRevision,
  resolveMonotonicTimestamp,
  toIsoTimestamp,
  toMillis,
  assertExpectedRevision,
  assertExpectedVersion,
  assertVerifiableWriteBase,
  assertExactExpectedVersion,
} = require('./dailyRecordWriteVersionGuards');
const { getHospitalRef } = require('../runtime/runtimeConfig');
const {
  createClinicalDerivedStore,
  isClinicalDerivedSplitDay,
  remoteHoldersByEpisode,
} = require('./clinicalDerivedStore');
const { withMovedFieldsOf } = require('./clinicalDerivedHolders');
const {
  collectClinicalEpisodeCoverage,
  isClinicalDerivedDocId,
} = require('../generated/sharedDailyRecordContracts.cjs');
const { protectSpecialtyDecisions, getPatient } = require('../specialty/specialtyDecisionContract');
const {
  applyPendingSpecialtyRules,
  isCurrentRapaNuiDay,
  normalizeCode,
  validCode,
} = require('../specialty/specialtyRules');
const {
  assertTrustedSpecialtyAssignments,
  assertUnusedSpecialtyDecisionIds,
} = require('../specialty/specialtyAuditAuthority');
const { buildJevEvidence } = require('../specialty/specialtyJevEvidence');
const {
  RAYEN_BATCH_ONLY_CLINICAL_FIELDS,
  isRayenClinicalWriteFenceActive,
  preserveRayenClinicalFields,
  verifiedAdoptedManualEpisodeId,
} = require('./dailyRecordClinicalFieldPreservation');
const {
  isPlainObject,
  normalizeShortString,
  parsePatchPayload,
} = require('./dailyRecordWriteRequest');
const {
  assertAuthorizedDailyRecordWriter,
  assertClinicalAuthority,
  assertNoPatientErasures,
  assertNoPersistedEpisodeDowngrades,
  assertNoRayenClinicalOwnedPatch,
  assertNursePatchWindow,
  assertStructuralPatchPolicy,
  inspectAuthorizedPatch,
  rayenCheckpointPatch,
  specialtyEpisodeEnabled,
} = require('./dailyRecordWritePolicy');
const {
  findActiveMovementLineageConflicts,
  hasSameValuesAtPaths,
  isBedTreePath,
  isMovementReclassificationPatch,
  isMovementRootPath,
  isPlainDayFieldPatch,
  isStaffingPatchPath,
  resolvePlainDayFieldPatch,
} = require('./dailyRecordPlainFieldMerge');
const { assertIntentionalBedClearRequest } = require('./dailyRecordIntentionalBedClear');
const {
  applyPatchToRecord,
  buildAuthorityRecordDeltaState,
  buildAuthorityRecordState,
  buildNextMeta,
  buildSlimHistorySnapshot,
  hasAlreadyAppliedMutation,
  readValueAtPath,
  specialtyFieldSnapshot,
} = require('./dailyRecordWriteRecordState');
const {
  finalizeDailyRecordWriteSuccess,
  handleDailyRecordWriteFailure,
  idempotentAuthority,
} = require('./dailyRecordAuthorityOutcome');

/**
 * @typedef {import('../specialty/specialtyDecisionContract').ParsedSpecialtyIntent} ParsedSpecialtyIntent
 */

/**
 * Extracts clinical episode IDs referenced inside a raw patch value (bed object, crib object,
 * or scalar clinicalEpisodeId string).
 *
 * @param {unknown} value
 * @returns {string[]}
 */
const extractEpisodeIdsFromPatchValue = value => {
  /** @type {string[]} */
  const ids = [];
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) ids.push(trimmed);
    return ids;
  }
  if (!value || typeof value !== 'object') return ids;
  const record = /** @type {JsonRecord} */ (value);
  if (typeof record.clinicalEpisodeId === 'string' && record.clinicalEpisodeId.trim()) {
    ids.push(record.clinicalEpisodeId.trim());
  }
  const crib = record.clinicalCrib;
  if (crib && typeof crib === 'object') {
    const cribEpisodeId = /** @type {JsonRecord} */ (crib).clinicalEpisodeId;
    if (typeof cribEpisodeId === 'string' && cribEpisodeId.trim()) {
      ids.push(cribEpisodeId.trim());
    }
  }
  return ids;
};

/**
 * Collects beds in `remoteData` whose specialty provenance can affect this patch:
 * every touched bed plus any source bed sharing an episode with a touched bed (e.g. bed move).
 * Returns `undefined` when the root `beds` map itself is patched (verify all beds).
 *
 * @param {DailyRecordDoc} remoteData
 * @param {JsonRecord} rawPatch
 * @param {ParsedSpecialtyIntent | null} specialtyIntent
 * @returns {Set<string> | undefined}
 */
const collectPatchSpecialtyAuditBedIds = (remoteData, rawPatch, specialtyIntent) => {
  if (Object.hasOwn(rawPatch, 'beds')) return undefined;
  /** @type {Set<string>} */
  const relevantBedIds = new Set();
  /** @type {Set<string>} */
  const touchedEpisodes = new Set();
  for (const [path, value] of Object.entries(rawPatch)) {
    if (!path.startsWith('beds.')) continue;
    const segments = path.split('.');
    const bedId = segments[1] || '';
    if (!bedId) continue;
    relevantBedIds.add(bedId);
    if (
      segments.length === 2 ||
      (segments.length === 3 && segments[2] === 'clinicalCrib') ||
      path.endsWith('.clinicalEpisodeId')
    ) {
      for (const episodeId of extractEpisodeIdsFromPatchValue(value)) {
        touchedEpisodes.add(episodeId);
      }
    }
  }
  if (specialtyIntent?.bedId) relevantBedIds.add(specialtyIntent.bedId);
  if (typeof specialtyIntent?.episodeId === 'string' && specialtyIntent.episodeId.trim()) {
    touchedEpisodes.add(specialtyIntent.episodeId.trim());
  }
  if (relevantBedIds.size === 0) return relevantBedIds;

  for (const bedId of relevantBedIds) {
    for (const target of /** @type {const} */ (['bed', 'clinicalCrib'])) {
      const patient = getPatient(remoteData, bedId, target);
      const episodeId =
        typeof patient?.clinicalEpisodeId === 'string' ? patient.clinicalEpisodeId.trim() : '';
      if (episodeId) touchedEpisodes.add(episodeId);
    }
  }
  if (touchedEpisodes.size > 0) {
    for (const bedId of Object.keys(remoteData?.beds || {})) {
      if (relevantBedIds.has(bedId)) continue;
      for (const target of /** @type {const} */ (['bed', 'clinicalCrib'])) {
        const patient = getPatient(remoteData, bedId, target);
        const episodeId =
          typeof patient?.clinicalEpisodeId === 'string' ? patient.clinicalEpisodeId.trim() : '';
        if (episodeId && touchedEpisodes.has(episodeId)) {
          relevantBedIds.add(bedId);
          break;
        }
      }
    }
  }
  return relevantBedIds;
};

/**
 * Checks whether any touched non-crib bed actually needs the `specialtyPolicies/active` catalog
 * for automatic specialty resolution (pending episode + valid CIE-10 code).
 *
 * @param {DailyRecordDoc} remoteData
 * @param {DailyRecordDoc} patchedRecord
 * @param {string[]} eligibleBedIds
 * @returns {boolean}
 */
const needsSpecialtyPolicyCatalog = (remoteData, patchedRecord, eligibleBedIds) => {
  for (const bedId of eligibleBedIds) {
    const patient = getPatient(patchedRecord, bedId, 'bed');
    if (!patient || typeof patient !== 'object') continue;
    if (patient.isBlocked || patient.bedMode === 'Cuna') continue;
    const episodeId =
      typeof patient.clinicalEpisodeId === 'string' ? patient.clinicalEpisodeId.trim() : '';
    if (!episodeId) continue;
    const existingSpecialty = typeof patient.specialty === 'string' ? patient.specialty.trim() : '';
    if (existingSpecialty || patient.specialtyAssignment != null) continue;
    const remote = getPatient(remoteData, bedId, 'bed');
    const remoteEpisodeId =
      typeof remote?.clinicalEpisodeId === 'string' ? remote.clinicalEpisodeId.trim() : '';
    const remoteSpecialty = typeof remote?.specialty === 'string' ? remote.specialty.trim() : '';
    if (
      remote &&
      remoteEpisodeId === episodeId &&
      (remoteSpecialty || remote.specialtyAssignment != null)
    )
      continue;
    if (validCode(normalizeCode(patient.cie10Code))) return true;
  }
  return false;
};

/**
 * True when a patch is a Rayen `applied` census checkpoint (new run or malformed stamp) that
 * must stay bound to the strict 2-key checkpoint contract. Terminal audit updates (`complete`,
 * `partial`, `failed`) or repairs of the same already-applied run flow through `dayField`.
 *
 * @param {JsonRecord} patch
 * @param {DailyRecordDoc} remoteData
 * @returns {boolean}
 */
const isAppliedRayenCheckpoint = (patch, remoteData) => {
  if (!Object.hasOwn(patch, 'rayenSync')) return false;
  const stamp = patch.rayenSync;
  if (!isPlainObject(stamp)) return true;
  if (stamp.status !== 'applied') return false;
  const remoteRunId =
    isPlainObject(remoteData?.rayenSync) && typeof remoteData.rayenSync.runId === 'string'
      ? remoteData.rayenSync.runId
      : null;
  return !remoteRunId || stamp.runId !== remoteRunId;
};

/**
 * @param {SyncContractInput | undefined} syncContract
 * @returns {number | undefined}
 */
const readPatchBaseRevision = syncContract => {
  const value = syncContract?.baseRevision;
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value.trim()))) {
    return undefined;
  }
  const revision = Number(value);
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : undefined;
};

/**
 * @param {{
 *   remoteData: DailyRecordDoc,
 *   syncContract: SyncContractInput | undefined,
 *   expectedLastUpdated: string | undefined,
 * }} params
 * @returns {boolean}
 */
const isPatchBaseCurrent = ({ remoteData, syncContract, expectedLastUpdated }) => {
  const baseRevision = readPatchBaseRevision(syncContract);
  const remoteRevision = resolveCurrentRevision(remoteData);
  if (baseRevision !== undefined && baseRevision !== remoteRevision) {
    return false;
  }
  if (expectedLastUpdated !== undefined) {
    const remoteIso = toIsoTimestamp(remoteData.lastUpdated);
    const expectedIso = toIsoTimestamp(expectedLastUpdated);
    if (!remoteIso || !expectedIso) return false;
    if (baseRevision === undefined) {
      return remoteIso === expectedIso;
    }
    if (toMillis(remoteData.lastUpdated) > toMillis(expectedLastUpdated)) {
      return false;
    }
  }
  return baseRevision !== undefined || expectedLastUpdated !== undefined;
};

/**
 * On a clinicalDerived split day, a whole-bed replacement (e.g. atomic discharge, mother-only
 * discharge promoting a newborn from `clinicalCrib`, or movement undo) preserves trusted moved
 * fields (`vitalSignsHistory`, `clinicalSyncCheckpoint`) by episode across beds, cribs, and
 * movement restores (matching `settleClinicalDerivedFullSave`), while stripping untrusted inline
 * client values.
 *
 * @param {DailyRecordDoc} remoteData
 * @param {DailyRecordDoc} patchedRecord
 * @param {JsonRecord} authorizedPatch
 * @returns {DailyRecordDoc}
 */
const stripReembeddedSplitFieldsOnReplacedBeds = (remoteData, patchedRecord, authorizedPatch) => {
  if (!isClinicalDerivedSplitDay(remoteData) || !isPlainObject(patchedRecord.beds)) {
    return patchedRecord;
  }
  const replacedBedIds = Object.keys(authorizedPatch)
    .filter(path => /^beds\.[^.]+$/.test(path))
    .map(path => path.slice('beds.'.length));
  if (replacedBedIds.length === 0) return patchedRecord;
  /** @type {Record<string, DailyRecordPatientDoc | undefined>} */
  const nextBeds = { ...patchedRecord.beds };
  const remoteHolders = remoteHoldersByEpisode(remoteData, patchedRecord);
  /** @param {JsonRecord} holder @returns {JsonRecord} */
  const settleHolder = holder => {
    const id = String(holder.clinicalEpisodeId ?? '').trim();
    if (!isClinicalDerivedDocId(id)) return holder;
    const adoptedId = verifiedAdoptedManualEpisodeId(holder);
    const adoptedRemote = adoptedId ? remoteHolders.get(adoptedId) : undefined;
    const remoteMatch =
      remoteHolders.get(id) ??
      (adoptedRemote && !String(adoptedRemote.rut ?? '').trim() ? adoptedRemote : undefined);
    return withMovedFieldsOf(holder, remoteMatch);
  };
  for (const bedId of replacedBedIds) {
    const incomingBed = nextBeds[bedId];
    if (!isPlainObject(incomingBed)) continue;
    const settledBed = settleHolder(incomingBed);
    if (isPlainObject(settledBed.clinicalCrib)) {
      settledBed.clinicalCrib = settleHolder(settledBed.clinicalCrib);
    }
    nextBeds[bedId] = /** @type {DailyRecordPatientDoc} */ (settledBed);
  }
  return { ...patchedRecord, beds: nextBeds };
};

/**
 * @param {{
 *   firestore: FirestoreLike,
 *   Timestamp: FirestoreTimestampStaticLike,
 *   FieldValue: FirestoreFieldValueStaticLike,
 *   resolveRoleForEmail: ResolveRoleForEmailFn,
 *   assertPatchBase?: (
 *     snapshot: any,
 *     data: any,
 *     transaction: FirestoreTransactionLike,
 *     context: CallableContextLike
 *   ) => Promise<void> | void,
 * }} deps
 * @returns {(data: unknown, context: CallableContextLike) => Promise<import('./dailyRecordAuthorityOutcome').AuthorityResponse>}
 */
const createPatchHandler =
  ({ firestore, Timestamp, FieldValue, resolveRoleForEmail, assertPatchBase }) =>
  async (data, context) => {
    const startedAt = Date.now();
    const { email, role } = await assertAuthorizedDailyRecordWriter({
      context,
      resolveRoleForEmail,
    });
    const authMs = Date.now() - startedAt;
    let txnStartedAt = 0;
    let txnMs = 0;
    let txnAttempts = 0;
    let historyMs = 0;
    /** @type {JsonRecord | null} */
    let pendingHistoryData = null;
    const buildTimings = () => ({
      authMs,
      txnMs: txnMs || (txnStartedAt ? Date.now() - txnStartedAt : 0),
      txnAttempts,
      historyMs,
    });
    const parsed = parsePatchPayload(data);
    const { date, mode, origin, dryRun, expectedLastUpdated, responseMode } = parsed;
    const patch = /** @type {JsonRecord} */ (parsed.patch);
    const syncContract = /** @type {SyncContractInput | undefined} */ (parsed.syncContract);
    const intentionalBedClear =
      /** @type {import('./dailyRecordIntentionalBedClear').IntentionalBedClearRequest | null} */ (
        parsed.intentionalBedClear
      );
    const specialtyIntent = /** @type {ParsedSpecialtyIntent | null} */ (parsed.specialtyIntent);
    const db = firestore;
    const hospitalRef = getHospitalRef(db);
    const docRef = hospitalRef.collection('dailyRecords').doc(date);
    const policyRef = hospitalRef.collection('settings').doc('rayenImportPolicy');
    const specialtyPolicyRef = hospitalRef.collection('specialtyPolicies').doc('active');
    const aiRequestRef =
      specialtyIntent?.kind === 'accept_ai'
        ? hospitalRef.collection('specialtyAiRequests').doc(specialtyIntent.requestId)
        : null;
    /** @type {import('./dailyRecordAuthorityOutcome').ClinicalAuthorityResult | undefined} */
    let authority;
    /** @type {import('./dailyRecordAuthorityOutcome').ClinicalEpisodeCoverage | undefined} */
    let coverage;
    /** @type {number | undefined} */
    let revision;
    /** @type {import('./dailyRecordAuthorityOutcome').AuthorityRecordState | undefined} */
    let recordState;
    /** @type {import('./clinicalDerivedSplitWritePlan').ClinicalDerivedTelemetry | undefined} */
    let clinicalDerivedTelemetry;
    const clinicalDerived = createClinicalDerivedStore({ FieldValue });
    const mutationId = normalizeShortString(syncContract?.mutationId);

    try {
      txnStartedAt = Date.now();
      await db.runTransaction(async transaction => {
        txnAttempts += 1;
        pendingHistoryData = null;
        clinicalDerivedTelemetry = undefined;
        const specialtyEnabled = specialtyEpisodeEnabled();
        const eagerReadSpecialtyPolicy = specialtyEnabled && Boolean(specialtyIntent);
        const [snapshot, policySnapshot, ...optional] = await transaction.getAll(
          docRef,
          policyRef,
          ...(eagerReadSpecialtyPolicy ? [specialtyPolicyRef] : []),
          ...(aiRequestRef ? [aiRequestRef] : [])
        );
        let specialtyPolicySnapshot = eagerReadSpecialtyPolicy ? optional.shift() : null;
        const [aiRequestSnapshot] = optional;
        if (!snapshot.exists) {
          throw new HttpsError(
            'failed-precondition',
            'Daily record partial patch requires an existing record.'
          );
        }

        if (assertPatchBase) await assertPatchBase(snapshot, data, transaction, context);
        const remoteData = /** @type {DailyRecordDoc} */ (snapshot.data() || {});
        if (
          hasAlreadyAppliedMutation({
            snapshot,
            syncContract,
            values: patch,
            uid: context.auth?.uid,
          })
        ) {
          authority = idempotentAuthority;
          coverage = collectClinicalEpisodeCoverage(remoteData);
          revision = resolveCurrentRevision(remoteData);
          recordState = buildAuthorityRecordState({
            record: remoteData,
            lastUpdated: remoteData.lastUpdated,
            meta: remoteData.meta,
          });
          return;
        }

        const checkpoint =
          !assertPatchBase &&
          !intentionalBedClear &&
          !specialtyIntent &&
          isAppliedRayenCheckpoint(patch, remoteData);
        const patchKeys = Object.keys(patch);
        const hasStaffingPath = patchKeys.some(isStaffingPatchPath);
        const isReclassification = isMovementReclassificationPatch(patch);
        const allowPlainFieldMerge =
          !checkpoint &&
          !intentionalBedClear &&
          !specialtyIntent &&
          !parsed.exactCas &&
          isPlainDayFieldPatch(patch);
        const requiresExactVersion =
          Boolean(intentionalBedClear) ||
          checkpoint ||
          parsed.exactCas ||
          hasStaffingPath ||
          isReclassification;

        if (
          checkpoint &&
          !(
            Number.isSafeInteger(syncContract?.baseRevision) &&
            Number(syncContract?.baseRevision) > 0
          )
        ) {
          throw new HttpsError(
            'failed-precondition',
            'A Rayen checkpoint requires a base revision.'
          );
        }

        /** @type {JsonRecord} */
        let authorizedPatch = patch;
        let hasBedOrOverridePath = false;
        let aiDecision = /** @type {JsonRecord | null} */ (null);

        if (allowPlainFieldMerge) {
          // Validate role, field shapes, and nurse editing window before inspecting/merging values.
          inspectAuthorizedPatch({
            remoteData,
            patch,
            role,
            intentionalBedClear,
            date,
          });
          assertNursePatchWindow({ date, role });

          if (!dryRun) {
            const hasBaseRevision = readPatchBaseRevision(syncContract) !== undefined;
            const hasBaseTimestamp = Boolean(toIsoTimestamp(expectedLastUpdated));
            if (!hasBaseRevision && !hasBaseTimestamp) {
              assertVerifiableWriteBase({
                snapshot,
                syncContract,
                expectedLastUpdated,
              });
            }
          }

          if (!dryRun && remoteData.lastUpdated && hasSameValuesAtPaths(remoteData, patch)) {
            authority = idempotentAuthority;
            coverage = collectClinicalEpisodeCoverage(remoteData);
            revision = resolveCurrentRevision(remoteData);
            recordState = buildAuthorityRecordState({
              record: remoteData,
              lastUpdated: remoteData.lastUpdated,
              meta: remoteData.meta,
            });
            return;
          }

          const baseCurrent = isPatchBaseCurrent({
            remoteData,
            syncContract,
            expectedLastUpdated,
          });
          if (!baseCurrent) {
            if (parsed.baseValues) {
              const merged = resolvePlainDayFieldPatch({
                remoteData,
                patch,
                baseValues: parsed.baseValues,
              });
              if (merged.kind === 'conflict') {
                throw new HttpsError(
                  'aborted',
                  `${merged.reason}: Daily record field "${merged.path}" changed elsewhere.`
                );
              }
              authorizedPatch = merged.resolvedPatch;
            } else {
              assertExpectedRevision({ snapshot, syncContract });
              if (!dryRun) {
                assertVerifiableWriteBase({
                  snapshot,
                  syncContract,
                  expectedLastUpdated,
                });
              }
              assertExpectedVersion({ snapshot, expectedLastUpdated });
            }
          }
        } else {
          if (!dryRun || checkpoint)
            assertVerifiableWriteBase({
              snapshot,
              syncContract,
              expectedLastUpdated,
              requireExactExpectedVersion:
                checkpoint || (requiresExactVersion && Boolean(expectedLastUpdated)),
            });
          if (intentionalBedClear || (requiresExactVersion && expectedLastUpdated)) {
            assertExactExpectedVersion({ snapshot, expectedLastUpdated });
          } else {
            assertExpectedVersion({ snapshot, expectedLastUpdated });
          }
          assertExpectedRevision({ snapshot, syncContract });

          const auditBedIds = collectPatchSpecialtyAuditBedIds(remoteData, patch, specialtyIntent);
          if (auditBedIds === undefined || auditBedIds.size > 0) {
            await assertTrustedSpecialtyAssignments({
              transaction,
              hospitalRef,
              records: [remoteData],
              bedIds: auditBedIds,
            });
          }
          if (specialtyIntent && specialtyEnabled && !specialtyPolicySnapshot?.exists) {
            throw new HttpsError(
              'failed-precondition',
              'Specialty policy must be published before clinical decisions.'
            );
          }
          if (specialtyIntent?.kind === 'accept_ai') {
            const request = aiRequestSnapshot?.exists ? aiRequestSnapshot.data() : null;
            const policy = specialtyPolicySnapshot?.exists ? specialtyPolicySnapshot.data() : null;
            const patient = getPatient(remoteData, specialtyIntent.bedId, specialtyIntent.target);
            /** @type {string | null | undefined} */
            let digest = null;
            try {
              digest = buildJevEvidence({
                date,
                bedId: specialtyIntent.bedId,
                target: specialtyIntent.target,
                patient,
                policy,
              })?.digest;
            } catch {
              /* Invalid catalog or evidence fails closed. */
            }
            const expiresAt = String(request?.expiresAt);
            const requestResult =
              request?.result && typeof request.result === 'object'
                ? /** @type {JsonRecord} */ (request.result)
                : null;
            if (
              !specialtyEnabled ||
              process.env.HHR_JEV_CLINICAL_APPROVED !== 'enabled' ||
              !isCurrentRapaNuiDay(date) ||
              policy?.aiMode !== 'consultative' ||
              !request ||
              !requestResult ||
              request.status !== 'complete' ||
              request.requesterUid !== context.auth?.uid ||
              request.date !== date ||
              request.bedId !== specialtyIntent.bedId ||
              request.target !== specialtyIntent.target ||
              request.episodeId !== specialtyIntent.episodeId ||
              request.policyRevision !== policy.revision ||
              request.digest !== digest ||
              !digest ||
              !Number.isFinite(Date.parse(expiresAt)) ||
              Date.parse(expiresAt) <= Date.now() ||
              requestResult.specialty !== specialtyIntent.value ||
              requestResult.choice === 'review_required'
            ) {
              throw new HttpsError('aborted', 'Jev suggestion is stale or unavailable.');
            }
            aiDecision = {
              requestId: specialtyIntent.requestId,
              model: requestResult.model,
              promptVersion: requestResult.promptVersion,
            };
          }
          const canonicalIntentionalBedClearPatch = assertIntentionalBedClearRequest({
            patch,
            role,
            expectedLastUpdated,
            intentionalBedClear,
            remoteData,
          });
          authorizedPatch = checkpoint
            ? rayenCheckpointPatch({ date, snapshot, role, patch })
            : canonicalIntentionalBedClearPatch || patch;
          if (!checkpoint) {
            const inspection = inspectAuthorizedPatch({
              remoteData,
              patch: authorizedPatch,
              role,
              intentionalBedClear,
              date,
            });
            if (inspection.requiresStructuralAuthority)
              assertStructuralPatchPolicy({ policySnapshot });
          }
          hasBedOrOverridePath = Object.keys(authorizedPatch).some(isBedTreePath);
          if (
            hasBedOrOverridePath &&
            isRayenClinicalWriteFenceActive(policySnapshot) &&
            !intentionalBedClear
          ) {
            assertNoRayenClinicalOwnedPatch(patch);
          }
          assertNursePatchWindow({ date, role });
        }

        // Phase 1a split (clinicalDerivedStore): null unless moved fields go to a split day.
        const derivedSplit = hasBedOrOverridePath
          ? await clinicalDerived.preparePatchSplit({
              transaction,
              dayRef: docRef,
              date,
              remoteData,
              patch: authorizedPatch,
              data,
            })
          : null;
        clinicalDerivedTelemetry = derivedSplit?.telemetry;
        const now = resolveMonotonicTimestamp(Timestamp, remoteData.lastUpdated);
        const patchedCandidate = /** @type {DailyRecordDoc} */ (
          applyPatchToRecord({
            date,
            remoteData,
            patch: authorizedPatch,
          })
        );
        const hasMovementPatch = Object.keys(authorizedPatch).some(isMovementRootPath);
        if (hasMovementPatch && findActiveMovementLineageConflicts(patchedCandidate).length > 0) {
          throw new HttpsError(
            'aborted',
            'movement_lineage_conflict: Active movement lineage cannot appear in multiple classifications.'
          );
        }

        /** @type {DailyRecordDoc} */
        let patchedRecord = patchedCandidate;
        /** @type {Array<{ decisionId: string, [key: string]: unknown }>} */
        let decisions = [];
        /** @type {string[]} */
        let writtenPaths = Object.keys(authorizedPatch);

        if (hasBedOrOverridePath || specialtyIntent || intentionalBedClear) {
          patchedRecord =
            isRayenClinicalWriteFenceActive(policySnapshot) && !intentionalBedClear
              ? preserveRayenClinicalFields({
                  remoteRecord: remoteData,
                  incomingRecord: patchedCandidate,
                  // Los dispositivos editados a mano ya pasaron la valla: solo
                  // se restauran las mediciones exclusivas del lote.
                  fields: RAYEN_BATCH_ONLY_CLINICAL_FIELDS,
                })
              : patchedCandidate;
          if (!intentionalBedClear) {
            patchedRecord = stripReembeddedSplitFieldsOnReplacedBeds(
              remoteData,
              patchedRecord,
              authorizedPatch
            );
          }
          const specialtyFieldsBefore = specialtyFieldSnapshot(patchedRecord);
          const specialtyDecisions = protectSpecialtyDecisions({
            remoteRecord: remoteData,
            candidate: patchedRecord,
            intent: specialtyEnabled ? specialtyIntent : null,
            patch: authorizedPatch,
            actorUid: context.auth?.uid,
            mutationId: syncContract?.mutationId,
            now: new Date().toISOString(),
            aiDecision,
            guardScalarChanges: specialtyEnabled,
          });
          if (!specialtyEnabled && specialtyIntent) {
            throw new HttpsError('failed-precondition', 'Specialty episode mode is disabled.');
          }
          const eligibleBedIds = [
            ...new Set(
              Object.keys(authorizedPatch)
                .filter(path => path.startsWith('beds.'))
                .map(path => path.split('.')[1] || '')
                .filter(Boolean)
            ),
          ];
          const catalogEnabled = isCurrentRapaNuiDay(date);
          if (
            specialtyEnabled &&
            !specialtyIntent &&
            catalogEnabled &&
            !specialtyPolicySnapshot &&
            needsSpecialtyPolicyCatalog(remoteData, patchedRecord, eligibleBedIds)
          ) {
            specialtyPolicySnapshot = await transaction.get(specialtyPolicyRef);
          }
          const automaticSpecialtyDecisions =
            specialtyEnabled && !specialtyIntent
              ? applyPendingSpecialtyRules({
                  catalogEnabled,
                  remoteRecord: remoteData,
                  candidate: patchedRecord,
                  policy: specialtyPolicySnapshot?.exists ? specialtyPolicySnapshot.data() : null,
                  actorUid: context.auth?.uid,
                  mutationId: syncContract?.mutationId,
                  now: new Date().toISOString(),
                  eligibleBedIds,
                })
              : [];
          decisions = [...specialtyDecisions, ...automaticSpecialtyDecisions];
          await assertUnusedSpecialtyDecisionIds({ transaction, docRef, decisions });
          assertNoPatientErasures({
            snapshot,
            record: patchedRecord,
            intentionalBedClear,
          });
          assertNoPersistedEpisodeDowngrades({ snapshot, record: patchedRecord });
          // The fields this write stores: the patch and the specialty fields the server changed.
          writtenPaths = [
            ...Object.keys(authorizedPatch),
            ...[...specialtyFieldSnapshot(patchedRecord)]
              .filter(
                ([path, value]) =>
                  specialtyFieldsBefore.get(path) !== value &&
                  !Object.keys(authorizedPatch).some(
                    patchedPath => path === patchedPath || path.startsWith(`${patchedPath}.`)
                  )
              )
              .map(([path]) => path),
          ];
        }

        if (checkpoint && (decisions.length || writtenPaths.length !== 2)) {
          throw new HttpsError('failed-precondition', 'A checkpoint cannot modify beds.');
        }
        const nextMeta = /** @type {DailyRecordMetaDoc} */ (
          buildNextMeta({
            remoteData,
            syncContract,
            now,
            record: patchedRecord,
            writtenPaths,
            fenced: isRayenClinicalWriteFenceActive(policySnapshot),
            writerUid: context.auth?.uid,
          })
        );
        patchedRecord.meta = nextMeta;
        const derivedWrite = derivedSplit?.plan({
          patchedRecord,
          now,
          mutationId,
        });

        authority = assertClinicalAuthority(patchedRecord);
        coverage = collectClinicalEpisodeCoverage(patchedRecord);
        revision = nextMeta.revision;
        const remoteRevision = resolveCurrentRevision(remoteData);
        const remoteLastUpdatedIso = toIsoTimestamp(remoteData.lastUpdated);
        const canReturnDeltaState =
          responseMode === 'delta' &&
          !dryRun &&
          !derivedSplit &&
          Number(syncContract?.baseRevision) === remoteRevision &&
          typeof expectedLastUpdated === 'string' &&
          remoteLastUpdatedIso === toIsoTimestamp(expectedLastUpdated);
        recordState =
          (canReturnDeltaState && remoteLastUpdatedIso
            ? buildAuthorityRecordDeltaState({
                record: patchedRecord,
                lastUpdated: now,
                meta: nextMeta,
                baseRevision: remoteRevision,
                baseLastUpdated: remoteLastUpdatedIso,
                writtenPaths,
              })
            : undefined) ??
          buildAuthorityRecordState({
            // D8: on a split day, the day exactly as persisted (never an overlaid record).
            record: derivedWrite?.persistedRecord ?? patchedRecord,
            lastUpdated: now,
            meta: nextMeta,
          });

        if (authority.status !== 'ok') {
          throw new HttpsError(
            'failed-precondition',
            authority.violations.map(violation => violation.message).join(' ')
          );
        }

        if (dryRun) {
          return;
        }

        // El snapshot de historial se escribe después del commit y adelgazado.
        // Los parches fuera de camas que piden `historyPolicy: 'skip'` (auditoría Rayen,
        // dotación o campos de entrega) omiten el snapshot para evitar un RTT adicional.
        const skipHistory =
          checkpoint || (parsed.historyPolicy === 'skip' && !hasBedOrOverridePath);
        if (!skipHistory) pendingHistoryData = buildSlimHistorySnapshot(remoteData, now);

        // Escribir sólo los paths tocados (con sus valores FINALES, ya
        // canonicalizados en patchedRecord) en lugar de reescribir el registro
        // completo (~0,5MB): el documento resultante es idéntico al set()
        // anterior y el payload de la transacción baja de cientos de KB a KBs.
        /** @type {JsonRecord} */
        const txnUpdate = { date, meta: patchedRecord.meta, lastUpdated: now };
        writtenPaths.forEach(path => {
          const finalValue = readValueAtPath(patchedRecord, path);
          txnUpdate[path] = finalValue === undefined ? null : finalValue;
        });
        decisions.forEach(decision => {
          transaction.set(
            docRef.collection('specialtyDecisions').doc(decision.decisionId),
            decision
          );
        });
        if (aiRequestRef) {
          transaction.update(aiRequestRef, {
            status: 'accepted',
            acceptedMutationId: mutationId,
            acceptedAt: new Date().toISOString(),
          });
        }
        derivedWrite?.apply(transaction, txnUpdate);
        transaction.update(docRef, txnUpdate);
      });
      txnMs = Date.now() - txnStartedAt;

      return await finalizeDailyRecordWriteSuccess({
        firestore,
        docRef,
        date,
        mode,
        origin,
        dryRun,
        authority: /** @type {import('./dailyRecordAuthorityOutcome').ClinicalAuthorityResult} */ (
          authority
        ),
        coverage: /** @type {import('./dailyRecordAuthorityOutcome').ClinicalEpisodeCoverage} */ (
          coverage
        ),
        syncContract,
        operation: 'patchDailyRecordWithClinicalAuthority',
        revision,
        mutationId,
        recordState,
        pendingHistoryData,
        startedAt,
        timings: buildTimings(),
        clinicalDerived: clinicalDerivedTelemetry,
      });
    } catch (error) {
      return await handleDailyRecordWriteFailure({
        error,
        firestore,
        email,
        date,
        mode,
        origin,
        dryRun,
        authority,
        coverage,
        syncContract,
        operation: 'patchDailyRecordWithClinicalAuthority',
        startedAt,
        timings: buildTimings(),
        clinicalDerived: clinicalDerivedTelemetry,
        logLabel: 'Error patching daily record with clinical authority',
        internalMessage: 'Failed to patch daily record with clinical authority.',
      });
    }
  };

module.exports = { createPatchHandler };
