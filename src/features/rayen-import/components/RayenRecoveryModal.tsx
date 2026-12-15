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
  recoveryCases,
  recoveryCaseKey,
  reviewField,
  type RecoveryCase,
} from '../domain/rayenRecoveryCases';
import { formatRayenSyncTargetDate } from './rayenSyncPresentation';

const actions = {
  devices: ['Dispositivos invasivos', 'Editar dispositivos', 'Verifiqué los dispositivos actuales'],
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
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [message, setMessage] = useState('');
  const cases = record?.date === day ? recoveryCases(record) : [];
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
    const target = item.kind === 'devices' ? 'devices' : 'movement';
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
  async function confirm(item: RecoveryCase) {
    if (!record || !currentUser || working.current || !canWrite()) return;
    working.current = true;
    setBusy(true);
    setMessage('');
    try {
      const pending = flushPendingCensusEdits();
      if (pending && !(await pending)) throw new Error();
      const base = current(item);
      if (!base || base.lastUpdated !== record.lastUpdated) throw new Error();
      const path =
        'beds.' + item.bed + (item.crib ? '.clinicalCrib.' : '.') + reviewField[item.kind];
      const patch: DailyRecordPatch = {};
      patch[path] = {
        episode: item.episode,
        day,
        at: new Date().toISOString(),
        actorId: currentUser.uid,
        by: currentUser.displayName || currentUser.email || currentUser.uid,
        evidence: item.evidence,
        runId: item.runId,
      };
      await patchRecord(patch, {
        consistency: 'remote_confirmed',
        requireAtomicCas: true,
        baseRecord: base,
      });
      session.check();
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
        {cases.map(item => {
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
              <div className="flex flex-wrap gap-2 text-xs font-semibold">
                <button
                  type="button"
                  className="rounded-md bg-teal-700 px-3 py-2 text-white disabled:opacity-50"
                  disabled={busy || !canWrite()}
                  onClick={() => openEditor(item)}
                >
                  {edit}
                </button>
                <button
                  type="button"
                  className="rounded-md border border-teal-700 px-3 py-2 text-teal-800 disabled:opacity-50"
                  disabled={busy || !canWrite()}
                  onClick={() => void confirm(item)}
                >
                  {keep}
                </button>
              </div>
            </section>
          );
        })}
      </div>
    </BaseModal>
  );
}
