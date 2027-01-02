import { createEmptyPatient } from '@/domain/patient/patientFactory';
import {
  resolveDeleteDischargeMovement,
  resolveDeleteTransferMovement,
  resolveUpdateDischargeMovement,
  resolveUpdateTransferMovement,
} from '@/features/census/controllers/patientMovementMutationController';
import {
  selectDischargeUndoMovement,
  selectTransferUndoMovement,
} from '@/features/census/controllers/patientMovementSelectionController';
import {
  resolveApplyUndoDischargeRecord,
  resolveApplyUndoTransferRecord,
  resolveUndoPatientMovement,
} from '@/features/census/controllers/patientMovementUndoController';
import { buildPatientActionSectionBinding } from '@/features/census/controllers/patientRowActionSectionBindingsController';
import {
  resolvePatientInputCellsLock,
  resolvePatientRutValidationError,
} from '@/features/census/controllers/patientRowInputController';
import { getMovementCreationWarningMessage } from '@/features/census/hooks/usePatientMovementExecutors';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it, vi } from 'vitest';

describe('patientInputCellsController', () => {
  it('locks input cells when readOnly or edit rules are unavailable/denied', () => {
    expect(
      resolvePatientInputCellsLock({
        readOnly: true,
        canEditField: () => true,
      })
    ).toBe(true);

    expect(
      resolvePatientInputCellsLock({
        readOnly: false,
        canEditField: undefined,
      })
    ).toBe(true);

    expect(
      resolvePatientInputCellsLock({
        readOnly: false,
        canEditField: () => false,
      })
    ).toBe(true);
  });

  it('keeps input cells editable when rules allow editing', () => {
    expect(
      resolvePatientInputCellsLock({
        readOnly: false,
        canEditField: () => true,
      })
    ).toBe(false);
  });

  it('validates RUT only when document type is RUT and value exists', () => {
    expect(
      resolvePatientRutValidationError({
        documentType: 'RUT',
        rut: '11.111.111-1',
      })
    ).toBe(false);

    expect(
      resolvePatientRutValidationError({
        documentType: 'RUT',
        rut: 'invalid-rut',
      })
    ).toBe(true);

    expect(
      resolvePatientRutValidationError({
        documentType: 'Pasaporte',
        rut: 'invalid-rut',
      })
    ).toBe(false);

    expect(
      resolvePatientRutValidationError({
        documentType: 'RUT',
        rut: '-',
      })
    ).toBe(false);
  });
});

describe('patientMovementCreationErrorPresentation', () => {
  it('formats discharge warnings', () => {
    expect(getMovementCreationWarningMessage('discharge', 'SOURCE_BED_EMPTY', 'R1')).toBe(
      'No se puede registrar el alta: la cama R1 está vacía.'
    );
    expect(getMovementCreationWarningMessage('discharge', 'BED_NOT_FOUND', 'R2')).toBe(
      'No se puede registrar el alta: no se encontró la cama R2.'
    );
  });

  it('formats transfer warnings', () => {
    expect(getMovementCreationWarningMessage('transfer', 'SOURCE_BED_EMPTY', 'R1')).toBe(
      'No se puede registrar el traslado: la cama R1 está vacía.'
    );
    expect(getMovementCreationWarningMessage('transfer', 'BED_NOT_FOUND', 'R2')).toBe(
      'No se puede registrar el traslado: no se encontró la cama R2.'
    );
  });
});

describe('patientMovementMutationController', () => {
  it('updates discharge fields for matching id', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      discharges: [
        DataFactory.createMockDischarge({
          id: 'd-1',
          status: 'Vivo',
          time: '08:00',
          dischargeType: 'Domicilio (Habitual)',
        }),
      ],
    });

    const updated = resolveUpdateDischargeMovement({
      record,
      id: 'd-1',
      status: 'Fallecido',
      dischargeType: 'Otra',
      dischargeTypeOther: 'Detalle',
      time: '10:00',
    });

    expect(updated.discharges[0].status).toBe('Fallecido');
    expect(updated.discharges[0].dischargeType).toBeUndefined();
    expect(updated.discharges[0].dischargeTypeOther).toBeUndefined();
    expect(updated.discharges[0].time).toBe('10:00');
  });

  it('updates discharge diagnosis without losing existing discharge metadata', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      discharges: [
        DataFactory.createMockDischarge({
          id: 'd-1',
          status: 'Vivo',
          diagnosis: 'Neumonia',
          dischargeType: 'Domicilio (Habitual)',
          time: '08:00',
          movementDate: '2025-01-01',
        }),
      ],
    });

    const updated = resolveUpdateDischargeMovement({
      record,
      id: 'd-1',
      status: 'Vivo',
      diagnosis: 'Neumonia resuelta',
    });

    expect(updated.discharges[0]).toMatchObject({
      id: 'd-1',
      diagnosis: 'Neumonia resuelta',
      dischargeType: 'Domicilio (Habitual)',
      time: '08:00',
      movementDate: '2025-01-01',
    });
  });

  it('tombstones discharge by id without removing the persisted movement', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      discharges: [
        DataFactory.createMockDischarge({ id: 'd-1' }),
        DataFactory.createMockDischarge({ id: 'd-2' }),
      ],
    });

    const updated = resolveDeleteDischargeMovement({ record, id: 'd-1' });
    expect(updated.discharges).toHaveLength(2);
    expect(updated.discharges[0]).toMatchObject({
      id: 'd-1',
      deletedAt: expect.any(String),
      deletedReason: 'manual_delete',
    });
    expect(updated.discharges[1].id).toBe('d-2');
  });

  it('updates transfer by id with partial updates', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      transfers: [
        DataFactory.createMockTransfer({ id: 't-1', receivingCenter: 'Centro A', time: '09:00' }),
      ],
    });

    const updated = resolveUpdateTransferMovement({
      record,
      id: 't-1',
      updates: {
        receivingCenter: 'Centro B',
        time: '11:00',
      },
    });

    expect(updated.transfers[0].receivingCenter).toBe('Centro B');
    expect(updated.transfers[0].time).toBe('11:00');
  });

  it('updates transfer diagnosis by id without changing destination fields', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      transfers: [
        DataFactory.createMockTransfer({
          id: 't-1',
          diagnosis: 'Apendicitis',
          receivingCenter: 'Centro A',
          time: '09:00',
        }),
      ],
    });

    const updated = resolveUpdateTransferMovement({
      record,
      id: 't-1',
      updates: {
        diagnosis: 'Postoperatorio estable',
      },
    });

    expect(updated.transfers[0]).toMatchObject({
      diagnosis: 'Postoperatorio estable',
      receivingCenter: 'Centro A',
      time: '09:00',
    });
  });

  it('requires review again after changing destinations while preserving registered sends', () => {
    const packId = 'hospital-salvador';
    const sent = {
      revision: 'document-revision',
      reviewedAt: '2026-04-03T12:00:00.000Z',
      sentAt: '2026-04-03T13:00:00.000Z',
    };
    const paperwork = {
      [packId]: {
        version: 1 as const,
        updatedAt: sent.sentAt,
        templateVersions: { 'salvador-covid': '1' },
        values: { covidCough: 'No' },
        documents: {
          'salvador-covid': {
            review: { revision: sent.revision, reviewedAt: sent.reviewedAt },
            sent,
          },
        },
      },
    };
    const record = DataFactory.createMockDailyRecord('2026-04-03', {
      transfers: [
        DataFactory.createMockTransfer({
          id: 't-1',
          receivingCenter: 'Hospital Salvador',
          paperwork,
        }),
      ],
    });
    const alias = resolveUpdateTransferMovement({
      record,
      id: 't-1',
      updates: { receivingCenter: 'Hospital del Salvador' },
    });
    expect(alias.transfers[0]?.paperwork).toEqual(paperwork);

    const changed = resolveUpdateTransferMovement({
      record: alias,
      id: 't-1',
      updates: { receivingCenter: 'Hospital Tisné' },
      updatedAt: '2026-04-03T14:00:00.000Z',
    });
    const returned = resolveUpdateTransferMovement({
      record: changed,
      id: 't-1',
      updates: { receivingCenter: 'Hospital Salvador' },
    });
    const draft = returned.transfers[0]?.paperwork?.[packId];
    expect(draft?.values).toEqual({ covidCough: 'No' });
    expect(draft?.documents?.['salvador-covid']?.review).toBeUndefined();
    expect(draft?.documents?.['salvador-covid']?.sent).toEqual(sent);
  });

  it('tombstones transfer by id without removing the persisted movement', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      transfers: [
        DataFactory.createMockTransfer({ id: 't-1' }),
        DataFactory.createMockTransfer({ id: 't-2' }),
      ],
    });

    const updated = resolveDeleteTransferMovement({ record, id: 't-2' });
    expect(updated.transfers).toHaveLength(2);
    expect(updated.transfers[0].id).toBe('t-1');
    expect(updated.transfers[1]).toMatchObject({
      id: 't-2',
      deletedAt: expect.any(String),
      deletedReason: 'manual_delete',
    });
  });
});

describe('patientMovementSelectionController', () => {
  it('selects discharge movement by id', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01');
    record.discharges = [
      DataFactory.createMockDischarge({ id: 'd-1', patientName: 'Paciente Alta' }),
    ];

    const movement = selectDischargeUndoMovement(record, 'd-1');

    expect(movement?.id).toBe('d-1');
    expect(movement?.patientName).toBe('Paciente Alta');
  });

  it('returns undefined when discharge movement does not exist', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01');

    const movement = selectDischargeUndoMovement(record, 'missing');

    expect(movement).toBeUndefined();
  });

  it('selects transfer movement by id', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01');
    record.transfers = [
      DataFactory.createMockTransfer({ id: 't-1', patientName: 'Paciente Traslado' }),
    ];

    const movement = selectTransferUndoMovement(record, 't-1');

    expect(movement?.id).toBe('t-1');
    expect(movement?.patientName).toBe('Paciente Traslado');
  });

  it('returns undefined when transfer movement does not exist', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01');

    const movement = selectTransferUndoMovement(record, 'missing');

    expect(movement).toBeUndefined();
  });
});

describe('patientMovementUndoController', () => {
  it('restores main patient snapshot when bed is empty', () => {
    const bedId = 'R1';
    const resolution = resolveUndoPatientMovement({
      bedData: { ...createEmptyPatient(bedId), location: 'Sala 1' },
      bedId,
      isNested: false,
      originalData: {
        ...createEmptyPatient(bedId),
        patientName: 'Paciente A',
        rut: '1-9',
        location: undefined,
      },
      createEmptyPatient,
    });

    expect(resolution.ok).toBe(true);
    if (resolution.ok) {
      expect(resolution.value.updatedBed.patientName).toBe('Paciente A');
      expect(resolution.value.updatedBed.location).toBe('Sala 1');
    }
  });

  it('blocks restore when main bed is blocked', () => {
    const bedId = 'R1';
    const resolution = resolveUndoPatientMovement({
      bedData: { ...createEmptyPatient(bedId), isBlocked: true, blockedReason: 'Aislamiento' },
      bedId,
      isNested: false,
      originalData: { ...createEmptyPatient(bedId), patientName: 'Paciente A' },
      createEmptyPatient,
    });

    expect(resolution.ok).toBe(false);
    if (!resolution.ok) {
      expect(resolution.error.code).toBe('MAIN_BED_BLOCKED');
    }
  });

  it('blocks restore when main bed is occupied', () => {
    const bedId = 'R1';
    const resolution = resolveUndoPatientMovement({
      bedData: { ...createEmptyPatient(bedId), patientName: 'Otro paciente' },
      bedId,
      isNested: false,
      originalData: { ...createEmptyPatient(bedId), patientName: 'Paciente A' },
      createEmptyPatient,
    });

    expect(resolution.ok).toBe(false);
    if (!resolution.ok) {
      expect(resolution.error.code).toBe('MAIN_BED_OCCUPIED');
    }
  });

  it('blocks nested restore when main bed is empty', () => {
    const bedId = 'R1';
    const resolution = resolveUndoPatientMovement({
      bedData: createEmptyPatient(bedId),
      bedId,
      isNested: true,
      originalData: { ...createEmptyPatient(bedId), patientName: 'RN A' },
      createEmptyPatient,
    });

    expect(resolution.ok).toBe(false);
    if (!resolution.ok) {
      expect(resolution.error.code).toBe('MAIN_BED_EMPTY');
    }
  });

  it('blocks nested restore when clinical crib is already occupied', () => {
    const bedId = 'R1';
    const resolution = resolveUndoPatientMovement({
      bedData: {
        ...createEmptyPatient(bedId),
        patientName: 'Madre',
        clinicalCrib: { ...createEmptyPatient(bedId), patientName: 'RN existente' },
      },
      bedId,
      isNested: true,
      originalData: { ...createEmptyPatient(bedId), patientName: 'RN nuevo' },
      createEmptyPatient,
    });

    expect(resolution.ok).toBe(false);
    if (!resolution.ok) {
      expect(resolution.error.code).toBe('CLINICAL_CRIB_OCCUPIED');
    }
  });

  it('restores nested clinical crib snapshot', () => {
    const bedId = 'R1';
    const resolution = resolveUndoPatientMovement({
      bedData: { ...createEmptyPatient(bedId), patientName: 'Madre' },
      bedId,
      isNested: true,
      originalData: { ...createEmptyPatient(bedId), patientName: 'RN A', rut: '2-7' },
      createEmptyPatient,
    });

    expect(resolution.ok).toBe(true);
    if (resolution.ok) {
      expect(resolution.value.updatedBed.patientName).toBe('Madre');
      expect(resolution.value.updatedBed.clinicalCrib?.patientName).toBe('RN A');
    }
  });

  it('preserves the original patient location and full snapshot on undo', () => {
    const originalData = {
      ...createEmptyPatient('R1'),
      patientName: 'Paciente prueba',
      rut: 'A123456',
      location: 'Ubicación original',
      bedMode: 'Cuna' as const,
    };
    const result = resolveUndoPatientMovement({
      bedData: { ...createEmptyPatient('R1'), location: 'Ubicación vacía' },
      bedId: 'R1',
      originalData,
      createEmptyPatient,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.updatedBed).toEqual(originalData);
  });
});

describe('patientMovementUndoMutationController', () => {
  it('applies undo for discharge by restoring bed and tombstoning discharge entry', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      discharges: [
        DataFactory.createMockDischarge({ id: 'd-1', bedId: 'R1' }),
        DataFactory.createMockDischarge({ id: 'd-2', bedId: 'R2' }),
      ],
    });

    const updated = resolveApplyUndoDischargeRecord({
      record,
      dischargeId: 'd-1',
      bedId: 'R1',
      updatedBed: DataFactory.createMockPatient('R1', { patientName: 'Paciente Restaurado' }),
    });

    expect(updated.beds.R1.patientName).toBe('Paciente Restaurado');
    expect(updated.discharges.map(d => d.id)).toEqual(['d-1', 'd-2']);
    expect(updated.discharges[0]).toMatchObject({
      id: 'd-1',
      deletedAt: expect.any(String),
      deletedReason: 'manual_delete',
    });
  });

  it('tombstones stale destination entries for the restored patient when undoing discharge', () => {
    const restoredPatient = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente Restaurado',
      rut: '11.111.111-1',
    });
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      discharges: [
        DataFactory.createMockDischarge({
          id: 'd-1',
          bedId: 'R1',
          patientName: restoredPatient.patientName,
          rut: restoredPatient.rut,
        }),
      ],
      transfers: [
        DataFactory.createMockTransfer({
          id: 't-stale',
          bedId: 'R1',
          patientName: restoredPatient.patientName,
          rut: restoredPatient.rut,
        }),
      ],
      cma: [
        DataFactory.createMockCMA({
          id: 'cma-stale',
          originalBedId: 'R1',
          patientName: restoredPatient.patientName,
          rut: restoredPatient.rut,
        }),
      ],
    });

    const updated = resolveApplyUndoDischargeRecord({
      record,
      dischargeId: 'd-1',
      bedId: 'R1',
      updatedBed: restoredPatient,
    });

    expect(updated.discharges[0]).toMatchObject({ id: 'd-1', deletedAt: expect.any(String) });
    expect(updated.transfers[0]).toMatchObject({ id: 't-stale', deletedAt: expect.any(String) });
    expect(updated.cma[0]).toMatchObject({ id: 'cma-stale', deletedAt: expect.any(String) });
  });

  it('does not tombstone same-rut movements from a different clinical episode during undo cleanup', () => {
    const restoredPatient = DataFactory.createMockPatient('R1', {
      patientName: 'Paciente Reingresado',
      rut: '11.111.111-1',
      clinicalEpisodeId: 'ep-current',
    });
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      discharges: [
        DataFactory.createMockDischarge({
          id: 'd-current',
          bedId: 'R1',
          patientName: restoredPatient.patientName,
          rut: restoredPatient.rut,
          clinicalEpisodeId: 'ep-current',
        }),
      ],
      transfers: [
        DataFactory.createMockTransfer({
          id: 't-other-episode',
          bedId: 'R1',
          patientName: restoredPatient.patientName,
          rut: restoredPatient.rut,
          clinicalEpisodeId: 'ep-previous',
        }),
      ],
    });

    const updated = resolveApplyUndoDischargeRecord({
      record,
      dischargeId: 'd-current',
      bedId: 'R1',
      updatedBed: restoredPatient,
    });

    expect(updated.discharges[0]).toMatchObject({
      id: 'd-current',
      deletedAt: expect.any(String),
    });
    expect(updated.transfers[0].id).toBe('t-other-episode');
    expect(updated.transfers[0].deletedAt).toBeUndefined();
  });

  it('applies undo for transfer by restoring bed and tombstoning transfer entry', () => {
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      transfers: [
        DataFactory.createMockTransfer({ id: 't-1', bedId: 'R1' }),
        DataFactory.createMockTransfer({ id: 't-2', bedId: 'R2' }),
      ],
    });

    const updated = resolveApplyUndoTransferRecord({
      record,
      transferId: 't-2',
      bedId: 'R2',
      updatedBed: DataFactory.createMockPatient('R2', { patientName: 'Transfer Restaurado' }),
    });

    expect(updated.beds.R2.patientName).toBe('Transfer Restaurado');
    expect(updated.transfers.map(t => t.id)).toEqual(['t-1', 't-2']);
    expect(updated.transfers[1]).toMatchObject({
      id: 't-2',
      deletedAt: expect.any(String),
      deletedReason: 'manual_delete',
    });
  });

  it('tombstones stale destination entries for the restored patient when undoing transfer', () => {
    const restoredPatient = DataFactory.createMockPatient('R2', {
      patientName: 'Transfer Restaurado',
      rut: '22.222.222-2',
    });
    const record = DataFactory.createMockDailyRecord('2025-01-01', {
      discharges: [
        DataFactory.createMockDischarge({
          id: 'd-stale',
          bedId: 'R2',
          patientName: restoredPatient.patientName,
          rut: restoredPatient.rut,
        }),
      ],
      transfers: [
        DataFactory.createMockTransfer({
          id: 't-1',
          bedId: 'R2',
          patientName: restoredPatient.patientName,
          rut: restoredPatient.rut,
        }),
      ],
      cma: [
        DataFactory.createMockCMA({
          id: 'cma-stale',
          originalBedId: 'R2',
          patientName: restoredPatient.patientName,
          rut: restoredPatient.rut,
        }),
      ],
    });

    const updated = resolveApplyUndoTransferRecord({
      record,
      transferId: 't-1',
      bedId: 'R2',
      updatedBed: restoredPatient,
    });

    expect(updated.discharges[0]).toMatchObject({ id: 'd-stale', deletedAt: expect.any(String) });
    expect(updated.transfers[0]).toMatchObject({ id: 't-1', deletedAt: expect.any(String) });
    expect(updated.cma[0]).toMatchObject({ id: 'cma-stale', deletedAt: expect.any(String) });
  });
});

describe('patientRowActionSectionBindingsController', () => {
  it('maps row action availability into action cell callbacks', () => {
    const onOpenClinicalDocuments = vi.fn();
    const onOpenExamRequest = vi.fn();

    const binding = buildPatientActionSectionBinding({
      isBlocked: false,
      readOnly: false,
      actionMenuAlign: 'top',
      data: DataFactory.createMockPatient('R1', {
        admissionDate: '2026-03-03',
      }),
      currentDateString: '2026-03-05',
      indicators: {
        hasClinicalDocument: true,
        isNewAdmission: false,
      },
      mainRowViewState: {
        canToggleBedType: true,
        rowClassName: 'row',
        rowActionsAvailability: {
          canOpenClinicalDocuments: true,
          canOpenExamRequest: false,
          canOpenImagingRequest: false,
          canOpenHistory: true,
          canShowClinicalDocumentIndicator: true,
        },
        showBlockedContent: false,
      },
      onAction: vi.fn(),
      onOpenDemographics: vi.fn(),
      onOpenClinicalDocuments,
      onOpenExamRequest,
      onOpenImagingRequest: vi.fn(),
      onOpenHistory: vi.fn(),
    });

    expect(binding.onViewClinicalDocuments).toBe(onOpenClinicalDocuments);
    expect(binding.onViewExamRequest).toBeUndefined();
    expect(binding.hasClinicalDocument).toBe(true);
    expect(binding.showCmaAction).toBe(false);
  });

  it('builds medical indications patient only when the row has real identity data', () => {
    const baseParams = {
      isBlocked: false,
      readOnly: false,
      actionMenuAlign: 'top',
      currentDateString: '2026-03-05',
      indicators: {
        hasClinicalDocument: false,
        isNewAdmission: true,
      },
      mainRowViewState: {
        canToggleBedType: true,
        rowClassName: 'row',
        rowActionsAvailability: {
          canOpenClinicalDocuments: true,
          canOpenExamRequest: true,
          canOpenImagingRequest: true,
          canOpenHistory: true,
          canShowClinicalDocumentIndicator: true,
        },
        showBlockedContent: false,
      },
      onAction: vi.fn(),
      onOpenDemographics: vi.fn(),
      onOpenClinicalDocuments: vi.fn(),
      onOpenExamRequest: vi.fn(),
      onOpenImagingRequest: vi.fn(),
      onOpenHistory: vi.fn(),
    } as const;

    const namedBinding = buildPatientActionSectionBinding({
      ...baseParams,
      data: DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Uno',
        admissionDate: '2026-03-05',
      }),
    });

    expect(namedBinding.hasPatientIdentity).toBe(true);
    expect(namedBinding.canMarkInvalid).toBe(false);

    const eloisaBinding = buildPatientActionSectionBinding({
      ...baseParams,
      data: DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Uno',
        clinicalEpisodeId: '900200',
        admissionDate: '2026-03-05',
      }),
    });

    expect(eloisaBinding.canMarkInvalid).toBe(true);

    const unnamedBinding = buildPatientActionSectionBinding({
      ...baseParams,
      data: DataFactory.createMockPatient('R2', {
        patientName: '',
        rut: '',
        admissionDate: '2026-03-05',
      }),
    });

    expect(unnamedBinding.hasPatientIdentity).toBe(false);
  });

  it('does not expose identity-driven actions for whitespace-only activation placeholders', () => {
    const binding = buildPatientActionSectionBinding({
      isBlocked: false,
      readOnly: false,
      actionMenuAlign: 'top',
      data: DataFactory.createMockPatient('R4', {
        patientName: ' ',
        rut: '',
        admissionDate: '2026-03-05',
      }),
      currentDateString: '2026-03-05',
      indicators: {
        hasClinicalDocument: false,
        isNewAdmission: true,
      },
      mainRowViewState: {
        canToggleBedType: true,
        rowClassName: 'row',
        rowActionsAvailability: {
          canOpenClinicalDocuments: true,
          canOpenExamRequest: true,
          canOpenImagingRequest: true,
          canOpenHistory: true,
          canShowClinicalDocumentIndicator: true,
        },
        showBlockedContent: false,
      },
      onAction: vi.fn(),
      onOpenDemographics: vi.fn(),
      onOpenClinicalDocuments: vi.fn(),
      onOpenExamRequest: vi.fn(),
      onOpenImagingRequest: vi.fn(),
      onOpenHistory: vi.fn(),
    });

    expect(binding.hasPatientIdentity).toBe(false);
    expect(binding.clinicalPatient).toBeUndefined();
  });

  it('forwards the current clinical document count to the action cell binding', () => {
    const binding = buildPatientActionSectionBinding({
      isBlocked: false,
      readOnly: false,
      actionMenuAlign: 'top',
      data: DataFactory.createMockPatient('R3', {
        patientName: 'Paciente Tres',
        admissionDate: '2026-03-05',
      }),
      currentDateString: '2026-03-05',
      indicators: {
        hasClinicalDocument: true,
        isNewAdmission: false,
      },
      mainRowViewState: {
        canToggleBedType: true,
        rowClassName: 'row',
        rowActionsAvailability: {
          canOpenClinicalDocuments: true,
          canOpenExamRequest: true,
          canOpenImagingRequest: true,
          canOpenHistory: true,
          canShowClinicalDocumentIndicator: true,
        },
        showBlockedContent: false,
      },
      onAction: vi.fn(),
      onOpenDemographics: vi.fn(),
      onOpenClinicalDocuments: vi.fn(),
      onOpenExamRequest: vi.fn(),
      onOpenImagingRequest: vi.fn(),
      onOpenHistory: vi.fn(),
      clinicalDocumentCount: 3,
    });

    expect(binding.clinicalDocumentCount).toBe(3);
  });
});
