// saveDailyRecordWithClinicalAuthority: one transaction that writes a whole daily record.
const { HttpsError } = require('firebase-functions/v2/https');
const {
  resolveCurrentRevision,
  resolveMonotonicTimestamp,
  assertExpectedRevision,
  assertExpectedVersion,
  assertVerifiableWriteBase,
} = require('./dailyRecordWriteVersionGuards');
const { applyTrustedClinicalCarryover } = require('./clinicalCarryoverSeed');
const { movementRestoreRecord } = require('./movementRestoreSources');
const { getHospitalRef } = require('../runtime/runtimeConfig');
const { addCalendarDays, calendarDayAtUtcNoon } = require('../hospitalCalendarDay');
const {
  readPriorDayForCarryover,
  settleClinicalDerivedFullSave,
} = require('./clinicalDerivedStore');
const { sanitizeLogValue } = require('../logging/redaction');
const { collectClinicalEpisodeCoverage } = require('../generated/sharedDailyRecordContracts.cjs');
const { protectSpecialtyDecisions } = require('../specialty/specialtyDecisionContract');
const { applyPendingSpecialtyRules, isCurrentRapaNuiDay } = require('../specialty/specialtyRules');
const {
  assertTrustedSpecialtyAssignments,
  assertUnusedSpecialtyDecisionIds,
} = require('../specialty/specialtyAuditAuthority');
const {
  isRayenClinicalWriteFenceActive,
  preserveRayenClinicalFields,
  shouldPreserveRayenClinicalFields,
} = require('./dailyRecordClinicalFieldPreservation');
const { normalizeShortString, parsePayload } = require('./dailyRecordWriteRequest');
const {
  assertAuthorizedDailyRecordWriter,
  assertClinicalAuthority,
  assertFullRecordWritePolicy,
  assertNoPatientErasures,
  assertNoPersistedEpisodeDowngrades,
  specialtyEpisodeEnabled,
} = require('./dailyRecordWritePolicy');
const {
  buildAuthorityRecordCompactState,
  buildAuthorityRecordState,
  buildNextMeta,
  buildSlimHistorySnapshot,
  collectChangedPaths,
  hasAlreadyAppliedMutation,
} = require('./dailyRecordWriteRecordState');
const {
  asSpecialtyHttpsError,
  buildAuthorityResponse,
  idempotentAuthority,
  recordAuthorityTelemetry,
  writePostCommitHistorySnapshot,
} = require('./dailyRecordAuthorityOutcome');
const { changedFieldPaths, requestedValues } = require('./dailyRecordFieldWrites');

/**
 * @param {string} date
 * @returns {string | null}
 */
const previousIsoDay = date =>
  Number.isFinite(calendarDayAtUtcNoon(date).getTime()) ? addCalendarDays(date, -1) : null;

/**
 * @param {{
 *   firestore: FirestoreLike,
 *   Timestamp: FirestoreTimestampStaticLike,
 *   resolveRoleForEmail: ResolveRoleForEmailFn,
 * }} deps
 * @returns {(data: unknown, context: CallableContextLike) => Promise<import('./dailyRecordAuthorityOutcome').AuthorityResponse>}
 */
const createFullSaveHandler =
  ({ firestore, Timestamp, resolveRoleForEmail }) =>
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

    const rawData =
      data !== null && typeof data === 'object' && !Array.isArray(data)
        ? /** @type {JsonRecord} */ (data)
        : undefined;
    const parsed = parsePayload(data);
    const { date, expectedLastUpdated, mode, origin, dryRun, responseMode } = parsed;
    const record = /** @type {DailyRecordDoc} */ (parsed.record);
    const syncContract = /** @type {SyncContractInput | undefined} */ (parsed.syncContract);
    const authority = assertClinicalAuthority(record);
    const coverage = collectClinicalEpisodeCoverage(record);

    if (authority.status !== 'ok') {
      await recordAuthorityTelemetry({
        firestore,
        date,
        mode,
        origin,
        dryRun,
        authority,
        coverage,
        syncContract,
        status: 'failure',
        errorCode: 'failed-precondition',
        errorMessage: 'Daily record clinical authority blocked write.',
        startedAt,
      });
      throw new HttpsError(
        'failed-precondition',
        authority.violations.map(violation => violation.message).join(' ')
      );
    }

    const db = firestore;
    const hospitalRef = getHospitalRef(db);
    const docRef = hospitalRef.collection('dailyRecords').doc(date);
    const policyRef = hospitalRef.collection('settings').doc('rayenImportPolicy');
    const specialtyPolicyRef = hospitalRef.collection('specialtyPolicies').doc('active');
    const priorDate = previousIsoDay(date);
    const priorRef = priorDate ? hospitalRef.collection('dailyRecords').doc(priorDate) : null;
    /** @type {number | undefined} */
    let revision;
    /** @type {import('./dailyRecordAuthorityOutcome').AuthorityRecordState | undefined} */
    let recordState;
    /** @type {import('./dailyRecordAuthorityOutcome').ClinicalAuthorityResult} */
    let responseAuthority = authority;
    /** @type {import('./dailyRecordAuthorityOutcome').ClinicalEpisodeCoverage} */
    let responseCoverage = coverage;
    /** @type {import('./clinicalDerivedSplitWritePlan').ClinicalDerivedTelemetry | undefined} */
    let clinicalDerivedTelemetry;

    try {
      txnStartedAt = Date.now();
      await db.runTransaction(async transaction => {
        txnAttempts += 1;
        pendingHistoryData = null;
        clinicalDerivedTelemetry = undefined;
        const snapshot = await transaction.get(docRef);
        // Day bootstrap first writes an empty census, then imports Eloísa. The first
        // occupied write still needs yesterday's confirmed episode decisions.
        /**
         * @param {DailyRecordPatientDoc | null | undefined} patient
         * @returns {boolean}
         */
        const hasActiveEpisodeIdentity = patient =>
          Boolean(
            patient &&
            ['clinicalEpisodeId', 'rut', 'patientName', 'admissionDate'].some(field =>
              String(patient[field] ?? '').trim()
            )
          );
        const snapshotData = /** @type {DailyRecordDoc | undefined} */ (snapshot.data());
        const isEmptyDay =
          !snapshot.exists ||
          !Object.values(snapshotData?.beds || {}).some(
            patient =>
              hasActiveEpisodeIdentity(patient) || hasActiveEpisodeIdentity(patient?.clinicalCrib)
          );
        const priorSnapshot = isEmptyDay && priorRef ? await transaction.get(priorRef) : null;
        if (
          hasAlreadyAppliedMutation({
            snapshot,
            syncContract,
            values: requestedValues(record, collectChangedPaths(syncContract)),
            uid: context.auth?.uid,
          })
        ) {
          const remoteData = /** @type {DailyRecordDoc} */ (snapshot.data() || {});
          responseAuthority = idempotentAuthority;
          responseCoverage = collectClinicalEpisodeCoverage(remoteData);
          revision = resolveCurrentRevision(remoteData);
          recordState = buildAuthorityRecordState({
            record: remoteData,
            lastUpdated: remoteData.lastUpdated,
            meta: remoteData.meta,
          });
          return;
        }

        assertFullRecordWritePolicy({ date, snapshot, record, role });

        if (!dryRun) {
          const changedPaths = collectChangedPaths(syncContract);
          assertVerifiableWriteBase({
            snapshot,
            syncContract,
            expectedLastUpdated,
            requireExactExpectedVersion:
              rawData?.expectedLastUpdated !== undefined &&
              (!changedPaths.length || changedPaths.includes('*')),
          });
        }
        assertExpectedVersion({ snapshot, expectedLastUpdated });
        assertExpectedRevision({ snapshot, syncContract });
        assertNoPatientErasures({ snapshot, record });
        assertNoPersistedEpisodeDowngrades({ snapshot, record });

        const [policySnapshot, specialtyPolicySnapshot] = await Promise.all([
          transaction.get(policyRef),
          specialtyEpisodeEnabled() ? transaction.get(specialtyPolicyRef) : Promise.resolve(null),
        ]);
        const incomingSerialized =
          responseMode === 'compact' && !dryRun ? JSON.stringify(record) : null;
        const remoteData = /** @type {DailyRecordDoc} */ (
          snapshot.exists ? snapshot.data() || {} : {}
        );
        await assertTrustedSpecialtyAssignments({
          transaction,
          hospitalRef,
          records: [remoteData, priorSnapshot?.exists ? priorSnapshot.data() : null],
        });
        let recordForPersistence = shouldPreserveRayenClinicalFields({
          policySnapshot,
          snapshot,
          origin,
          role,
        })
          ? preserveRayenClinicalFields({
              remoteRecord: remoteData,
              incomingRecord: record,
              // A queued device edit names its own paths; those keep what the nurse recorded.
              editedPaths: collectChangedPaths(syncContract),
            })
          : record;
        if (
          !snapshot.exists &&
          isCurrentRapaNuiDay(date) &&
          priorSnapshot?.exists &&
          priorRef &&
          shouldPreserveRayenClinicalFields({ policySnapshot, snapshot, origin, role })
        ) {
          recordForPersistence = applyTrustedClinicalCarryover({
            candidate: recordForPersistence,
            requested: record,
            // A split prior day is seen with its episode documents overlaid.
            priorRecord: await readPriorDayForCarryover({
              transaction,
              priorRef,
              priorData: /** @type {DailyRecordDoc | undefined} */ (priorSnapshot.data()),
            }),
          });
        }
        const derivedSave = settleClinicalDerivedFullSave({
          snapshotExists: snapshot.exists,
          remoteData,
          incoming: record,
          record: recordForPersistence,
          date,
          data: rawData,
          // With the Rayen fence the server drops or reseeds the client's clinical fields.
          keepsClientMovedFields: !shouldPreserveRayenClinicalFields({
            policySnapshot,
            snapshot,
            origin,
            role,
          }),
        });
        recordForPersistence = derivedSave.record;
        clinicalDerivedTelemetry = derivedSave.telemetry || undefined;
        await assertTrustedSpecialtyAssignments({
          transaction,
          hospitalRef,
          records: [movementRestoreRecord(remoteData, recordForPersistence)],
        });
        protectSpecialtyDecisions({
          remoteRecord: remoteData,
          priorRecord: priorSnapshot?.exists ? priorSnapshot.data() : null,
          candidate: recordForPersistence,
          actorUid: context.auth?.uid,
          mutationId: syncContract?.mutationId,
          now: new Date().toISOString(),
          guardScalarChanges: specialtyEpisodeEnabled(),
        });
        const automaticSpecialtyDecisions = specialtyEpisodeEnabled()
          ? applyPendingSpecialtyRules({
              catalogEnabled: isCurrentRapaNuiDay(date),
              eligibleBedIds:
                syncContract?.changedPaths?.length &&
                !syncContract.changedPaths.some(path => path === '*' || path === 'beds')
                  ? [
                      ...new Set(
                        syncContract.changedPaths
                          .filter(path => path.startsWith('beds.'))
                          .map(path => path.split('.')[1] ?? '')
                      ),
                    ]
                  : undefined,
              remoteRecord: remoteData,
              candidate: recordForPersistence,
              policy: specialtyPolicySnapshot?.exists ? specialtyPolicySnapshot.data() : null,
              actorUid: context.auth?.uid,
              mutationId: syncContract?.mutationId,
              now: new Date().toISOString(),
            })
          : [];
        responseAuthority = assertClinicalAuthority(recordForPersistence);
        responseCoverage = collectClinicalEpisodeCoverage(recordForPersistence);
        if (responseAuthority.status !== 'ok') {
          throw new HttpsError(
            'failed-precondition',
            responseAuthority.violations.map(violation => violation.message).join(' ')
          );
        }

        if (dryRun) {
          return;
        }

        await assertUnusedSpecialtyDecisionIds({
          transaction,
          docRef,
          decisions: automaticSpecialtyDecisions,
        });

        const now = resolveMonotonicTimestamp(Timestamp, remoteData?.lastUpdated);
        if (snapshot.exists) {
          // El snapshot de historial se escribe DESPUÉS del commit y adelgazado:
          // dentro de la transacción duplicaba el payload del registro completo
          // y alargaba cada escritura autoritativa sin proteger ningún invariante.
          pendingHistoryData = buildSlimHistorySnapshot(snapshot.data() || {}, now);
        }

        const nextMeta = buildNextMeta({
          remoteData,
          syncContract,
          now,
          record: recordForPersistence,
          fenced: isRayenClinicalWriteFenceActive(policySnapshot),
          // Only what this save changes: the other fields keep the edit that wrote them.
          writtenPaths: snapshot.exists
            ? changedFieldPaths(remoteData, recordForPersistence)
            : ['*'],
          writerUid: context.auth?.uid,
        });
        revision = nextMeta.revision;
        const canReturnCompactState =
          Boolean(incomingSerialized) &&
          !clinicalDerivedTelemetry &&
          automaticSpecialtyDecisions.length === 0 &&
          JSON.stringify(recordForPersistence) === incomingSerialized;
        recordState =
          (canReturnCompactState
            ? buildAuthorityRecordCompactState({
                lastUpdated: now,
                meta: nextMeta,
              })
            : undefined) ??
          buildAuthorityRecordState({
            record: recordForPersistence,
            lastUpdated: now,
            meta: nextMeta,
          });
        transaction.set(docRef, {
          ...recordForPersistence,
          meta: nextMeta,
          lastUpdated: now,
        });
        automaticSpecialtyDecisions.forEach(decision => {
          transaction.set(
            docRef.collection('specialtyDecisions').doc(decision.decisionId),
            decision
          );
        });
      });
      txnMs = Date.now() - txnStartedAt;

      const [resolvedHistoryMs] = await Promise.all([
        writePostCommitHistorySnapshot({ docRef, date, pendingHistoryData }),
        recordAuthorityTelemetry({
          firestore,
          date,
          mode,
          origin,
          dryRun,
          authority: responseAuthority,
          coverage: responseCoverage,
          syncContract,
          status: 'success',
          startedAt,
          timings: buildTimings(),
          clinicalDerived: clinicalDerivedTelemetry,
        }),
      ]);
      historyMs = resolvedHistoryMs;

      return buildAuthorityResponse({
        date,
        mode,
        authority: responseAuthority,
        coverage: responseCoverage,
        revision,
        mutationId: normalizeShortString(syncContract?.mutationId),
        recordState,
      });
    } catch (error) {
      const handledError = asSpecialtyHttpsError(error);
      if (handledError instanceof HttpsError) {
        await recordAuthorityTelemetry({
          firestore,
          date,
          mode,
          origin,
          dryRun,
          authority,
          coverage,
          syncContract,
          status: 'failure',
          errorCode: handledError.code,
          errorMessage: handledError.message,
          startedAt,
          timings: buildTimings(),
          clinicalDerived: clinicalDerivedTelemetry,
        });
        throw handledError;
      }

      console.error(
        'Error saving daily record with clinical authority',
        sanitizeLogValue({ email, date, error: handledError })
      );
      throw new HttpsError('internal', 'Failed to save daily record with clinical authority.');
    }
  };

module.exports = { createFullSaveHandler };
