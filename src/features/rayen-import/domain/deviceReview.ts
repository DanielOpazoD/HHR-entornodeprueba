import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { DailyRecordPatch } from '@/types/domain/dailyRecordPatch';
import type { RayenManualReview } from '@/types/domain/rayenSync';
import { deviceEvidence, type RecoveryCase } from './rayenRecoveryCases';
import { signReview, deviceSummary } from './reviewReceipt';
import type { PatientData } from '@/types/domain/patient';
import type { DeviceInstance } from '@/types/domain/devices';
import { isCalendarDate } from '@/utils/clinicalDateUtils';
import { getClinicalCalendarDateISO } from '@/utils/clinicalTimeZone';
import { deviceInstanceBelongsToEpisode } from './mergeReportDevices';

export const validDeviceName = (type: string) =>
  !!type.trim() &&
  type.length <= 60 &&
  !/[.[\]/*~]/.test(type) &&
  !Object.hasOwn(Object.prototype, type);

export type Installation = Pick<
  DeviceInstance,
  'type' | 'installationDate' | 'installationTime' | 'location'
>;
export type ReviewRow = Installation & { index: number };
export type DeviceDecision = {
  correctedWithdrawals?: { index: number; date: string }[];
  withdrawals: { index: number; date: string }[];
  additions: Installation[];
};

// Resolve individual installations, including repeated types. Do not adopt history from another episode.
export const installedDevices = (patient: PatientData): ReviewRow[] => {
  const rows: ReviewRow[] = [];
  (patient.deviceInstanceHistory ?? []).forEach((item, index) => {
    if (item.status !== 'Active' || !deviceInstanceBelongsToEpisode(item, patient)) return;
    const { type, installationDate, installationTime, location } = item;
    rows.push({
      index,
      type,
      installationDate,
      ...(installationTime && { installationTime }),
      ...(location && { location }),
    });
  });
  (patient.devices ?? []).forEach((type, i) => {
    if (!rows.some(row => row.type === type))
      rows.push({
        index: -1 - i,
        type,
        installationDate: patient.deviceDetails?.[type]?.installationDate ?? '',
      });
  });
  return rows;
};

export function manualWithdrawals(patient: PatientData) {
  return (patient.deviceInstanceHistory ?? []).flatMap((row, index) =>
    row.status === 'Removed' &&
    row.removalSource === 'manual' &&
    !!patient.clinicalEpisodeId &&
    row.clinicalEpisodeId === patient.clinicalEpisodeId &&
    deviceInstanceBelongsToEpisode(row, patient)
      ? [{ ...row, index }]
      : []
  );
}

export function reviewDevices(
  patient: PatientData,
  decision: DeviceDecision,
  day: string,
  at: string,
  actorId: string
) {
  const rows = installedDevices(patient);
  const devices = new Set(patient.devices);
  const deviceDetails = { ...patient.deviceDetails };
  const history = [...(patient.deviceInstanceHistory ?? [])];
  const now = Date.parse(at);
  const today = getClinicalCalendarDateISO(new Date(now));
  const max = day < today ? day : today;
  const manual = (row: Installation): DeviceInstance => ({
    id: crypto.randomUUID(),
    type: row.type,
    clinicalEpisodeId: patient.clinicalEpisodeId,
    installationDate: row.installationDate,
    status: 'Active',
    source: 'manual',
    createdAt: now,
    updatedAt: now,
    recordedBy: actorId,
  });
  const changed = new Set<string>();
  const changes: string[] = [];
  for (const { index, date } of decision.correctedWithdrawals ?? []) {
    const original = history[index];
    if (
      !original ||
      !manualWithdrawals(patient).some(row => row.index === index) ||
      (date !== 'unknown' &&
        (!isCalendarDate(date) || date > max || date < original.installationDate))
    )
      throw new Error('Fecha de retiro inválida');
    const corrected = { ...original, updatedAt: now, removedBy: actorId };
    delete corrected.removalTime;
    delete corrected.removalDate;
    if (date !== 'unknown') corrected.removalDate = date;
    history[index] = corrected;
    const detail = deviceDetails[original.type];
    if (
      !devices.has(original.type) &&
      detail &&
      detail.installationDate === original.installationDate &&
      detail.removalDate === original.removalDate
    )
      deviceDetails[original.type] = { ...detail, removalDate: corrected.removalDate ?? '' };
    changes.push(
      'Retiro rectificado de ' +
        original.type +
        ' (' +
        original.installationDate +
        ') · ' +
        (corrected.removalDate || 'Fecha desconocida')
    );
  }
  const remaining = new Map(rows.map(row => [row.index, row]));
  for (const { index, date } of decision.withdrawals) {
    const row = remaining.get(index);
    if (
      !row ||
      (date !== 'unknown' && (!isCalendarDate(date) || date > max || date < row.installationDate))
    )
      throw new Error('Fecha de retiro inválida');
    remaining.delete(index);
    const original = history[index] ?? manual(row);
    const removed: DeviceInstance = {
      ...original,
      status: 'Removed',
      removalSource: 'manual',
      updatedAt: now,
      removedBy: actorId,
    };
    delete removed.removalTime;
    delete removed.removalDate;
    if (date !== 'unknown') removed.removalDate = date;
    changes.push('Retiro de ' + row.type + ' · ' + (removed.removalDate || 'Fecha desconocida'));
    if (index < 0) history.push(removed);
    else history[index] = removed;
    const detail = { ...deviceDetails[row.type] };
    if (detail.removalDate) detail.removalDate = '';
    if (removed.removalDate) detail.removalDate = removed.removalDate;
    deviceDetails[row.type] = detail;
    changed.add(row.type);
  }
  for (const { type, installationDate } of decision.additions) {
    if (
      !validDeviceName(type) ||
      !isCalendarDate(installationDate) ||
      installationDate > max ||
      [...remaining.values()].some(row => row.type === type)
    )
      throw new Error('Instalación inválida');
    const index = history.length;
    history.push(manual({ type, installationDate }));
    remaining.set(index, { index, type, installationDate });
    changed.add(type);
  }
  for (const type of changed) {
    const active = [...remaining.values()].filter(row => row.type === type);
    if (!active.length) devices.delete(type);
    else if (active.length === 1) {
      const row = active[0]!;
      const note = history[row.index]?.note;
      // Firestore flattens patches. Explicitly clear any stale leaves on reinsertion.
      deviceDetails[type] = {
        installationDate: row.installationDate,
        ...(patient.deviceDetails?.[type]?.removalDate && { removalDate: '' }),
        ...((note || patient.deviceDetails?.[type]?.note) && { note: note ?? '' }),
      };
    } else delete deviceDetails[type];
  }
  const active = [...remaining.values()].map(({ type, installationDate, installationTime }) => ({
    type,
    installationDate,
    ...(installationTime && { installationTime }),
  }));
  for (const row of active) devices.add(row.type);
  const next =
    changed.size || changes.length
      ? { ...patient, devices: [...devices], deviceDetails, deviceInstanceHistory: history }
      : patient;
  return { next, active, changes };
}

/** Confirming the current set signs a receipt without rewriting unchanged installations. */
export function deviceReviewPatch(
  base: DailyRecord,
  item: RecoveryCase,
  decision: DeviceDecision,
  receipt: RayenManualReview
): DailyRecordPatch {
  const prefix = 'beds.' + item.bed + (item.crib ? '.clinicalCrib.' : '.');
  const patch: DailyRecordPatch = {};
  const patient = item.crib ? base.beds[item.bed]?.clinicalCrib : base.beds[item.bed];
  if (
    item.kind !== 'devices' ||
    !patient ||
    patient.clinicalEpisodeId !== item.episode ||
    receipt.episode !== item.episode ||
    receipt.day !== base.date ||
    receipt.runId !== item.runId ||
    receipt.evidence !== item.evidence ||
    deviceEvidence(patient) !== item.evidence
  )
    throw new Error('Cambió la revisión de dispositivos.');
  const { next, active, changes } = reviewDevices(
    patient,
    decision,
    receipt.day,
    receipt.at,
    receipt.actorId
  );
  if (next !== patient) {
    patch[prefix + 'devices'] = next.devices;
    patch[prefix + 'deviceDetails'] = next.deviceDetails;
    patch[prefix + 'deviceInstanceHistory'] = next.deviceInstanceHistory;
  }
  patch[prefix + 'deviceReview'] = {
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

  return patch;
}
