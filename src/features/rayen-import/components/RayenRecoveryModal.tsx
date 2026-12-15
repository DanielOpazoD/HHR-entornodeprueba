import { canReviewCase, reviewHistory } from '../domain/reviewHistory';
import { formatClinicalDayMonthYearClock } from '@/utils/clinicalTimeZone';
import { signReview, deviceSummary } from '../domain/reviewReceipt';
import { identityPatch } from '../domain/identityReview';
import { RayenIdentityReview } from './RayenIdentityReview';
import { useReviewedBedMove } from '../hooks/useReviewedBedMove';
import { useBedAudit } from '@/hooks/useBedAudit';
import { buildBedMovementAuditDetails } from '@/services/admin/auditClinicalEventCatalog';
import { RayenMovementReview } from './RayenMovementReview';
import {
  movementOptions,
  movementPatch,
  reversibleMove,
  type RecentMove,
} from '../domain/movementReview';
import type { ReviewExit } from '../domain/rayenRecoveryCases';
import { applyPatches } from '@/utils/patchUtils';
import { useRef, useState } from 'react';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import { BaseModal } from '@/components/shared/BaseModal';
import { useAuth } from '@/context/AuthContext';
import {
  useDailyRecordRecord,
  useDailyRecordRecordReader,
  useDailyRecordPersistenceActions,
  useDailyRecordStability,
} from '@/context/DailyRecordContext';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import { canWriteCensusDay } from '@/shared/access/censusDayWriteAccessPolicy';
import { canEditAppModule, isAdminAppRole } from '@/shared/access/operationalAccessPolicy';
import { flushPendingCensusEdits, useCensusSyncProtection } from '@/hooks/useCensusSyncProtection';
import {
  deviceEvidence,
  recoveryCases,
  recoveryCaseKey,
  reviewField,
  type RecoveryCase,
} from '../domain/rayenRecoveryCases';
import { RayenDeviceReview } from './RayenDeviceReview';
import { reviewDevices, type DeviceDecision } from '../domain/deviceReview';
import { formatRayenSyncTargetDate } from './rayenSyncPresentation';

const actions = {
  identity: ['Identidad', 'Verificar identidad'],
  devices: ['Dispositivos invasivos', 'Revisar dispositivos'],
  bed: ['Ubicación', 'Revisar ubicación'],
  discharge: ['Egreso', 'Revisar egreso'],
} as const;

export function RayenRecoveryModal({
  day,
  onClose,
  onReviewExit,
}: {
  day: string;
  onClose: () => void;
  onReviewExit?: ReviewExit;
}) {
  const record = useDailyRecordRecord();
  const { auditPatientMovement } = useBedAudit(record);
  const readRecord = useDailyRecordRecordReader();
  const stability = useDailyRecordStability();
  const moveBed = useReviewedBedMove();
  const { patchRecord } = useDailyRecordPersistenceActions();
  const { currentUser, role } = useAuth();
  const [session] = useState(() => guardAuthoringSession());
  const [actor] = useState(currentUser?.uid);
  const locked = useCensusSyncProtection();
  const [editing, setEditing] = useState('');
  const [lastMove, setLastMove] = useState<RecentMove>();
  const [undoing, setUndoing] = useState(false);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [message, setMessage] = useState('');
  const reviewRecord = record?.date === day ? record : null;
  const cases = recoveryCases(reviewRecord);
  const pending = editing && cases.find(item => recoveryCaseKey(item) === editing);
  // An open pending question hides the history. Undo and corrections still need it.
  const decisions =
    reviewRecord && (!pending || lastMove) ? reviewHistory(reviewRecord, cases) : [];
  const selected =
    pending ||
    (editing &&
      decisions.find(row => row.correction && recoveryCaseKey(row.correction) === editing)
        ?.correction);
  const undoItem =
    lastMove && record && actor
      ? decisions.find(
          row => row.correction && reversibleMove(record, lastMove, row.correction, actor)
        )?.correction
      : undefined;
  const canWrite = () =>
    !!actor &&
    actor === currentUser?.uid &&
    session.isCurrent() &&
    !locked &&
    canEditAppModule(role, 'CENSUS') &&
    canWriteCensusDay(day, isAdminAppRole(role)) &&
    !!stability?.canEditField?.('patientName');

  function current(item: RecoveryCase) {
    const base = readRecord ? readRecord() : record;
    return base && base.date === day && canWrite() && canReviewCase(base, item) ? base : null;
  }
  async function confirm(
    item: RecoveryCase,
    {
      decision,
      target,
      exit,
      swapKey,
      document,
      undo,
    }: {
      decision?: DeviceDecision;
      target?: string;
      exit?: Parameters<ReviewExit>[0];
      swapKey?: string;
      document?: string;
      undo?: RecentMove;
    }
  ) {
    if (!record || !currentUser || working.current || !canWrite()) return;
    let saved = false;
    working.current = true;
    setBusy(true);
    setMessage('');
    try {
      const pending = flushPendingCensusEdits();
      if (pending && !(await pending)) throw new Error();
      const base = current(item);
      if (!base || base.lastUpdated !== record.lastUpdated) throw new Error();
      if (item.kind !== 'devices' && !stability?.canPerformActions) throw new Error();
      if (undo && (!actor || !reversibleMove(base, undo, item, actor))) throw new Error();
      if (exit) {
        const allowed = () => {
          const latest = current(item);
          return !!latest && !!movementOptions(latest, item)?.exits.includes(exit);
        };
        if (!onReviewExit || !allowed()) throw new Error();
        onClose();
        onReviewExit(exit, item.bed, base.beds[item.bed]!, allowed);
        return;
      }
      const prefix = 'beds.' + item.bed + (item.crib ? '.clinicalCrib.' : '.');
      const path = prefix + reviewField[item.kind];
      const at = new Date().toISOString();
      const patch: DailyRecordPatch = {};
      let moved;
      const receipt = {
        episode: item.episode,
        day,
        at,
        actorId: currentUser.uid,
        by: currentUser.displayName || currentUser.email || currentUser.uid,
        evidence: item.evidence,
        runId: item.runId,
      };
      if (item.kind === 'identity') {
        if (!document || !stability?.canEditField?.('rut')) throw new Error();
        Object.assign(patch, identityPatch(base, item, document, receipt));
      } else if (item.kind === 'devices') {
        if (!decision) throw new Error();
        const patient = item.crib ? base.beds[item.bed]?.clinicalCrib : base.beds[item.bed];
        if (!patient) throw new Error();
        const { next, active, changes } = reviewDevices(
          patient,
          decision,
          day,
          at,
          currentUser.uid
        );
        if (next !== patient) {
          patch[prefix + 'devices'] = next.devices;
          patch[prefix + 'deviceDetails'] = next.deviceDetails;
          patch[prefix + 'deviceInstanceHistory'] = next.deviceInstanceHistory;
        }
        patch[path] = {
          ...signReview(
            next,
            receipt,
            patient.deviceReview,
            [deviceSummary({ ...receipt, active }), ...changes].join(' · '),
            deviceSummary(patient.deviceReview)
          ),
          evidence: deviceEvidence(next),
          active,
          sourceEvidence: item.sourceEvidence ?? '',
        };
      } else if (target && target !== item.bed) {
        moved = await moveBed(base, item, target, receipt, session, swapKey);
      } else {
        if (!target) throw new Error();
        Object.assign(patch, movementPatch(base, item, target, receipt));
      }
      if (Object.keys(patch).length)
        await patchRecord(patch, {
          consistency: 'remote_confirmed',
          requireAtomicCas: true,
          baseRecord: base,
        });
      session.check();
      saved = true;
      setUndoing(false);
      setLastMove(
        !undo && target && target !== item.bed
          ? {
              at,
              from: item.bed,
              to: target,
              episode: item.episode,
              runId: item.runId,
              peerKey: swapKey,
            }
          : undefined
      );
      if (target && target !== item.bed) {
        const other = base.beds[target];
        if (swapKey && other)
          auditPatientMovement(
            item.bed,
            buildBedMovementAuditDetails({
              movementKind: 'move',
              sourceBed: target,
              targetBed: item.bed,
              patientName: other.patientName,
              diagnosis: other.pathology,
              previousLocation: other.location,
              newLocation: item.patient.location,
            }),
            other.rut
          );
        auditPatientMovement(
          target,
          buildBedMovementAuditDetails({
            movementKind: 'move',
            sourceBed: item.bed,
            targetBed: target,
            patientName: item.patient.patientName,
            diagnosis: item.patient.pathology,
            previousLocation: item.patient.location,
            newLocation: base.beds[target]?.location,
          }),
          item.patient.rut
        );
      }
      // Only navigate after confirmation. The key must still match a live case;
      // never keep a patient snapshot or auto-confirm the following question.
      const remaining = item.correctingAt ? [] : recoveryCases(moved ?? applyPatches(base, patch));
      const next = remaining.find(c => c.episode === item.episode) ?? remaining[0];
      setEditing(next ? recoveryCaseKey(next) : '');
      setMessage(
        undo
          ? 'Cambio de cama deshecho. La corrección quedó en el historial.'
          : 'Revisión guardada en HHR.'
      );
    } catch {
      if (saved) {
        setEditing('');
        setMessage('Cambio guardado. La auditoría del movimiento quedó incompleta.');
        return;
      }
      setMessage(
        target && target !== item.bed
          ? 'No se confirmó el cambio de cama. Espera a que se guarden las ediciones y vuelve a comprobar ambas camas en el censo.'
          : 'No se confirmó el guardado. Comprueba la conexión y vuelve a abrir la revisión del censo.'
      );
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  return (
    <BaseModal
      isOpen
      onClose={onClose}
      title={'Resolver · ' + formatRayenSyncTargetDate(day)}
      size="lg"
      variant="white"
      dataTestId="rayen-recovery"
    >
      <div className="space-y-3 text-sm text-slate-700">
        {busy ? <p role="status">Guardando…</p> : message && <p role="status">{message}</p>}
        {lastMove && undoItem && !busy && canWrite() && stability?.canPerformActions && (
          <div className="flex flex-wrap items-center gap-2 rounded bg-slate-50 p-2 text-xs">
            {undoing ? (
              <>
                <span>
                  ¿Devolver a {undoItem.patient.patientName} de {lastMove.to} a {lastMove.from}
                  {lastMove.peerKey
                    ? ' y a ' + record?.beds[lastMove.from]?.patientName + ' a ' + lastMove.to
                    : ''}
                  ?
                </span>
                <button
                  type="button"
                  className="rounded bg-teal-700 px-3 py-2 font-semibold text-white"
                  onClick={() =>
                    void confirm(undoItem, {
                      target: lastMove.from,
                      swapKey: lastMove.peerKey,
                      undo: lastMove,
                    })
                  }
                >
                  Confirmar devolución
                </button>
                <button type="button" className="underline" onClick={() => setUndoing(false)}>
                  Cancelar
                </button>
              </>
            ) : (
              <button
                type="button"
                className="font-semibold text-teal-800 underline"
                onClick={() => setUndoing(true)}
              >
                Deshacer {lastMove.peerKey ? 'intercambio' : 'cambio de cama'} · {lastMove.from} →{' '}
                {lastMove.to}
              </button>
            )}
          </div>
        )}
        {selected && !selected.correctingAt && (
          <p className="text-xs font-medium text-teal-800">
            {cases.length === 1
              ? 'Última situación pendiente'
              : cases.length + ' situaciones pendientes'}
          </p>
        )}
        {selected && !selected.correctingAt && cases.length > 1 && (
          <button
            type="button"
            className="text-xs underline"
            onClick={() => {
              setEditing('');
              setMessage('');
            }}
          >
            Ver todas las situaciones
          </button>
        )}
        {!cases.length && !busy && <p>Sin acciones pendientes en este censo.</p>}
        {!selected && decisions.length > 0 && (
          <details className="rounded-lg bg-slate-50 p-3" open={!cases.length}>
            <summary className="cursor-pointer font-semibold text-teal-800">
              Historial de decisiones · {decisions.length}
            </summary>
            <ol className="divide-y divide-slate-200">
              {decisions.map((row, i) => (
                <li
                  key={i}
                  className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs"
                >
                  <div>
                    <strong>{row.title}</strong>
                    <p>
                      {row.summary}
                      {row.superseded ? ' · Rectificada' : ''}
                    </p>
                    <p className="text-slate-600">
                      {row.by} · {formatClinicalDayMonthYearClock(new Date(row.at), ' · ')} h
                    </p>
                    {row.closed && (
                      <p>Para corregir un egreso, usa las acciones del movimiento en el censo.</p>
                    )}
                  </div>
                  {row.correction && (
                    <button
                      type="button"
                      className="font-semibold text-teal-800 underline disabled:opacity-50"
                      disabled={busy || !canWrite()}
                      onClick={() => {
                        setMessage('');

                        setEditing(recoveryCaseKey(row.correction!));
                      }}
                    >
                      Rectificar
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </details>
        )}
        {(selected ? [selected] : cases).map(item => {
          const [title, edit] = actions[item.kind];
          const disabled =
            busy ||
            (undoing && !!undoItem) ||
            !canWrite() ||
            (item.kind !== 'devices' && !stability?.canPerformActions);
          return (
            <section key={recoveryCaseKey(item)} className="rounded-lg border border-slate-200 p-3">
              <h3 className="font-semibold text-slate-900">
                {item.crib ? 'Cuna' : 'Cama'} {item.bed} · {title}
              </h3>
              <p className="mt-2">
                HHR · {item.patient.patientName}
                {item.kind === 'identity' && ' · ' + item.patient.rut}
                {item.kind === 'devices'
                  ? ' · ' + (item.patient.devices?.join(' · ') || 'Sin dispositivos registrados')
                  : ''}
              </p>
              {item.incoming && <p>Eloísa · {item.incoming}</p>}
              <p className="my-2 text-xs text-slate-600">{item.guide}</p>
              {selected && record && item.kind === 'identity' ? (
                <RayenIdentityReview
                  record={record}
                  item={item}
                  disabled={disabled || !stability?.canEditField?.('rut')}
                  onCancel={() => setEditing('')}
                  onConfirm={doc => void confirm(item, { document: doc })}
                />
              ) : selected && record && item.kind !== 'devices' ? (
                <RayenMovementReview
                  record={record}
                  item={item}
                  disabled={disabled}
                  onCancel={() => setEditing('')}
                  onConfirm={(target, key) => void confirm(item, { target, swapKey: key })}
                  onExit={onReviewExit ? exit => void confirm(item, { exit }) : undefined}
                />
              ) : selected ? (
                <RayenDeviceReview
                  correcting={!!item.correctingAt}
                  patient={item.patient}
                  day={day}
                  disabled={disabled}
                  onCancel={() => setEditing('')}
                  onConfirm={decision => void confirm(item, { decision })}
                />
              ) : (
                <div className="flex flex-wrap gap-2 text-xs font-semibold">
                  <button
                    type="button"
                    className="rounded-md bg-teal-700 px-3 py-2 text-white disabled:opacity-50"
                    disabled={disabled}
                    onClick={() => {
                      setMessage('');

                      setEditing(recoveryCaseKey(item));
                    }}
                  >
                    {edit}
                  </button>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </BaseModal>
  );
}
