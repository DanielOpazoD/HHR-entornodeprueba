import {
  resolveApplyUndoDischargeRecord,
  resolveApplyUndoTransferRecord,
} from '@/features/census/controllers/patientMovementUndoMutationController';
import { buildPatientActionSectionBinding } from '@/features/census/controllers/patientRowActionSectionBindingsController';
import {
  resolveToggleBedModeCommand,
  resolveToggleClinicalCribCommand,
  resolveToggleCompanionCribCommand,
} from '@/features/census/controllers/patientRowBedConfigController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it, vi } from 'vitest';

describe('patientMovementUndoMutationController', () => {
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
});

describe('patientRowActionSectionBindingsController', () => {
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
});

describe('patientRowBedConfigController', () => {
  describe('patientRowBedConfigController', () => {
    it('requires confirmation when switching to Cuna with companion crib enabled', () => {
      const result = resolveToggleBedModeCommand({
        isCunaMode: false,
        hasCompanion: true,
      });

      expect(result.kind).toBe('confirmAndSetBedMode');
      if (result.kind === 'confirmAndSetBedMode') {
        expect(result.nextMode).toBe('Cuna');
        expect(result.companionPatch).toBe(false);
      }
    });

    it('switches bed mode directly when no companion crib conflict exists', () => {
      const result = resolveToggleBedModeCommand({
        isCunaMode: true,
        hasCompanion: false,
      });

      expect(result).toEqual({
        kind: 'setBedMode',
        nextMode: 'Cama',
      });
    });

    it('returns explicit error when toggling companion crib in Cuna mode', () => {
      const result = resolveToggleCompanionCribCommand({
        isCunaMode: true,
        hasCompanion: false,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('COMPANION_NOT_ALLOWED_IN_CUNA');
      }
    });

    it('toggles companion crib state in Cama mode', () => {
      const result = resolveToggleCompanionCribCommand({
        isCunaMode: false,
        hasCompanion: true,
      });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'toggleCompanion',
          nextValue: false,
        },
      });
    });

    it('allows clearing a persisted companion crib mark in Cuna mode', () => {
      const result = resolveToggleCompanionCribCommand({
        isCunaMode: true,
        hasCompanion: true,
      });

      expect(result).toEqual({
        ok: true,
        value: {
          kind: 'toggleCompanion',
          nextValue: false,
        },
      });
    });

    it('resolves clinical crib action based on current state', () => {
      expect(resolveToggleClinicalCribCommand({ hasClinicalCrib: false })).toEqual({
        kind: 'toggleClinicalCrib',
        action: 'create',
      });
      expect(resolveToggleClinicalCribCommand({ hasClinicalCrib: true })).toEqual({
        kind: 'toggleClinicalCrib',
        action: 'remove',
      });
    });
  });
});
