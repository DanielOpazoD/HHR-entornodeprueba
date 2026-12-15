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
  const next = changed.size
    ? { ...patient, devices: [...devices], deviceDetails, deviceInstanceHistory: history }
    : patient;
  return { next, active };
}
