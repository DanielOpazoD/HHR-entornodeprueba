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
  devices: ['Dispositivos invasivos', 'Revisar dispositivos', ''],
  bed: ['Ubicación', 'Abrir acciones de cama', 'Confirmo la ubicación en HHR'],
  discharge: ['Egreso', 'Abrir acciones de egreso', 'Confirmo que sigue hospitalizado'],
} as const;

export function RayenRecoveryModal({ day, onClose }: { day: string; onClose: () => void }) {
  const record = useDailyRecordRecord();
  const readRecord = useDailyRecordRecordReader();
  const stability = useDailyRecordStability();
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
  function openEditor(item: RecoveryCase) {
    if (!current(item) || working.current) return;
    if (item.kind === 'devices') {
      setMessage('');
      setEditing(recoveryCaseKey(item));
      return;
    }
    const target = 'movement';
    const row = Array.from(
      document.querySelectorAll<HTMLTableRowElement>(
        item.crib ? 'tr[data-crib-bed]' : 'tr[data-bed-id]'
      )
    ).find(row => (item.crib ? row.dataset.cribBed : row.dataset.bedId) === item.bed);
    const button = row?.querySelector<HTMLButtonElement>(
      'button[data-recovery-editor="' + target + '"]'
    );
    if (!button || button.disabled) {
      setMessage(
        'Abre la vista de camas del censo y comprueba que la fila esté disponible para editar.'
      );
      return;
    }
    onClose();
    requestAnimationFrame(() => {
      if (!button.isConnected || !current(item)) return;
      button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      button.focus({ preventScroll: true });
      // The menu closes on scroll. Let the table settle before opening the editor.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          if (
            button.isConnected &&
            current(item) &&
            button.getAttribute('aria-expanded') !== 'true'
          )
            button.click();
        })
      );
    });
  }
  async function confirm(item: RecoveryCase, decision?: DeviceDecision) {
    if (!record || !currentUser || working.current || !canWrite()) return;
    working.current = true;
    setBusy(true);
    setMessage('');
    try {
      const pending = flushPendingCensusEdits();
      if (pending && !(await pending)) throw new Error();
      const base = current(item);
      if (!base || base.lastUpdated !== record.lastUpdated) throw new Error();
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
      } else patch[path] = receipt;
      await patchRecord(patch, {
        consistency: 'remote_confirmed',
        requireAtomicCas: true,
        baseRecord: base,
      });
      session.check();
      setEditing('');
      setMessage('Revisión guardada en HHR. Se conserva el resultado original de Eloísa.');
    } catch {
      setMessage(
        'No se confirmó el guardado. Comprueba la conexión y vuelve a abrir la revisión del censo.'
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
          const [title, edit, keep] = actions[item.kind];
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
              {editing === recoveryCaseKey(item) ? (
                <RayenDeviceReview
                  patient={item.patient}
                  day={day}
                  disabled={busy || !canWrite()}
                  onCancel={() => setEditing('')}
                  onConfirm={decision => void confirm(item, decision)}
                />
              ) : (
                <div className="flex flex-wrap gap-2 text-xs font-semibold">
                  <button
                    type="button"
                    className="rounded-md bg-teal-700 px-3 py-2 text-white disabled:opacity-50"
                    disabled={busy || !canWrite()}
                    onClick={() => openEditor(item)}
                  >
                    {edit}
                  </button>
                  {keep && (
                    <button
                      type="button"
                      className="rounded-md border border-teal-700 px-3 py-2 text-teal-800 disabled:opacity-50"
                      disabled={busy || !canWrite()}
                      onClick={() => void confirm(item)}
                    >
                      {keep}
                    </button>
                  )}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </BaseModal>
  );
}
