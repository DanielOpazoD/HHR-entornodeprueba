// patchDailyRecordWithClinicalAuthority: one transaction that writes only the patched paths.
const { HttpsError } = require('firebase-functions/v2/https');
const {
  resolveCurrentRevision,
  resolveMonotonicTimestamp,
  toIsoTimestamp,
  assertExpectedRevision,
  assertExpectedVersion,
  assertVerifiableWriteBase,
  assertExactExpectedVersion,
} = require('./dailyRecordWriteVersionGuards');
const { getHospitalRef } = require('../runtime/runtimeConfig');
const { createClinicalDerivedStore } = require('./clinicalDerivedStore');
const { collectClinicalEpisodeCoverage } = require('../generated/sharedDailyRecordContracts.cjs');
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
} = require('./dailyRecordClinicalFieldPreservation');
const { normalizeShortString, parsePatchPayload } = require('./dailyRecordWriteRequest');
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
    const checkpoint =
      !assertPatchBase &&
      !intentionalBedClear &&
      !specialtyIntent &&
      Object.hasOwn(patch, 'rayenSync');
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
        if (!dryRun || checkpoint)
          assertVerifiableWriteBase({
            snapshot,
            syncContract,
            expectedLastUpdated,
            requireExactExpectedVersion: checkpoint,
          });
        if (intentionalBedClear) assertExactExpectedVersion({ snapshot, expectedLastUpdated });
        else assertExpectedVersion({ snapshot, expectedLastUpdated });
        assertExpectedRevision({ snapshot, syncContract });
        const auditBedIds = collectPatchSpecialtyAuditBedIds(remoteData, patch, specialtyIntent);
        await assertTrustedSpecialtyAssignments({
          transaction,
          hospitalRef,
          records: [remoteData],
          bedIds: auditBedIds,
        });
        if (specialtyIntent && specialtyEnabled && !specialtyPolicySnapshot?.exists) {
          throw new HttpsError(
            'failed-precondition',
            'Specialty policy must be published before clinical decisions.'
          );
        }
        /** @type {JsonRecord | null} */
        let aiDecision = null;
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
        const authorizedPatch = checkpoint
          ? rayenCheckpointPatch({ date, snapshot, role, patch })
          : canonicalIntentionalBedClearPatch || patch;
        if (!checkpoint) {
          const inspection = inspectAuthorizedPatch({
            remoteData,
            patch: authorizedPatch,
            role,
            intentionalBedClear,
          });
          if (inspection.requiresStructuralAuthority)
            assertStructuralPatchPolicy({ policySnapshot });
        }
        if (isRayenClinicalWriteFenceActive(policySnapshot) && !intentionalBedClear) {
          assertNoRayenClinicalOwnedPatch(patch);
        }
        assertNursePatchWindow({ date, role });
        // Phase 1a split (clinicalDerivedStore): null unless moved fields go to a split day.
        const derivedSplit = await clinicalDerived.preparePatchSplit({
          transaction,
          dayRef: docRef,
          date,
          remoteData,
          patch: authorizedPatch,
          data,
        });
        clinicalDerivedTelemetry = derivedSplit?.telemetry;
        const now = resolveMonotonicTimestamp(Timestamp, remoteData.lastUpdated);
        const patchedCandidate = /** @type {DailyRecordDoc} */ (
          applyPatchToRecord({
            date,
            remoteData,
            patch: authorizedPatch,
          })
        );
        const patchedRecord =
          isRayenClinicalWriteFenceActive(policySnapshot) && !intentionalBedClear
            ? preserveRayenClinicalFields({
                remoteRecord: remoteData,
                incomingRecord: patchedCandidate,
                // Los dispositivos editados a mano ya pasaron la valla: solo
                // se restauran las mediciones exclusivas del lote.
                fields: RAYEN_BATCH_ONLY_CLINICAL_FIELDS,
              })
            : patchedCandidate;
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
        const decisions = [...specialtyDecisions, ...automaticSpecialtyDecisions];
        await assertUnusedSpecialtyDecisionIds({ transaction, docRef, decisions });
        assertNoPatientErasures({
          snapshot,
          record: patchedRecord,
          intentionalBedClear,
        });
        assertNoPersistedEpisodeDowngrades({ snapshot, record: patchedRecord });
        // The fields this write stores: the patch and the specialty fields the server changed.
        const writtenPaths = [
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
        if (!checkpoint) pendingHistoryData = buildSlimHistorySnapshot(remoteData, now);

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
