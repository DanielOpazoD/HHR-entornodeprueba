import { afterEach, describe, expect, it, vi } from 'vitest';

import { todayDateString } from '@/features/wound-care/use-cases/woundCareUseCaseHelpers';
import { resolveMMRADDatePresetRange } from '@/features/radiology/controllers/radiologyViewerModalController';
import { buildDeviceHistoryTimestamp } from '@/features/census/controllers/deviceHistoryController';
import { buildClinicalDocumentPatientFieldValues } from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeController';
import { collectMonthlyPrescriptionExport } from '@/features/prescriptions/services/prescriptionMonthlyPdfService';
import { getImagingFormFields } from '@/features/census/components/imaging-request/imagingViewerController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { getCurrentShift } from '@/utils/clinicalDayUtils';
import type { PrescriptionRecord } from '@/features/prescriptions/types/prescriptionTypes';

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

  it('files a late-evening prescription under the hospital month it was uploaded in', () => {
    const record = {
      id: 'rx-late',
      createdAt: LATE_EVENING.toISOString(),
    } as PrescriptionRecord;

    expect(collectMonthlyPrescriptionExport([record], '2026-10-15')).toEqual({
      records: [record],
      startIso: '2026-10-01',
      endIso: '2026-10-31',
    });
    expect(collectMonthlyPrescriptionExport([record], '2026-11-05').records).toEqual([]);
  });
});
