import { resolveAccreditedClinicalEpisodeId } from '@/domain/clinical-episode/clinicalEpisodeIdPolicy';
import { getActiveTransfers } from '@/domain/movements/movementTombstonePolicy';
import { resolveExitDate } from '@/services/calculations/minsal/minsalEpisodeTraceability';
import type { DailyRecordMovementState as DailyRecord } from '@/types/domain/dailyRecordSlices';
import { roundAnalyticsPercent as roundPercent } from '@/features/analytics/controllers/analyticsPercentageController';
import type { TransferData } from '@/types/domain/movements';
import { foldSearchText } from '@/utils/stringUtils';

export type TransferAnalyticsCategory =
  'latam' | 'aerocardal' | 'fach' | 'armada' | 'other_air_ambulance' | 'other';

export interface TransferProviderSummary {
  key: Exclude<TransferAnalyticsCategory, 'latam' | 'other'>;
  label: string;
  count: number;
  percentOfAirAmbulance: number;
}

export interface TransferDailySummary {
  date: string;
  total: number;
  latam: number;
  aerocardal: number;
  armedForces: number;
  other: number;
}

export interface TransferAnalyticsDetail {
  id: string;
  date: string;
  time: string;
  patientName: string;
  rut: string;
  diagnosis: string;
  bedName: string;
  specialty: string;
  receivingCenter: string;
  evacuationMethod: string;
  evacuationMethodOther: string;
  category: TransferAnalyticsCategory;
}

export interface TransferAnalytics {
  totalTransfers: number;
  latam: number;
  airAmbulance: number;
  other: number;
  latamPercent: number;
  airAmbulancePercent: number;
  otherPercent: number;
  providers: TransferProviderSummary[];
  daily: TransferDailySummary[];
  details: TransferAnalyticsDetail[];
}

const includesAny = (value: string, needles: string[]): boolean =>
  needles.some(needle => value.includes(needle));

export const resolveTransferAnalyticsCategory = (
  transfer: Pick<TransferData, 'evacuationMethod' | 'evacuationMethodOther'>
): TransferAnalyticsCategory => {
  const method = foldSearchText(transfer.evacuationMethod || '');
  const detail = foldSearchText(transfer.evacuationMethodOther || '');
  const searchable = `${method} ${detail}`;

  if (searchable.includes('aerocardal')) return 'aerocardal';
  if (includesAny(searchable, ['fach', 'fuerza aerea'])) return 'fach';
  if (searchable.includes('armada')) return 'armada';
  if (method === 'otro') return 'other_air_ambulance';
  if (
    includesAny(searchable, [
      'avion ambulancia',
      'ambulancia aerea',
      'aeroambulancia',
      'aeroevac',
      'aeromedic',
    ])
  ) {
    return 'other_air_ambulance';
  }
  if (includesAny(searchable, ['avion comercial', 'latam', 'latama'])) return 'latam';
  return 'other';
};

const PROVIDER_LABELS: Record<TransferProviderSummary['key'], string> = {
  aerocardal: 'Aerocardal',
  fach: 'FACH',
  armada: 'Armada',
  other_air_ambulance: 'Otras empresas',
};

export const buildTransferAnalytics = (
  records: DailyRecord[],
  period?: { startDate: string; endDate: string }
): TransferAnalytics => {
  const providerCounts: Record<TransferProviderSummary['key'], number> = {
    aerocardal: 0,
    fach: 0,
    armada: 0,
    other_air_ambulance: 0,
  };
  const dailyByDate = new Map<string, TransferDailySummary>();
  const details: TransferAnalyticsDetail[] = [];
  const seenIds = new Set<string>();
  let totalTransfers = 0;
  let latam = 0;
  let airAmbulance = 0;
  let other = 0;

  records
    .slice()
    .sort((left, right) => left.date.localeCompare(right.date))
    .forEach(record => {
      getActiveTransfers(record.transfers).forEach(transfer => {
        const effectiveDate = resolveExitDate(transfer, record.date);
        if (period && (effectiveDate < period.startDate || effectiveDate > period.endDate)) {
          return;
        }
        const ep = resolveAccreditedClinicalEpisodeId(transfer);
        const dedupKey = ep ? `transfer:${ep}` : null;
        if (dedupKey && seenIds.has(dedupKey)) return;
        if (dedupKey) seenIds.add(dedupKey);

        const day = dailyByDate.get(effectiveDate) ?? {
          date: effectiveDate,
          total: 0,
          latam: 0,
          aerocardal: 0,
          armedForces: 0,
          other: 0,
        };
        dailyByDate.set(effectiveDate, day);

        const category = resolveTransferAnalyticsCategory(transfer);
        totalTransfers += 1;
        day.total += 1;
        details.push({
          id: transfer.id,
          date: effectiveDate,
          time: transfer.time || '',
          patientName: transfer.patientName || '',
          rut: transfer.rut || '',
          diagnosis: transfer.diagnosis || '',
          bedName: transfer.bedName || transfer.bedId || '',
          specialty: transfer.specialty || '',
          receivingCenter:
            transfer.receivingCenter === 'Otro'
              ? transfer.receivingCenterOther || 'Otro sin especificar'
              : transfer.receivingCenter || '',
          evacuationMethod: transfer.evacuationMethod || '',
          evacuationMethodOther: transfer.evacuationMethodOther || '',
          category,
        });

        if (category === 'latam') {
          latam += 1;
          day.latam += 1;
        } else if (category === 'other') {
          other += 1;
          day.other += 1;
        } else {
          airAmbulance += 1;
          providerCounts[category] += 1;
          if (category === 'aerocardal') day.aerocardal += 1;
          else if (category === 'fach' || category === 'armada') day.armedForces += 1;
          else day.other += 1;
        }
      });
    });

  const daily = Array.from(dailyByDate.values()).sort((a, b) => a.date.localeCompare(b.date));
  details.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time));

  return {
    totalTransfers,
    latam,
    airAmbulance,
    other,
    latamPercent: roundPercent(latam, totalTransfers),
    airAmbulancePercent: roundPercent(airAmbulance, totalTransfers),
    otherPercent: roundPercent(other, totalTransfers),
    providers: (Object.keys(providerCounts) as TransferProviderSummary['key'][]).map(key => ({
      key,
      label: PROVIDER_LABELS[key],
      count: providerCounts[key],
      percentOfAirAmbulance: roundPercent(providerCounts[key], airAmbulance),
    })),
    daily,
    details,
  };
};
