import type { PatientRowRuntime } from '@/features/census/components/patient-row/patientRowContracts';
import {
  buildSpecialtyRoundCandidates,
  hasPendingSpecialty,
  isCurrentSpecialtyCandidate,
} from '@/features/census/components/specialty-round/specialtyRoundModel';
import {
  executeToggleBedModeController,
  executeToggleClinicalCribController,
  executeToggleCompanionCribController,
} from '@/features/census/controllers/patientBedConfigCardController';
import { buildPatientRowBindings } from '@/features/census/controllers/patientRowBindingsController';
import {
  buildOccupiedPatientRowIndicators,
  EMPTY_PATIENT_ROW_INDICATORS,
  resolveIsNewAdmissionForRecord,
  resolvePatientRowIndicators,
} from '@/features/census/controllers/patientRowIndicatorsController';
import {
  buildDeliveryRoutePatch,
  resolveNextDocumentType,
} from '@/features/census/controllers/patientRowInputController';
import {
  buildPatientMainRowViewState,
  derivePatientRowState,
  resolvePatientMainRowActionsAvailability,
  resolvePatientMainRowClassName,
  resolvePatientRowCapabilities,
  resolvePatientRowDemographicsBinding,
  resolvePatientRowModalMountState,
  shouldShowBedTypeToggle,
} from '@/features/census/controllers/patientRowMainViewController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { BedType } from '@/types/domain/beds';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('patientRowBedConfigRuntimeController', () => {
  describe('patientRowBedConfigController', () => {
    it('updates bed mode directly when no confirmation is needed', async () => {
      const updatePatient = vi.fn();
      const result = await executeToggleBedModeController({
        bedId: 'R1',
        isCunaMode: true,
        hasCompanion: false,
        updatePatient,
        confirm: vi.fn(),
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
        updatePatient,
        confirm,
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
        updatePatient,
        confirm: vi.fn().mockResolvedValue(false),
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
      const confirm = vi.fn().mockRejectedValue(new Error('failed'));
      const updatePatient = vi.fn();
      const result = await executeToggleBedModeController({
        bedId: 'R1',
        isCunaMode: false,
        hasCompanion: true,
        updatePatient,
        confirm,
      });

      expect(confirm).toHaveBeenCalledOnce();
      expect(updatePatient).not.toHaveBeenCalled();
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONFIRMATION_FAILED');
      }
    });

    it('alerts and returns domain error when companion crib is forbidden', async () => {
      const alert = vi.fn().mockResolvedValue(undefined);
      const updatePatient = vi.fn();
      const result = await executeToggleCompanionCribController({
        bedId: 'R1',
        isCunaMode: true,
        hasCompanion: false,
        updatePatient,
        alert,
      });

      expect(updatePatient).not.toHaveBeenCalled();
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
      const alert = vi.fn().mockRejectedValue(new Error('failed'));
      const updatePatient = vi.fn();
      const result = await executeToggleCompanionCribController({
        bedId: 'R1',
        isCunaMode: true,
        hasCompanion: false,
        updatePatient,
        alert,
      });

      expect(alert).toHaveBeenCalledOnce();
      expect(updatePatient).not.toHaveBeenCalled();
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('ALERT_FAILED');
      }
    });

    it.each([
      [false, false, true],
      [false, true, false],
      [true, true, false],
    ] as const)(
      'changes the companion flag in crib mode %s from %s to %s',
      async (isCunaMode, hasCompanion, nextValue) => {
        const updatePatient = vi.fn();
        const alert = vi.fn();
        const result = await executeToggleCompanionCribController({
          bedId: 'R1',
          isCunaMode,
          hasCompanion,
          updatePatient,
          alert,
        });
        expect(result).toEqual({ ok: true, value: { outcome: 'updated', nextValue } });
        expect(updatePatient).toHaveBeenCalledExactlyOnceWith('R1', 'hasCompanionCrib', nextValue);
        expect(alert).not.toHaveBeenCalled();
      }
    );

    it('toggles clinical crib with explicit create/remove action', () => {
      const updateClinicalCrib = vi.fn();

      const createResult = executeToggleClinicalCribController({
        bedId: 'R1',
        hasClinicalCrib: false,
        updateClinicalCrib,
      });
      expect(createResult).toEqual({ action: 'create' });
      expect(updateClinicalCrib).toHaveBeenCalledWith('R1', 'create');

      const removeResult = executeToggleClinicalCribController({
        bedId: 'R1',
        hasClinicalCrib: true,
        updateClinicalCrib,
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
    expect(result.mainRowProps.onOpenClinicalDocuments).toBe(runtime.uiState.openClinicalDocuments);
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

describe('patientRowIndicatorsController', () => {
  it('filters the clinical-document dot through row capabilities', () => {
    expect(
      resolvePatientRowIndicators({
        indicators: {
          hasClinicalDocument: true,
          isNewAdmission: true,
        },
        canShowClinicalDocumentIndicator: false,
      })
    ).toEqual({
      hasClinicalDocument: false,
      isNewAdmission: true,
    });
  });

  it('returns the shared empty state for sub rows', () => {
    expect(
      buildOccupiedPatientRowIndicators({
        isSubRow: true,
        currentDateString: '2026-03-10',
        firstSeenDate: '2026-03-10',
        admissionDate: '2026-03-10',
        admissionTime: '14:00',
        hasClinicalDocument: true,
      })
    ).toBe(EMPTY_PATIENT_ROW_INDICATORS);
  });

  it('marks a madrugada admission on its clinical day and on its calendar day', () => {
    expect(
      buildOccupiedPatientRowIndicators({
        isSubRow: false,
        currentDateString: '2026-03-10',
        firstSeenDate: '2026-03-10',
        admissionDate: '2026-03-11',
        admissionTime: '02:00',
        hasClinicalDocument: true,
      })
    ).toEqual({
      hasClinicalDocument: true,
      isNewAdmission: true,
    });

    expect(
      buildOccupiedPatientRowIndicators({
        isSubRow: false,
        currentDateString: '2026-03-11',
        firstSeenDate: '2026-03-10',
        admissionDate: '2026-03-11',
        admissionTime: '02:00',
        hasClinicalDocument: true,
      })
    ).toEqual({
      hasClinicalDocument: true,
      isNewAdmission: true,
    });

    expect(
      buildOccupiedPatientRowIndicators({
        isSubRow: false,
        currentDateString: '2026-03-12',
        firstSeenDate: '2026-03-10',
        admissionDate: '2026-03-11',
        admissionTime: '02:00',
        hasClinicalDocument: true,
      })
    ).toEqual({
      hasClinicalDocument: true,
      isNewAdmission: false,
    });
  });

  it('prefers firstSeenDate over a mistyped admissionDate when deciding new admission state', () => {
    expect(
      buildOccupiedPatientRowIndicators({
        isSubRow: false,
        currentDateString: '2026-03-10',
        firstSeenDate: '2026-03-10',
        admissionDate: '2026-03-11',
        admissionTime: '10:00',
        hasClinicalDocument: false,
      })
    ).toEqual({
      hasClinicalDocument: false,
      isNewAdmission: true,
    });
  });

  it('applies clinical day boundaries when evaluating new admissions directly', () => {
    const recordDate = '2026-03-05';
    expect(
      resolveIsNewAdmissionForRecord({
        recordDate,
        admissionDate: '2026-03-05',
        admissionTime: '21:10',
      })
    ).toBe(true);
    expect(
      resolveIsNewAdmissionForRecord({
        recordDate,
        admissionDate: '2026-03-06',
        admissionTime: '07:15',
      })
    ).toBe(true);
    expect(resolveIsNewAdmissionForRecord({ recordDate, admissionDate: '2026-03-06' })).toBe(false);
    expect(
      resolveIsNewAdmissionForRecord({ recordDate: '2026-03-06', admissionDate: '2026-03-06' })
    ).toBe(true);
    expect(
      resolveIsNewAdmissionForRecord({
        recordDate,
        admissionDate: '2026-03-06',
        admissionTime: '08:00',
      })
    ).toBe(false);
    expect(
      resolveIsNewAdmissionForRecord({
        recordDate,
        admissionDate: '2026-03-04',
        admissionTime: '23:00',
      })
    ).toBe(false);
    expect(
      resolveIsNewAdmissionForRecord({
        recordDate,
        admissionDate: '2026-03-07',
        admissionTime: '01:00',
      })
    ).toBe(false);
    expect(
      resolveIsNewAdmissionForRecord({
        recordDate,
        firstSeenDate: '2026-03-04',
        admissionDate: '2026-03-05',
        admissionTime: '10:15',
      })
    ).toBe(true);
  });
});

describe('patientRowInputController', () => {
  it('toggles RUT to Pasaporte and Pasaporte to RUT', () => {
    expect(resolveNextDocumentType('RUT')).toBe('Pasaporte');
    expect(resolveNextDocumentType('Pasaporte')).toBe('RUT');
  });

  it('defaults undefined document type to Pasaporte', () => {
    expect(resolveNextDocumentType(undefined)).toBe('Pasaporte');
  });

  it('builds deterministic delivery route patch', () => {
    expect(buildDeliveryRoutePatch('Vaginal', '2026-02-13', undefined)).toEqual({
      deliveryRoute: 'Vaginal',
      deliveryDate: '2026-02-13',
      deliveryCesareanLabor: undefined,
    });
    expect(buildDeliveryRoutePatch('Cesárea', '2026-02-13', 'Con TdP')).toEqual({
      deliveryRoute: 'Cesárea',
      deliveryDate: '2026-02-13',
      deliveryCesareanLabor: 'Con TdP',
    });
    expect(buildDeliveryRoutePatch(undefined, undefined, undefined)).toEqual({
      deliveryRoute: undefined,
      deliveryDate: undefined,
      deliveryCesareanLabor: undefined,
    });
  });
});

describe('patientRowMainViewController', () => {
  it('shows bed type toggle only for editable occupied R beds', () => {
    expect(
      shouldShowBedTypeToggle({
        bedId: 'R7',
        readOnly: false,
        isEmpty: false,
      })
    ).toBe(true);
  });

  it('hides bed type toggle when row is read-only', () => {
    expect(
      shouldShowBedTypeToggle({
        bedId: 'R7',
        readOnly: true,
        isEmpty: false,
      })
    ).toBe(false);
  });

  it('hides bed type toggle when bed is empty or non-regular', () => {
    expect(
      shouldShowBedTypeToggle({
        bedId: 'R7',
        readOnly: false,
        isEmpty: true,
      })
    ).toBe(false);

    expect(
      shouldShowBedTypeToggle({
        bedId: 'AUX-1',
        readOnly: false,
        isEmpty: false,
      })
    ).toBe(false);
  });

  it('resolves row classes and action availability from patient state', () => {
    const rowClassName = resolvePatientMainRowClassName({
      bedId: 'R1',
      isBlocked: true,
      patientName: '',
    });
    expect(rowClassName).toContain('bg-slate-50/50');
    expect(rowClassName).toContain('animate-slide-fade-in');

    const upcRowClassName = resolvePatientMainRowClassName({
      bedId: 'R1',
      isBlocked: false,
      isUpc: true,
      patientName: 'Paciente UPC',
    });
    expect(upcRowClassName).toContain('bg-white');

    expect(
      resolvePatientMainRowActionsAvailability({
        canOpenClinicalDocuments: true,
        canOpenExamRequest: true,
        canOpenImagingRequest: true,
        canOpenHistory: true,
        canShowClinicalDocumentIndicator: true,
      })
    ).toEqual({
      canOpenClinicalDocuments: true,
      canOpenExamRequest: true,
      canOpenImagingRequest: true,
      canOpenHistory: true,
      canShowClinicalDocumentIndicator: true,
    });
    expect(
      resolvePatientMainRowActionsAvailability(
        resolvePatientRowCapabilities({
          role: 'viewer',
          patient: { patientName: '', rut: '' },
          isBlocked: false,
          isEmpty: true,
        })
      )
    ).toEqual({
      canOpenClinicalDocuments: false,
      canOpenExamRequest: false,
      canOpenImagingRequest: false,
      canOpenHistory: false,
      canShowClinicalDocumentIndicator: false,
    });
  });

  it('builds consolidated view state for main row', () => {
    const viewState = buildPatientMainRowViewState({
      bedId: 'R1',
      readOnly: false,
      isEmpty: false,
      isBlocked: true,
      capabilities: resolvePatientRowCapabilities({
        role: 'doctor_urgency',
        patient: { patientName: 'Paciente', rut: '' },
        isBlocked: true,
        isEmpty: false,
      }),
      patientName: 'Paciente',
    });

    expect(viewState.canToggleBedType).toBe(true);
    expect(viewState.rowActionsAvailability.canOpenExamRequest).toBe(true);
    expect(viewState.rowActionsAvailability.canOpenImagingRequest).toBe(true);
    expect(viewState.rowActionsAvailability.canOpenHistory).toBe(false);
    expect(viewState.showBlockedContent).toBe(true);
  });
});

describe('patientRowModalRenderController', () => {
  const flags = {
    showDemographics: false,
    showClinicalDocuments: false,
    canOpenClinicalDocuments: false,
    showExamRequest: false,
    canOpenExamRequest: false,
    showImagingRequest: false,
    canOpenImagingRequest: false,
    showHistory: false,
    canOpenHistory: false,
  };

  it('does not mount a closed row or unauthorized requests', () => {
    expect(resolvePatientRowModalMountState(flags)).toBeNull();
    expect(
      resolvePatientRowModalMountState({
        ...flags,
        showClinicalDocuments: true,
        showExamRequest: true,
        showImagingRequest: true,
        showHistory: true,
      })
    ).toBeNull();
  });

  it.each([
    ['showClinicalDocuments', 'canOpenClinicalDocuments', 'documents'],
    ['showExamRequest', 'canOpenExamRequest', 'exams'],
    ['showImagingRequest', 'canOpenImagingRequest', 'imaging'],
    ['showHistory', 'canOpenHistory', 'history'],
  ] as const)('requires both request and permission for %s', (request, permission, key) => {
    expect(resolvePatientRowModalMountState({ ...flags, [permission]: true })).toBeNull();
    expect(resolvePatientRowModalMountState({ ...flags, [request]: true })).toBeNull();
    expect(
      resolvePatientRowModalMountState({ ...flags, [request]: true, [permission]: true })
    ).toEqual({
      demographics: false,
      documents: false,
      exams: false,
      imaging: false,
      history: false,
      [key]: true,
    });
  });

  it.each([
    [false, 'Cama', 'R1', false],
    [false, 'Cuna', 'R1', true],
    [true, 'Cama', 'R1-cuna', true],
  ] as const)(
    'keeps the correct save handler and key during identity edits (subrow %s, %s)',
    (isSubRow, bedMode, targetBedId, isRnIdentityContext) => {
      const input = {
        bedId: 'R1',
        isSubRow,
        onSaveDemographics: vi.fn(),
        onSaveCribDemographics: vi.fn(),
      };
      const data = DataFactory.createMockPatient('R1', { bedMode, patientName: ' ', rut: '' });
      const binding = resolvePatientRowDemographicsBinding({ ...input, data });
      expect(binding).toMatchObject({
        targetBedId,
        isRnIdentityContext,
        onSave: isSubRow ? input.onSaveCribDemographics : input.onSaveDemographics,
      });
      expect(binding.key).toContain('demographics-' + targetBedId + '-open');
      expect(
        resolvePatientRowDemographicsBinding({
          ...input,
          data: { ...data, patientName: 'Caso', rut: '1-9' },
        }).key
      ).toBe(binding.key);
    }
  );
});

describe('patientRowStateController', () => {
  it('derives default-safe state when data is missing', () => {
    expect(derivePatientRowState(undefined)).toEqual({
      isCunaMode: false,
      hasCompanion: false,
      hasClinicalCrib: false,
      isBlocked: false,
      isEmpty: true,
    });
  });

  it('derives row flags from patient data', () => {
    const data = {
      patientName: 'RN 1',
      bedMode: 'Cuna',
      hasCompanionCrib: true,
      clinicalCrib: { bedMode: 'Cuna' },
      isBlocked: true,
    } as PatientData;

    expect(derivePatientRowState(data)).toEqual({
      isCunaMode: true,
      hasCompanion: true,
      hasClinicalCrib: true,
      isBlocked: true,
      isEmpty: false,
    });
  });

  it('keeps whitespace-only activation placeholders as empty rows until identity is real', () => {
    const data = {
      patientName: ' ',
      rut: '',
      isBlocked: false,
    } as PatientData;

    expect(derivePatientRowState(data)).toEqual({
      isCunaMode: false,
      hasCompanion: false,
      hasClinicalCrib: false,
      isBlocked: false,
      isEmpty: true,
    });
  });

  it('treats rows with a persisted rut as non-empty even before the name arrives', () => {
    const data = {
      patientName: '',
      rut: '11.111.111-1',
      isBlocked: false,
    } as PatientData;

    expect(derivePatientRowState(data).isEmpty).toBe(false);
  });
});

describe('specialtyRoundModel', () => {
  const patient = (fields: Partial<PatientData>): PatientData =>
    ({
      bedId: 'R1',
      patientName: 'Paciente sintético',
      specialty: '',
      ...fields,
    }) as PatientData;

  describe('census-wide specialty round', () => {
    it('includes pending bed and crib independently, never empty or already assigned patients', () => {
      const beds = {
        R1: patient({
          clinicalEpisodeId: 'episode-bed',
          cie10Code: ' m86.2 ',
          clinicalCrib: patient({
            bedId: 'R1',
            patientName: 'RN sintético',
            clinicalEpisodeId: 'episode-crib',
            cie10Code: 'A09.0',
          }),
        }),
        R2: patient({ bedId: 'R2', patientName: 'Paciente asignado', specialty: 'Med Interna' }),
        R3: patient({ bedId: 'R3', patientName: '' }),
      };
      const candidates = buildSpecialtyRoundCandidates(beds, '2026-09-24');
      expect(
        candidates.map(candidate => [
          candidate.key,
          candidate.cie10Code,
          candidate.scope?.episodeId,
        ])
      ).toEqual([
        ['R1:bed', 'M86.2', 'episode-bed'],
        ['R1:clinicalCrib', 'A09.0', 'episode-crib'],
      ]);
      expect(candidates[1].scope?.target).toBe('clinicalCrib');
    });

    it('checks eligibility without building the round or visiting beds after the first match', () => {
      const bed = patient({ specialty: 'Cirugía', clinicalCrib: patient({}) });
      const later = patient({});
      const read = vi.fn(() => 'Test');
      Object.defineProperty(later, 'patientName', { get: read });
      expect(hasPendingSpecialty({ R1: bed, R2: later })).toBe(true);
      expect(read).not.toHaveBeenCalled();
      expect(hasPendingSpecialty({ R1: { ...bed, isBlocked: true } })).toBe(false);
      expect(hasPendingSpecialty({ R1: { ...bed, clinicalCrib: undefined } })).toBe(false);
    });

    it('invalidates a proposal after episode, diagnosis, specialty or provenance changes', () => {
      const current = patient({ clinicalEpisodeId: 'episode-1', cie10Code: 'M86.2' });
      const candidate = buildSpecialtyRoundCandidates({ R1: current }, '2026-09-24')[0];
      expect(isCurrentSpecialtyCandidate({ R1: current }, candidate)).toBe(true);
      expect(
        isCurrentSpecialtyCandidate(
          { R1: { ...current, clinicalEpisodeId: 'episode-2' } },
          candidate
        )
      ).toBe(false);
      expect(
        isCurrentSpecialtyCandidate({ R1: { ...current, cie10Code: 'M86.3' } }, candidate)
      ).toBe(false);
      expect(
        isCurrentSpecialtyCandidate({ R1: { ...current, specialty: 'Cirugía' } }, candidate)
      ).toBe(false);
    });
  });
});
