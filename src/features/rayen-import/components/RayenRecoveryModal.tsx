import { useReviewedBedMove } from '../hooks/useReviewedBedMove';
import { useBedAudit } from '@/hooks/useBedAudit';
import { buildBedMovementAuditDetails } from '@/services/admin/auditClinicalEventCatalog';
import { RayenMovementReview } from './RayenMovementReview';
import { movementOptions, movementPatch } from '../domain/movementReview';
import type { ReviewExit } from '../domain/rayenRecoveryCases';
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
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [message, setMessage] = useState('');
  const cases = record?.date === day ? recoveryCases(record) : [];
  const selected = cases.find(c => recoveryCaseKey(c) === editing);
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
    return base &&
      base.date === day &&
      canWrite() &&
      recoveryCases(base).some(c => recoveryCaseKey(c) === recoveryCaseKey(item))
      ? base
      : null;
  }
  async function confirm(
    item: RecoveryCase,
    decision?: DeviceDecision,
    target?: string,
    exit?: Parameters<ReviewExit>[0]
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
      const receipt = {
        episode: item.episode,
        day,
        at,
        actorId: currentUser.uid,
        by: currentUser.displayName || currentUser.email || currentUser.uid,
        evidence: item.evidence,
        runId: item.runId,
      };
      if (item.kind === 'devices') {
        if (!decision) throw new Error();
        const patient = item.crib ? base.beds[item.bed]?.clinicalCrib : base.beds[item.bed];
        if (!patient) throw new Error();
        const { next, active } = reviewDevices(patient, decision, day, at, currentUser.uid);
        if (next !== patient) {
          patch[prefix + 'devices'] = next.devices;
          patch[prefix + 'deviceDetails'] = next.deviceDetails;
          patch[prefix + 'deviceInstanceHistory'] = next.deviceInstanceHistory;
        }
        patch[path] = {
          ...receipt,
          evidence: deviceEvidence(next),
          active,
          sourceEvidence: item.sourceEvidence ?? '',
        };
      } else if (target && target !== item.bed) {
        await moveBed(base, item, target, receipt, session);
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
      if (target && target !== item.bed) {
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
      setEditing('');
      setMessage('Revisión guardada en HHR. Se conserva el resultado original de Eloísa.');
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
        {message && <p role="status">{message}</p>}
        {!cases.length && !busy && <p>Sin acciones pendientes en este censo.</p>}
        {(selected ? [selected] : cases).map(item => {
          const [title, edit] = actions[item.kind];
          const disabled =
            busy || !canWrite() || (item.kind !== 'devices' && !stability?.canPerformActions);
          return (
            <section key={recoveryCaseKey(item)} className="rounded-lg border border-slate-200 p-3">
              <h3 className="font-semibold text-slate-900">
                {item.crib ? 'Cuna' : 'Cama'} {item.bed} · {title}
              </h3>
              <p className="mt-2">
                HHR · {item.patient.patientName}
                {item.kind === 'devices'
                  ? ' · ' + (item.patient.devices?.join(' · ') || 'Sin dispositivos registrados')
                  : ''}
              </p>
              {item.incoming && <p>Eloísa · {item.incoming}</p>}
              <p className="my-2 text-xs text-slate-600">{item.guide}</p>
              {selected && record && item.kind !== 'devices' ? (
                <RayenMovementReview
                  record={record}
                  item={item}
                  disabled={disabled}
                  onCancel={() => setEditing('')}
                  onConfirm={target => void confirm(item, undefined, target)}
                  onExit={
                    onReviewExit
                      ? exit => void confirm(item, undefined, undefined, exit)
                      : undefined
                  }
                />
              ) : selected ? (
                <RayenDeviceReview
                  patient={item.patient}
                  day={day}
                  disabled={disabled}
                  onCancel={() => setEditing('')}
                  onConfirm={decision => void confirm(item, decision)}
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
