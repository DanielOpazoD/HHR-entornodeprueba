import { reviewApplies } from './reviewReceipt';
import type { PatientData } from '@/types/domain/patient';

import * as z from 'zod/mini';
import { calendarStampInClinicalTimeZone } from '@/utils/clinicalTimeZone';
import type { DeviceInstance } from '@/types/domain/devices';

import type { ClinicalFillDeps } from '../contracts/clinicalFillContracts';
import type { DeviceRead } from './clinicalPatientReaders';
import { parseInvasiveDevices } from '../mapping/parseInvasiveDevices';
import {
  canonicalizeRayenDeviceType,
  type MappedDevice,
  mapInvasiveDevices,
  DeviceEntriesSchema,
  mapRayenInvasiveDeviceEntries,
  type RayenInvasiveDeviceEntry,
} from '../mapping/mapDeviceToInstance';
import {
  deviceInstanceBelongsToEpisode,
  mergeReportDevices,
  sameDeviceInstallation,
} from './mergeReportDevices';

import { deviceEvidence } from './rayenRecoveryCases';
import { fingerprint } from './clinicalIncrementalSync';

import type { RayenSyncCoverageIssue } from '@/types/domain/rayenSync';

type Conflict = NonNullable<RayenSyncCoverageIssue['deviceConflict']>;

// The PDF can establish a positive observation, never absence. Numbered VVP slots
// are presentation order, not installation identities.
function compareReview(
  active: NonNullable<PatientData['deviceReview']>['active'],
  devices: MappedDevice[],
  complete: boolean
): Conflict | undefined {
  const remaining = [...(active ?? [])].sort(
    (a, b) => Number(!!b.installationTime) - Number(!!a.installationTime)
  );
  const key = canonicalizeRayenDeviceType;
  let different = false;
  for (const row of devices) {
    const index = remaining.findIndex(
      item =>
        key(item.type) === key(row.type) &&
        (!item.installationDate ||
          !row.installationDate ||
          item.installationDate === row.installationDate) &&
        (!item.installationTime ||
          !row.installationTime ||
          item.installationTime === row.installationTime)
    );
    if (index < 0) different = true;
    else remaining.splice(index, 1);
  }
  if (!different && (!complete || !remaining.length)) return;
  const facts = devices
    .map(row =>
      JSON.stringify([key(row.type), row.installationDate, row.installationTime, row.location])
    )
    .sort();
  const summary = devices
    .map(row => {
      const type = key(row.type);
      const name = [
        'CVC',
        'VVP',
        'CUP',
        'TET',
        'SNG',
        'LA',
        'CNAF',
        'VMNI',
        'Catéter subcutáneo',
      ].includes(type)
        ? type
        : 'Otro dispositivo';
      return [name, row.installationDate.split('-').reverse().join('/'), row.installationTime]
        .filter(Boolean)
        .join(' ');
    })
    .join(' · ');
  return {
    evidence: fingerprint([complete, facts]),
    summary: summary.slice(0, 400) || 'Sin dispositivos vigentes',
  };
}

const datedStamp = (raw?: string | null): { date: string; time: string } | undefined => {
  const match = raw?.match(
    /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/
  );
  const [, date, hour, minute, zone] = match ?? [];
  if (!date || !hour || !minute || !z.iso.date().safeParse(date).success) return undefined;
  if (zone) {
    const instant = new Date(raw ?? '');
    if (!Number.isFinite(instant.getTime())) return undefined;
    const stamp = calendarStampInClinicalTimeZone(instant);
    return { date: stamp.iso, time: stamp.hhmm };
  }
  return { date, time: `${hour}:${minute}` };
};

// Instances saved before `source` existed: only the JSON import writes an ISO expiration in the note.
const LEGACY_IMPORT_NOTE = /(?:^| · )Vence: \d{4}-\d{2}-\d{2}T\d{2}:\d{2}\S*$/;
const cameFromEloisa = (item: DeviceInstance): boolean =>
  item.source === 'eloisa' || (!item.source && LEGACY_IMPORT_NOTE.test(item.note ?? ''));

/** Only today's complete JSON may retire imported instances; manual origins stay intact. */
const reconcileDeviceRetirements = (
  patient: PatientData,
  entries: RayenInvasiveDeviceEntry[],
  date: string,
  now: Date
): PatientData => {
  const current = calendarStampInClinicalTimeZone(now);
  if (date !== current.iso || !patient.clinicalEpisodeId) return patient;
  const rows = entries.flatMap(entry => {
    const installation = mapRayenInvasiveDeviceEntries([
      { ...entry, archived: false, deleted: false, removedDatetime: null },
    ])[0];
    return installation ? [{ entry, installation }] : [];
  });
  if (entries.some(entry => !datedStamp(entry.installationDatetime))) return patient;
  const history = patient.deviceInstanceHistory ?? [];
  const changedTypes = new Set<string>();
  const nextHistory = history.map(item => {
    const installed = datedStamp(`${item.installationDate}T${item.installationTime}`);
    if (
      !installed ||
      `${installed.date}T${installed.time}` > `${current.iso}T${current.hhmm}` ||
      item.status !== 'Active' ||
      !cameFromEloisa(item) ||
      !deviceInstanceBelongsToEpisode(item, patient) ||
      !item.installationDate ||
      !item.installationTime
    )
      return item;
    const matches = rows.filter(row => sameDeviceInstallation(item, row.installation));
    const matched = matches.length === 1 ? matches[0] : undefined;
    const explicit = matched ? datedStamp(matched.entry.removedDatetime) : undefined;
    if (matches.length && !explicit) return item;
    if (explicit && matched) {
      const installation = datedStamp(matched.entry.installationDatetime);
      if (!installation) return item;
      const stamp = `${explicit.date}T${explicit.time}`;
      if (
        stamp < `${installation.date}T${installation.time}` ||
        stamp > `${current.iso}T${current.hhmm}`
      )
        return item;
      // An explicit event must identify one instance, never an ambiguous pair.
      if (
        history.filter(
          other =>
            other.clinicalEpisodeId === patient.clinicalEpisodeId &&
            sameDeviceInstallation(other, matched.installation)
        ).length !== 1
      )
        return item;
    }
    changedTypes.add(item.type);
    const retired = {
      ...item,
      status: 'Removed' as const,
      removalDate: explicit?.date ?? current.iso,
      removalSource: explicit ? ('eloisa' as const) : ('eloisa-absence' as const),
      updatedAt: now.getTime(),
    };
    if (explicit) return { ...retired, removalTime: explicit.time };
    delete retired.removalTime;
    return retired;
  });
  if (!changedTypes.size) return patient;
  const details = { ...patient.deviceDetails };
  const devices = patient.devices.filter(type => {
    if (!changedTypes.has(type)) return true;
    const active = nextHistory.filter(item => item.type === type && item.status === 'Active');
    const soleActive = active.length === 1 ? active[0] : undefined;
    if (active.length) {
      if (soleActive) {
        details[type] = {
          installationDate: soleActive.installationDate,
          ...(soleActive.note ? { note: soleActive.note } : {}),
        };
      } else delete details[type];
      return true;
    }
    const last = nextHistory
      .filter((item, index) => item.type === type && item !== history[index])
      .at(-1);
    details[type] = { ...details[type], removalDate: last?.removalDate };
    return false;
  });
  return { ...patient, devices, deviceDetails: details, deviceInstanceHistory: nextHistory };
};

export const mergeClinicalDeviceRead = (
  patient: PatientData,
  read: DeviceRead,
  date: string,
  deps: Pick<ClinicalFillDeps, 'now' | 'createId'>,
  carryover?: Pick<typeof import('./clinicalCarryoverVerification'), 'verifyCarriedDevices'>,
  onConflict?: (conflict: Conflict) => void
): PatientData => {
  const now = deps.now();
  if (read.source === 'json') DeviceEntriesSchema.parse(read.entries);
  const devices =
    read.source === 'json'
      ? mapRayenInvasiveDeviceEntries(read.entries)
      : mapInvasiveDevices(parseInvasiveDevices(read.textItems));
  const authoritative = read.source === 'json' && date === calendarStampInClinicalTimeZone(now).iso;
  const review = patient.deviceReview;
  if (
    review?.active &&
    review.episode === patient.clinicalEpisodeId &&
    reviewApplies(patient, review, date) &&
    review.evidence === deviceEvidence(patient)
  ) {
    const conflict = compareReview(
      review.active,
      devices,
      authoritative && read.entries.every(entry => datedStamp(entry.installationDatetime))
    );
    if (conflict && conflict.evidence !== review.sourceEvidence) onConflict?.(conflict);
    return conflict ? patient : (carryover?.verifyCarriedDevices(patient, devices) ?? patient);
  }
  const reconciled = authoritative
    ? reconcileDeviceRetirements(patient, read.entries, date, now)
    : patient;
  const merged = devices.length
    ? mergeReportDevices(reconciled, devices, {
        now,
        createId: deps.createId,
        allowAbsenceReactivation: authoritative,
      })
    : reconciled;
  return carryover?.verifyCarriedDevices(merged, devices) ?? merged;
};
