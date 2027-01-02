import { afterEach, describe, expect, it, vi } from 'vitest';

import { todayDateString } from '@/features/wound-care/use-cases/woundCareUseCaseHelpers';
import { resolveMMRADDatePresetRange } from '@/features/radiology/controllers/radiologyViewerModalController';
import { buildDeviceHistoryTimestamp } from '@/features/census/controllers/deviceHistoryController';
import { buildClinicalDocumentPatientFieldValues } from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeController';
import { getImagingFormFields } from '@/features/census/components/imaging-request/imagingViewerController';
import { getCurrentClockTimeHHMM } from '@/features/census/hooks/useCensusActionsProviderModel';
import {
  buildSystemHealthIncidentRows,
  buildSystemHealthIncidentTimeline,
  filterSystemHealthStatsForTriage,
} from '@/features/admin/components/systemHealthIncidentUtils';
import { baseStatus } from '@/tests/features/admin/systemHealthIncidentTestFixtures';
import { buildOperationalTelemetryAlert } from '@/shared/observability/operationalTelemetryIngestPolicy';
import { sanitizeOperationalTelemetryEvent } from '@/shared/observability/operationalTelemetryPrivacy';
import { DataFactory } from '@/tests/factories/DataFactory';
import { getCurrentShift } from '@/utils/clinicalDayUtils';
import { getTimeRoundedToStep } from '@/utils/dateRangeUtils';

// 23:30 on Oct 31 in Rapa Nui (UTC-5) is already Nov 1 both in UTC (04:30) and on the
// mainland devices the tests emulate (Santiago, 01:30). Every "now" must stay on Oct 31.
const LATE_EVENING = new Date('2026-11-01T04:30:00.000Z');

afterEach(() => {
  vi.useRealTimers();
});

describe('hospital clock consumers', () => {
  it('keeps "today" and "now" on the hospital wall clock after mainland and UTC midnight', () => {
    vi.useFakeTimers();
    vi.setSystemTime(LATE_EVENING);

    expect(todayDateString()).toBe('2026-10-31');
    const patient = DataFactory.createMockPatient('R1', { birthDate: '1996-11-01', age: '' });
    expect(buildClinicalDocumentPatientFieldValues(patient)).toMatchObject({
      finf: '2026-10-31',
      hinf: '23:30',
      edad: '29 años',
    });
    const fields = getImagingFormFields('solicitud', patient, '');
    expect(Object.fromEntries(fields.map(({ field, text }) => [field, text]))).toMatchObject({
      dia: '31',
      mes: '10',
      anio: '2026',
      edad: '29 años',
    });
    expect(getCurrentShift()).toBe('night');
  });

  it('stamps device events and search ranges with the hospital day', () => {
    expect(buildDeviceHistoryTimestamp({ now: LATE_EVENING })).toMatchObject({
      date: '2026-10-31',
      time: '23:30',
    });
    expect(resolveMMRADDatePresetRange('last-year', LATE_EVENING)).toEqual({
      from: '2025-10-31',
      to: '2026-10-31',
    });
  });
});

const evening = new Date('2026-10-25T04:30:00Z');
const user = baseStatus({
  lastSeen: evening.toISOString(),
  recentEvents: [
    {
      id: 'synthetic-clock',
      source: 'operational',
      category: 'sync',
      severity: 'warning',
      status: 'open',
      timestamp: evening.toISOString(),
      message: 'INCIDENTE SINTETICO',
    },
  ],
});

describe('hospital calendar consumers', () => {
  it('shows the census clock at 23:30 when the device reads 01:30', () => {
    expect(getCurrentClockTimeHHMM(() => evening)).toBe('23:30');
  });

  it('rounds movement proposals on the hospital clock across midnight', () => {
    expect(getTimeRoundedToStep(new Date('2026-10-25T04:32:00Z'))).toBe('23:30');
    expect(getTimeRoundedToStep(new Date('2026-10-25T04:58:00Z'))).toBe('00:00');
  });

  it('filters evening incidents by hospital day', () => {
    const filters = {
      searchTerm: '',
      dateRange: 'day',
      severity: 'all',
      eventType: 'all',
    } as const;
    expect(
      filterSystemHealthStatsForTriage([user], { ...filters, selectedDate: '2026-10-24' })
    ).toEqual([user]);
    expect(
      filterSystemHealthStatsForTriage([user], { ...filters, selectedDate: '2026-10-25' })
    ).toEqual([]);
  });

  it('groups evening incidents into the hospital timeline day', () => {
    expect(buildSystemHealthIncidentTimeline(buildSystemHealthIncidentRows(user))).toEqual([
      expect.objectContaining({ date: '2026-10-24' }),
    ]);
  });

  it('labels an undated operational alert with the hospital event day', () => {
    const event = sanitizeOperationalTelemetryEvent({
      category: 'sync',
      status: 'failed',
      operation: 'sync_queue_task_failure',
      timestamp: evening.toISOString(),
      issues: [],
      context: {},
    });
    expect(buildOperationalTelemetryAlert(event, 'SYNTHETIC').subject).toBe(
      '[HHR] FALLO · sync_queue_task_failure · 2026-10-24'
    );
  });
});
