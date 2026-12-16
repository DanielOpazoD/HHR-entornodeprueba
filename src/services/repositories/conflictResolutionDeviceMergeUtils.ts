import { isPlainObject } from '@/utils/recordGuards';
import { ConflictResolutionTraceContext } from '@/services/repositories/conflictResolutionTrace';

export type DeviceDetailsLike = Record<string, { removalDate?: unknown } | undefined>;
export type DeviceHistoryLike = Array<
  | {
      type?: unknown;
      status?: unknown;
      removedBy?: unknown;
      removalDate?: unknown;
    }
  | undefined
>;

const normalizeDeviceList = (devices: string[] = []): string[] =>
  Array.from(new Set(devices.filter(Boolean).map(String)));

const resolveLocallyRetiredDevices = (
  devices: string[],
  localDeviceDetails: DeviceDetailsLike | undefined,
  localDeviceHistory: DeviceHistoryLike | undefined
): Set<string> => {
  const retired = new Set<string>();
  new Set(devices).forEach(device => {
    const removalDate = localDeviceDetails?.[device]?.removalDate;
    if (String(removalDate || '').trim()) {
      retired.add(device);
      return;
    }

    const historyForDevice = (localDeviceHistory || []).filter(item => item?.type === device);
    const hasActiveHistory = historyForDevice.some(item => item?.status === 'Active');
    const hasRemovedHistory = historyForDevice.some(
      item =>
        item?.status === 'Removed' && (item.removedBy || String(item.removalDate || '').trim())
    );
    if (hasRemovedHistory && !hasActiveHistory) {
      retired.add(device);
    }
  });
  return retired;
};

export const explicitPatientDevices = (
  local: string[],
  path: string,
  traceContext?: ConflictResolutionTraceContext
): string[] => {
  traceContext?.add({
    path,
    strategy: 'copy_local_value',
    winner: 'local',
    reason: 'explicit_local_active_devices',
  });
  return normalizeDeviceList(local);
};

export const mergePatientDevices = (
  remote: string[] = [],
  local: string[] = [],
  localDeviceDetails: DeviceDetailsLike | undefined,
  localDeviceHistory: DeviceHistoryLike | undefined,
  preferLocal: boolean,
  traceContext?: ConflictResolutionTraceContext,
  path = '',
  isExplicitlyChangedDeviceList = false
): string[] => {
  if (isExplicitlyChangedDeviceList) return explicitPatientDevices(local, path, traceContext);
  const localDevices = normalizeDeviceList(local);
  const remoteDevices = normalizeDeviceList(remote);
  const retiredDevices = resolveLocallyRetiredDevices(
    [...remoteDevices, ...localDevices],
    localDeviceDetails,
    localDeviceHistory
  );

  traceContext?.add({
    path,
    strategy: 'copy_preferred_active_devices',
    winner: preferLocal ? 'local' : 'remote',
    reason: retiredDevices.size
      ? 'device_active_snapshot_preserve_local_retire'
      : preferLocal
        ? 'active_devices_prefer_local_snapshot'
        : 'active_devices_prefer_remote_snapshot',
  });

  return (preferLocal ? localDevices : remoteDevices).filter(device => !retiredDevices.has(device));
};

export const filterDeviceDetailsToActiveOrRetired = (patient: Record<string, unknown>): void => {
  if (!isPlainObject(patient.deviceDetails)) return;
  const active = new Set(Array.isArray(patient.devices) ? patient.devices.map(String) : []);
  patient.deviceDetails = Object.fromEntries(
    Object.entries(patient.deviceDetails).filter(
      ([device, details]) =>
        active.has(device) || (isPlainObject(details) && String(details.removalDate || '').trim())
    )
  );
};
