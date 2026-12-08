import type { PatientRowRuntime } from '@/features/census/components/patient-row/patientRowRuntimeContracts';
import {
  executeToggleBedModeController,
  executeToggleClinicalCribController,
  executeToggleCompanionCribController,
} from '@/features/census/controllers/patientRowBedConfigController';
import { buildPatientRowBindings } from '@/features/census/controllers/patientRowBindingsController';
import { resolvePatientRowCapabilities } from '@/features/census/controllers/patientRowCapabilitiesController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { BedType } from '@/types/domain/beds';
import { describe, expect, it, vi } from 'vitest';

describe('patientRowBedConfigRuntimeController', () => {
  describe('patientRowBedConfigController', () => {
    it('updates bed mode directly when no confirmation is needed', async () => {
      const updatePatient = vi.fn();
      const result = await executeToggleBedModeController({
        bedId: 'R1',
        isCunaMode: true,
        hasCompanion: false,
        actions: { updatePatient },
        dialogs: { confirm: vi.fn() },
      });

      expect(result).toEqual({
        ok: true,
        value: {
          outcome: 'updated',
          nextMode: 'Cama',
        },
      });
      expect(updatePatient).toHaveBeenCalledWith('R1', 'bedMode', 'Cama');
    });

    it('requires confirmation and patches companion when switching to cuna mode', async () => {
      const updatePatient = vi.fn();
      const confirm = vi.fn().mockResolvedValue(true);

      const result = await executeToggleBedModeController({
        bedId: 'R1',
        isCunaMode: false,
        hasCompanion: true,
        actions: { updatePatient },
        dialogs: { confirm },
      });

      expect(result.ok).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(updatePatient).toHaveBeenNthCalledWith(1, 'R1', 'hasCompanionCrib', false);
      expect(updatePatient).toHaveBeenNthCalledWith(2, 'R1', 'bedMode', 'Cuna');
    });

    it('returns cancelled outcome when user rejects confirmation', async () => {
      const updatePatient = vi.fn();
      const result = await executeToggleBedModeController({
        bedId: 'R1',
        isCunaMode: false,
        hasCompanion: true,
        actions: { updatePatient },
        dialogs: { confirm: vi.fn().mockResolvedValue(false) },
      });

      expect(result).toEqual({
        ok: true,
        value: {
          outcome: 'cancelled',
          nextMode: 'Cuna',
        },
      });
      expect(updatePatient).not.toHaveBeenCalled();
    });

    it('returns explicit error when confirm dialog fails', async () => {
      const result = await executeToggleBedModeController({
        bedId: 'R1',
        isCunaMode: false,
        hasCompanion: true,
        actions: { updatePatient: vi.fn() },
        dialogs: {
          confirm: vi.fn().mockRejectedValue(new Error('dialog failed')),
        },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONFIRMATION_FAILED');
      }
    });

    it('alerts and returns domain error when companion crib is forbidden', async () => {
      const alert = vi.fn().mockResolvedValue(undefined);
      const result = await executeToggleCompanionCribController({
        bedId: 'R1',
        isCunaMode: true,
        hasCompanion: false,
        actions: { updatePatient: vi.fn() },
        dialogs: { alert },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('COMPANION_NOT_ALLOWED_IN_CUNA');
      }
      expect(alert).toHaveBeenCalledWith(
        expect.stringContaining('configuración neonatal heredada'),
        'Acción no permitida'
      );
    });

    it('returns explicit error when alert cannot be shown', async () => {
      const result = await executeToggleCompanionCribController({
        bedId: 'R1',
        isCunaMode: true,
        hasCompanion: false,
        actions: { updatePatient: vi.fn() },
        dialogs: {
          alert: vi.fn().mockRejectedValue(new Error('alert failed')),
        },
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('ALERT_FAILED');
      }
    });

    it('updates companion crib when command is valid', async () => {
      const updatePatient = vi.fn();
      const result = await executeToggleCompanionCribController({
        bedId: 'R1',
        isCunaMode: false,
        hasCompanion: true,
        actions: { updatePatient },
        dialogs: { alert: vi.fn() },
      });

      expect(result).toEqual({
        ok: true,
        value: {
          outcome: 'updated',
          nextValue: false,
        },
      });
      expect(updatePatient).toHaveBeenCalledWith('R1', 'hasCompanionCrib', false);
    });

    it('clears a persisted companion crib mark in Cuna mode', async () => {
      const updatePatient = vi.fn();
      const result = await executeToggleCompanionCribController({
        bedId: 'R1',
        isCunaMode: true,
        hasCompanion: true,
        actions: { updatePatient },
        dialogs: { alert: vi.fn() },
      });

      expect(result).toEqual({
        ok: true,
        value: {
          outcome: 'updated',
          nextValue: false,
        },
      });
      expect(updatePatient).toHaveBeenCalledWith('R1', 'hasCompanionCrib', false);
    });

    it('toggles clinical crib with explicit create/remove action', () => {
      const updateClinicalCrib = vi.fn();

      const createResult = executeToggleClinicalCribController({
        bedId: 'R1',
        hasClinicalCrib: false,
        actions: { updateClinicalCrib },
      });
      expect(createResult).toEqual({ action: 'create' });
      expect(updateClinicalCrib).toHaveBeenCalledWith('R1', 'create');

      const removeResult = executeToggleClinicalCribController({
        bedId: 'R1',
        hasClinicalCrib: true,
        actions: { updateClinicalCrib },
      });
      expect(removeResult).toEqual({ action: 'remove' });
      expect(updateClinicalCrib).toHaveBeenCalledWith('R1', 'remove');
    });
  });
});

describe('patientRowBindingsController', () => {
  const createInputHandlers = (): PatientRowRuntime['handlers'] => ({
    mainInputChangeHandlers: {
      text: vi.fn(() => vi.fn()),
      textValue: vi.fn(() => vi.fn()),
      check: vi.fn(() => vi.fn()),
      devices: vi.fn(),
      deviceDetails: vi.fn(),
      deviceHistory: vi.fn(),
      toggleDocType: vi.fn(),
      deliveryRoute: vi.fn(),
      multiple: vi.fn(),
    },
    cribInputChangeHandlers: {
      text: vi.fn(() => vi.fn()),
      textValue: vi.fn(() => vi.fn()),
      check: vi.fn(() => vi.fn()),
      devices: vi.fn(),
      deviceDetails: vi.fn(),
      deviceHistory: vi.fn(),
      multiple: vi.fn(),
    },
  });

  const createRuntime = (overrides: Partial<PatientRowRuntime> = {}): PatientRowRuntime => ({
    bedTypeToggles: {
      onToggleBedType: vi.fn(),
      onUpdateClinicalCrib: vi.fn(),
    },
    rowState: {
      isBlocked: false,
      isEmpty: false,
      hasCompanion: false,
      hasClinicalCrib: false,
      isCunaMode: false,
    },
    uiState: {
      showDemographics: false,
      showClinicalDocuments: false,
      showExamRequest: false,
      showImagingRequest: false,
      showHistory: false,
      openDemographics: vi.fn(),
      closeDemographics: vi.fn(),
      openClinicalDocuments: vi.fn(),
      closeClinicalDocuments: vi.fn(),
      openExamRequest: vi.fn(),
      closeExamRequest: vi.fn(),
      openImagingRequest: vi.fn(),
      closeImagingRequest: vi.fn(),
      openHistory: vi.fn(),
      closeHistory: vi.fn(),
    },
    handlers: createInputHandlers(),
    modalSavers: {
      onSaveDemographics: vi.fn(),
      onSaveCribDemographics: vi.fn(),
      onRevertEmptyDemographics: vi.fn(),
    },
    bedConfigActions: {
      toggleBedMode: vi.fn(),
      toggleCompanionCrib: vi.fn(),
      toggleClinicalCrib: vi.fn(),
      removeClinicalCrib: vi.fn(),
    },
    handleAction: vi.fn(),
    ...overrides,
  });

  describe('patientRowBindingsController', () => {
    it('builds main/sub/modal bindings from runtime contract', () => {
      const bed = { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false };
      const data = DataFactory.createMockPatient('R1');
      const runtime = createRuntime({
        uiState: {
          ...createRuntime().uiState,
          showExamRequest: true,
        },
      });

      const result = buildPatientRowBindings({
        bed,
        bedType: BedType.MEDIA,
        data,
        currentDateString: '2026-02-15',
        readOnly: false,
        actionMenuAlign: 'top',
        isSubRow: false,
        role: 'doctor_urgency',
        indicators: {
          hasClinicalDocument: true,
          isNewAdmission: true,
        },
        runtime,
      });

      expect(result.mainRowProps.bed).toBe(bed);
      expect(result.mainRowProps.data).toBe(data);
      expect(result.mainRowProps.onAction).toBe(runtime.handleAction);
      expect(result.mainRowProps.indicators.hasClinicalDocument).toBe(true);
      expect(result.mainRowProps.indicators.isNewAdmission).toBe(true);
      expect(result.mainRowProps.onOpenClinicalDocuments).toBe(
        runtime.uiState.openClinicalDocuments
      );
      expect(result.subRowProps.onOpenDemographics).toBe(runtime.uiState.openDemographics);
      expect(result.modalsProps.bedId).toBe('R1');
      expect(result.modalsProps.onSaveDemographics).toBe(runtime.modalSavers.onSaveDemographics);
      expect(result.modalsProps.showClinicalDocuments).toBe(false);
      expect(result.modalsProps.canOpenClinicalDocuments).toBe(true);
      expect(result.modalsProps.canOpenExamRequest).toBe(true);
      expect(result.modalsProps.canOpenImagingRequest).toBe(true);
      expect(result.modalsProps.canOpenHistory).toBe(true);
    });

    it.each([
      {
        role: 'viewer',
        accessProfile: 'default',
        blocked: false,
        documents: false,
        history: true,
        arbitraryDate: false,
      },
      {
        role: 'doctor_specialist',
        accessProfile: 'specialist',
        blocked: false,
        documents: true,
        history: false,
        arbitraryDate: false,
      },
      {
        role: 'admin',
        accessProfile: 'default',
        blocked: true,
        documents: false,
        history: true,
        arbitraryDate: true,
      },
    ] as const)(
      'uses the same permissions for row actions and open dialogs ($role, blocked=$blocked)',
      ({ role, accessProfile, blocked, documents, history, arbitraryDate }) => {
        const bed = { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false };
        const runtime = createRuntime();
        const { mainRowProps, modalsProps } = buildPatientRowBindings({
          bed,
          bedType: bed.type,
          data: DataFactory.createMockPatient(bed.id),
          currentDateString: '2026-02-15',
          readOnly: false,
          actionMenuAlign: 'top',
          isSubRow: false,
          role,
          accessProfile,
          indicators: { hasClinicalDocument: true, isNewAdmission: true },
          runtime: {
            ...runtime,
            rowState: { ...runtime.rowState, isBlocked: blocked, hasCompanion: true },
            uiState: { ...runtime.uiState, showHistory: true, showClinicalDocuments: true },
          },
        });

        const actions = {
          canOpenClinicalDocuments: documents,
          canOpenHistory: history,
          canOpenExamRequest: true,
          canOpenImagingRequest: true,
        };
        expect(mainRowProps.mainRowViewState.rowActionsAvailability).toMatchObject(actions);
        expect(modalsProps).toMatchObject({
          ...actions,
          showClinicalDocuments: true,
          showHistory: true,
          canUseArbitraryAdmissionDate: arbitraryDate,
        });
        expect(mainRowProps.indicators).toEqual({
          hasClinicalDocument: documents,
          isNewAdmission: true,
        });
        expect(mainRowProps.isBlocked).toBe(blocked);
        expect(mainRowProps.hasCompanion).toBe(true);
      }
    );

    it('leaves indicators off and patient actions unavailable for an empty bed', () => {
      const bed = { id: 'R1', name: 'R1', type: BedType.MEDIA, isCuna: false };
      const runtime = createRuntime();
      const { mainRowProps, modalsProps } = buildPatientRowBindings({
        bed,
        bedType: bed.type,
        data: DataFactory.createMockPatient(bed.id, { patientName: '', rut: '' }),
        currentDateString: '2026-02-15',
        readOnly: false,
        actionMenuAlign: 'top',
        isSubRow: false,
        role: 'admin',
        runtime: { ...runtime, rowState: { ...runtime.rowState, isEmpty: true } },
      });

      expect(mainRowProps.indicators).toEqual({
        hasClinicalDocument: false,
        isNewAdmission: false,
      });
      expect(modalsProps).toMatchObject({
        canOpenClinicalDocuments: false,
        canOpenExamRequest: false,
        canOpenImagingRequest: false,
        canOpenHistory: false,
      });
    });
  });
});

describe('patientRowCapabilitiesController', () => {
  describe('patientRowCapabilitiesController', () => {
    it('allows clinical document access only for clinical roles', () => {
      expect(
        resolvePatientRowCapabilities({
          role: 'doctor_urgency',
          patient: { patientName: 'Paciente', rut: '1-9' },
          isBlocked: false,
          isEmpty: false,
        })
      ).toMatchObject({
        canOpenClinicalDocuments: true,
        canShowClinicalDocumentIndicator: true,
        canOpenExamRequest: true,
        canOpenImagingRequest: true,
        canOpenHistory: true,
      });

      expect(
        resolvePatientRowCapabilities({
          role: 'viewer',
          patient: { patientName: 'Paciente', rut: '1-9' },
          isBlocked: false,
          isEmpty: false,
        })
      ).toMatchObject({
        canOpenClinicalDocuments: false,
        canShowClinicalDocumentIndicator: false,
        canOpenExamRequest: true,
        canOpenImagingRequest: true,
        canOpenHistory: true,
      });
    });

    it('suppresses clinical document capabilities for blocked or empty rows', () => {
      expect(
        resolvePatientRowCapabilities({
          role: 'admin',
          patient: { patientName: 'Paciente', rut: '1-9' },
          isBlocked: true,
          isEmpty: false,
        }).canOpenClinicalDocuments
      ).toBe(false);

      expect(
        resolvePatientRowCapabilities({
          role: 'admin',
          patient: { patientName: '', rut: '' },
          isBlocked: false,
          isEmpty: true,
        })
      ).toMatchObject({
        canOpenClinicalDocuments: false,
        canShowClinicalDocumentIndicator: false,
        canOpenExamRequest: false,
        canOpenImagingRequest: false,
        canOpenHistory: false,
      });
    });

    it('keeps specialist access aligned with restricted census behavior', () => {
      expect(
        resolvePatientRowCapabilities({
          role: 'doctor_specialist',
          patient: { patientName: 'Paciente', rut: '1-9' },
          isBlocked: false,
          isEmpty: false,
          accessProfile: 'specialist',
        })
      ).toMatchObject({
        canOpenClinicalDocuments: true,
        canShowClinicalDocumentIndicator: true,
        canOpenHistory: false,
      });
    });

    it('treats blank patient identity fields as missing capabilities input', () => {
      expect(
        resolvePatientRowCapabilities({
          role: 'doctor_urgency',
          patient: { patientName: '   ', rut: '   ' },
          isBlocked: false,
          isEmpty: false,
        })
      ).toMatchObject({
        canOpenClinicalDocuments: false,
        canOpenExamRequest: false,
        canOpenImagingRequest: false,
        canOpenHistory: false,
        canShowClinicalDocumentIndicator: false,
      });
    });
  });
});
