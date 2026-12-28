import React from 'react';
import { calculateDeviceDays } from '@/utils/clinicalStayDayUtils';
import type { DeviceDetails } from '@/types/domain/devices';
import { formatDateDDMMYYYY } from '@/utils/dateDisplayUtils';
import { isNasogastricDevice } from '@/constants/clinicalDeviceConstants';

import { MedicalBadge } from '@/components/ui/base/MedicalBadge';

interface DeviceBadgeProps {
  id?: string;
  focusable?: boolean;
  device: string;
  deviceDetails?: DeviceDetails;
  currentDate?: string;
  onRemove?: (device: string) => void;
}

export const DeviceBadge: React.FC<DeviceBadgeProps> = React.memo(
  ({ id, focusable = true, device, deviceDetails = {}, currentDate, onRemove: _onRemove }) => {
    let badgeText = device;
    if (device.startsWith('VVP#')) {
      const num = device.split('#')[1];
      badgeText = num === '1' ? 'VVP' : `VVP#${num}`;
    }
    if (isNasogastricDevice(device)) badgeText = 'SNG';

    // Get details for ANY device
    const details = deviceDetails[device];
    const days = details?.installationDate
      ? calculateDeviceDays(details.installationDate, currentDate)
      : null;

    // Format tooltip text
    const fullDeviceName = isNasogastricDevice(device) ? 'Sonda nasogástrica' : device;
    const tooltipText = `${fullDeviceName} · ${days !== null ? `${days} días` : 'antigüedad sin registrar'}${
      details?.installationDate ? ` · FI: ${formatDateDDMMYYYY(details.installationDate)}` : ''
    }`;

    return (
      <span
        id={id}
        className="inline-flex max-w-full rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
        title={tooltipText}
        aria-label={focusable ? tooltipText : undefined}
        tabIndex={focusable ? 0 : undefined}
      >
        <MedicalBadge
          variant="slate"
          className="flex max-w-full items-center gap-0.5 whitespace-nowrap border-slate-200/80 bg-slate-50/90 px-1 py-px text-clinical-2xs font-semibold leading-tight text-slate-700 print:bg-transparent print:text-black"
          pill={false}
        >
          <span>{badgeText}</span>
          {days !== null && (
            <span className="text-clinical-2xs font-normal tabular-nums text-slate-500">
              ({days}d)
            </span>
          )}
        </MedicalBadge>{' '}
      </span>
    );
  }
);

DeviceBadge.displayName = 'DeviceBadge';
