import { describe, expect, it } from 'vitest';
import { Specialty } from '@/types/domain/patientClassification';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import {
  buildReclassificationRequest,
  buildAnalyticsMovementReclassificationRows,
} from '@/features/analytics/controllers/analyticsSpecialtyReclassificationController';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const buildRecord = (): DailyRecord =>
  ({
    date: '2026-03-05',
    beds: {},
    discharges: [
      {
        id: 'd-1',
        patientName: 'Alta Demo',
        rut: '11.111.111-1',
        diagnosis: 'Diagnóstico alta',
        specialty: 'Oftalmología',
        status: 'Vivo',
      },
    ],
    transfers: [
      {
        id: 't-1',
        patientName: 'Traslado Demo',
        rut: '22.222.222-2',
        diagnosis: 'Diagnóstico traslado',
        specialty: 'Broncopulmonar',
        receivingCenter: 'Hospital X',
      },
    ],
    cma: [
      {
        id: 'cma-1',
        patientName: 'CMA Demo',
        rut: '33.333.333-3',
        diagnosis: 'Diagnóstico CMA',
        specialty: 'Dermatología',
        interventionType: 'Cirugía Mayor Ambulatoria',
      },
    ],
  }) as DailyRecord;

describe('analyticsSpecialtyReclassificationController', () => {
  it('builds auditable movement rows for discharges, transfers and CMA', () => {
    const rows = buildAnalyticsMovementReclassificationRows(
      [buildRecord()],
      [
        {
          date: '2026-03-05',
          movementKind: 'cma',
          movementId: 'cma-1',
          specialty: Specialty.CIRUGIA,
        },
      ]
    );

    expect(rows).toEqual([
      expect.objectContaining({
        key: '2026-03-05:discharge:d-1',
        movementKind: 'discharge',
        patientName: 'Alta Demo',
        originalSpecialty: 'Oftalmología',
        reportingSpecialty: 'Oftalmología',
        reportingSpecialtySource: 'original',
      }),
      expect.objectContaining({
        key: '2026-03-05:transfer:t-1',
        movementKind: 'transfer',
        patientName: 'Traslado Demo',
        originalSpecialty: 'Broncopulmonar',
      }),
      expect.objectContaining({
        key: '2026-03-05:cma:cma-1',
        movementKind: 'cma',
        patientName: 'CMA Demo',
        originalSpecialty: 'Dermatología',
        reportingSpecialty: Specialty.CIRUGIA,
        reportingSpecialtySource: 'manual',
      }),
    ]);
  });

  it('uses legacy movement snapshots when direct discharge or transfer specialty is missing', () => {
    const legacyRecord = asStoredDailyRecordShape({
      ...buildRecord(),
      discharges: [
        {
          id: 'legacy-discharge',
          patientName: 'Alta Legacy',
          rut: '44.444.444-4',
          diagnosis: '',
          specialty: undefined,
          status: 'Vivo',
          originalData: {
            specialty: Specialty.MEDICINA,
            pathology: 'Diagnóstico histórico alta',
          },
        },
      ],
      transfers: [
        {
          id: 'legacy-transfer',
          patientName: 'Traslado Legacy',
          rut: '55.555.555-5',
          diagnosis: '',
          specialty: undefined,
          receivingCenter: 'Hospital Y',
          evacuationMethod: 'Terrestre',
          originalData: {
            specialty: Specialty.CIRUGIA,
            pathology: 'Diagnóstico histórico traslado',
          },
        },
      ],
      cma: [],
    });

    const rows = buildAnalyticsMovementReclassificationRows([legacyRecord], []);

    expect(rows).toEqual([
      expect.objectContaining({
        key: '2026-03-05:discharge:legacy-discharge',
        originalSpecialty: Specialty.MEDICINA,
        diagnosis: 'Diagnóstico histórico alta',
      }),
      expect.objectContaining({
        key: '2026-03-05:transfer:legacy-transfer',
        originalSpecialty: Specialty.CIRUGIA,
        diagnosis: 'Diagnóstico histórico traslado',
      }),
    ]);
  });

  it('sends only the selected movement and its new value or removal', () => {
    const record = buildRecord();
    const copy = structuredClone(record);
    const [row] = buildAnalyticsMovementReclassificationRows([record], []);
    for (const value of [Specialty.MEDICINA, Specialty.TRAUMATOLOGIA, '']) {
      expect(buildReclassificationRequest(row, value)).toEqual({
        date: record.date,
        movementKind: 'discharge',
        movementId: 'd-1',
        reportingSpecialty: value || null,
      });
    }
    expect(record).toEqual(copy);
  });

  it('separates repeated movement keys by kind and day and retains the first eligible legacy rule', () => {
    const record = buildRecord();
    const next = { ...record, date: '2026-03-06' };
    const key = { movementKind: 'discharge' as const, movementId: 'd-1' };
    const rows = buildAnalyticsMovementReclassificationRows(
      [next, record],
      [
        { ...key, movementKind: 'transfer', specialty: 'Otro' },
        { ...key, date: record.date, specialty: 'Cirugía' },
        { ...key, specialty: 'Pediatría' },
        { ...key, date: next.date, specialty: 'Traumatología' },
      ]
    );
    expect(rows.filter(r => r.movementKind === 'discharge').map(r => r.reportingSpecialty)).toEqual(
      ['Cirugía', 'Pediatría']
    );
  });
});
