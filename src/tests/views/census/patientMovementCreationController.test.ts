import { describe, expect, it, vi } from 'vitest';
import { DataFactory } from '@/tests/factories/DataFactory';
import { BEDS } from '@/constants/beds';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import type { PatientData } from '@/types/domain/patient';
import {
  resolveAddDischargeMovement,
  resolveAddTransferMovement,
} from '@/features/census/controllers/patientMovementCreationController';
import { patientMovementBrowserRuntime } from '@/features/census/controllers/patientMovementRuntimeController';
import { logger } from '@/services/utils/loggerService';
import type { DischargeData, TransferData } from '@/types/domain/movements';

const expectAvailableCensusBed = (patient: PatientData): void => {
  expect(patient).toEqual(
    expect.objectContaining({
      patientName: '',
      rut: '',
      pathology: '',
      specialty: Specialty.EMPTY,
      status: PatientStatus.EMPTY,
      admissionDate: '',
      admissionTime: '',
      firstSeenDate: undefined,
      devices: [],
      handoffNote: '',
      handoffNoteDayShift: '',
      handoffNoteNightShift: '',
      medicalHandoffNote: '',
      medicalHandoffEntries: [],
      medicalHandoffAudit: undefined,
      clinicalCrib: undefined,
      clinicalEvents: [],
      hasCompanionCrib: false,
    })
  );
};

const transfer = {
  evacuationMethod: 'Ambulancia',
  receivingCenter: 'Hospital Base',
  receivingCenterOther: '',
  transferEscort: '',
  time: '',
} as const;

const withMotherAndCrib = () => {
  const record = DataFactory.createMockDailyRecord('2025-01-01');
  record.beds.R1 = DataFactory.createMockPatient('R1', {
    patientName: 'Madre A',
    insurance: 'Fonasa',
    origin: 'Residente',
    isRapanui: true,
    location: 'Sala 1',
    rut: '11-1',
    clinicalEpisodeId: 'ep-mother',
    admissionDate: '2024-12-31',
    admissionTime: '23:10',
    firstSeenDate: '2024-12-31',
    devices: ['VVP'],
    handoffNoteDayShift: 'Nota anterior',
    handoffNoteNightShift: 'Nota anterior noche',
    medicalHandoffNote: 'Evolución previa',
    clinicalEvents: [
      {
        id: 'ev-1',
        name: 'Evento previo',
        date: '2024-12-31T12:00:00.000Z',
        createdAt: '2024-12-31T12:00:00.000Z',
      },
    ],
    clinicalCrib: DataFactory.createMockPatient('R1', {
      patientName: 'RN A',
      insurance: 'Particular',
      origin: 'Turista Nacional',
      isRapanui: false,
      rut: '22-2',
      clinicalEpisodeId: 'ep-baby',
    }),
  });

  let n = 0;
  return {
    record,
    bedId: 'R1',
    bedsCatalog: BEDS,
    createEmptyPatient,
    createId: () => 'id-' + ++n,
    provenance: {
      source: 'manual' as const,
      actor: 'nurse@example.invalid',
      at: '2025-01-01T12:00:00.000Z',
    },
  };
};

const expectJointMovement = (rows: (TransferData | DischargeData)[], bed: PatientData) => {
  expect(rows).toMatchObject([
    {
      clinicalEpisodeId: 'ep-mother',
      originalData: { clinicalEpisodeId: 'ep-mother', clinicalCrib: { patientName: 'RN A' } },
      movementProvenance: {
        source: 'manual',
        lineageId: 'id-1',
        classifiedBy: 'nurse@example.invalid',
        classifiedAt: '2025-01-01T12:00:00.000Z',
      },
    },
    {
      clinicalEpisodeId: 'ep-baby',
      bedName: `${BEDS.find(bed => bed.id === 'R1')?.name} (Cuna RN)`,
      bedType: 'Cuna',
      isNested: true,
      patientName: 'RN A',
      insurance: 'Particular',
      origin: 'Turista Nacional',
      isRapanui: false,
      movementProvenance: { lineageId: 'id-2' },
    },
  ]);
  expectAvailableCensusBed(bed);
  expect(bed.location).toBe('Sala 1');
};

describe('patientMovementCreationController', () => {
  it.each([
    ['R1', 'SOURCE_BED_EMPTY'],
    ['missing', 'BED_NOT_FOUND'],
  ])('rejects both movements for %s with %s', (bedId, code) => {
    const input = {
      record: DataFactory.createMockDailyRecord('2025-01-01'),
      bedId,
      bedsCatalog: BEDS,
      createEmptyPatient,
    };
    const failure = { ok: false, error: { code } };
    expect(
      resolveAddDischargeMovement({
        ...input,
        payload: { status: 'Vivo', time: '', dischargeTarget: 'both' },
      })
    ).toMatchObject(failure);
    expect(resolveAddTransferMovement({ ...input, payload: transfer })).toMatchObject(failure);
  });

  it('discharges mother and newborn as distinct episodes with separate audit entries', () => {
    const result = resolveAddDischargeMovement({
      ...withMotherAndCrib(),
      payload: { status: 'Vivo', cribStatus: 'Vivo', time: '', dischargeTarget: 'both' },
    });
    if (!result.ok) throw new Error(result.error.code);
    const { updatedRecord, auditEntries } = result.value;
    expectJointMovement(updatedRecord.discharges, updatedRecord.beds.R1);
    expect(auditEntries).toMatchObject([
      { movementId: 'id-1', clinicalEpisodeId: 'ep-mother' },
      { movementId: 'id-2', clinicalEpisodeId: 'ep-baby' },
    ]);
  });

  it('transfers both episodes with one destination audit entry', () => {
    const result = resolveAddTransferMovement({ ...withMotherAndCrib(), payload: transfer });
    if (!result.ok) throw new Error(result.error.code);
    const { updatedRecord, auditEntry } = result.value;
    expectJointMovement(updatedRecord.transfers, updatedRecord.beds.R1);
    expect(auditEntry).toEqual({
      bedId: 'R1',
      patientName: 'Madre A',
      rut: '11-1',
      receivingCenter: 'Hospital Base',
    });
  });

  it('keeps the mother in place when only the newborn leaves', () => {
    const input = withMotherAndCrib();
    const original = structuredClone(input.record.beds.R1);
    const result = resolveAddDischargeMovement({
      ...input,
      payload: { status: 'Vivo', cribStatus: 'Vivo', time: '10:00', dischargeTarget: 'baby' },
    });
    if (!result.ok) throw new Error(result.error.code);
    const { updatedRecord } = result.value;
    expect(updatedRecord.discharges).toMatchObject([{ clinicalEpisodeId: 'ep-baby' }]);
    expect(updatedRecord.beds.R1).toEqual({ ...original, clinicalCrib: undefined });
    expect(input.record.beds.R1).toEqual(original);
  });

  it.each([
    { time: '10:00', movementDate: '2025-01-02' },
    { time: '02:30', movementDate: undefined },
  ])('uses the explicit date or the overnight calendar day at $time', stamp => {
    const record = DataFactory.createMockDailyRecord('2025-01-01');
    record.beds.R1 = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente A',
      rut: '11-1',
    });
    const input = { record, bedId: 'R1', bedsCatalog: BEDS, createEmptyPatient };
    const discharge = resolveAddDischargeMovement({
      ...input,
      payload: { ...stamp, status: 'Vivo', dischargeTarget: 'mother' },
    });
    const moved = resolveAddTransferMovement({ ...input, payload: { ...transfer, ...stamp } });
    const expected = [{ time: stamp.time, movementDate: '2025-01-02' }];
    expect(discharge).toMatchObject({
      ok: true,
      value: { updatedRecord: { discharges: expected } },
    });
    expect(moved).toMatchObject({ ok: true, value: { updatedRecord: { transfers: expected } } });
  });

  it('promotes clinical crib when discharge target is mother', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01');
    record.beds.R1 = DataFactory.createMockPatient('R1', {
      patientName: 'Madre A',
      rut: '11-1',
      admissionDate: '2024-12-28',
      admissionTime: '08:00',
      firstSeenDate: '2024-12-28',
      pathology: 'Puerperio',
      specialty: 'Ginecobstetricia',
      location: 'Sala 1',
      clinicalCrib: DataFactory.createMockPatient('R1', {
        patientName: 'RN A',
        firstName: 'RN',
        lastName: 'A',
        rut: '22-2',
        clinicalEpisodeId: 'ep-baby',
        admissionDate: '2024-12-31',
        admissionTime: '23:10',
        firstSeenDate: '2024-12-31',
        pathology: 'RN sano',
        specialty: 'Pediatría',
        status: PatientStatus.ESTABLE,
        age: '1d',
        devices: ['Incubadora', 'VVP'],
        handoffNote: 'Nota RN',
        handoffNoteDayShift: 'Nota día RN',
        handoffNoteNightShift: 'Nota noche RN',
        medicalHandoffNote: 'Evolución RN',
        clinicalEvents: [
          {
            id: 'ev-rn-1',
            name: 'Control neonatal',
            date: '2024-12-31T23:30:00.000Z',
            createdAt: '2024-12-31T23:30:00.000Z',
          },
        ],
      }),
    });

    const newborn = structuredClone(record.beds.R1.clinicalCrib);
    const result = resolveAddDischargeMovement({
      record,
      bedId: 'R1',
      payload: {
        status: 'Vivo',
        time: '',
        dischargeTarget: 'mother',
      },
      bedsCatalog: BEDS,
      createEmptyPatient,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.updatedRecord.discharges).toHaveLength(1);
      expect(result.value.updatedRecord.discharges[0]).toMatchObject({
        patientName: 'Madre A',
        rut: '11-1',
        admissionDate: '2024-12-28',
        isNested: false,
      });
      expect(result.value.updatedRecord.beds.R1).toMatchObject({
        ...newborn,
        location: 'Sala 1',
        bedMode: 'Cuna',
        hasCompanionCrib: false,
      });
      expect(result.value.updatedRecord.beds.R1.clinicalCrib).toBeUndefined();
    }
  });

  it('returns discharge audit entries with enough movement metadata to reconstruct the daily discharge row', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01');
    record.beds.R1 = DataFactory.createMockPatient('R1', {
      patientName: 'Budegutu Osimap Lupeba',
      rut: '10.000.105-5',
      pathology: 'Neumonía adquirida en la comunidad',
      clinicalEpisodeId: 'episode-budegutu',
    });

    const result = resolveAddDischargeMovement({
      record,
      bedId: 'R1',
      payload: {
        status: 'Vivo',
        type: 'Domicilio (Habitual)',
        time: '13:24',
        movementDate: '2025-01-02',
        dischargeTarget: 'mother',
      },
      bedsCatalog: BEDS,
      createEmptyPatient,
      createId: () => 'discharge-budegutu',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.auditEntries).toEqual([
        expect.objectContaining({
          movementId: 'discharge-budegutu',
          bedId: 'R1',
          patientName: 'Budegutu Osimap Lupeba',
          rut: '10.000.105-5',
          status: 'Vivo',
          diagnosis: 'Neumonía adquirida en la comunidad',
          movementDate: '2025-01-02',
          time: '13:24',
          dischargeType: 'Domicilio (Habitual)',
          clinicalEpisodeId: 'episode-budegutu',
        }),
      ]);
    }
  });
});

describe('patientMovementRuntimeController', () => {
  it('registra el aviso de movimiento sin abrir una alerta del navegador', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      patientMovementBrowserRuntime.alert('Aviso de prueba');
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        'PatientMovementRuntime',
        'Aviso de prueba',
        undefined
      );
    } finally {
      warn.mockRestore();
    }
  });
});
