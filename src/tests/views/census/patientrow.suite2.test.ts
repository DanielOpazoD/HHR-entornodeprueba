import {
  buildSpecialtyRoundCandidates,
  isCurrentSpecialtyCandidate,
} from '@/features/census/components/specialty-round/specialtyRoundModel';
import { resolvePatientRowCapabilities } from '@/features/census/controllers/patientRowCapabilitiesController';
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
  resolvePatientMainRowActionsAvailability,
  resolvePatientMainRowClassName,
  shouldShowBedTypeToggle,
} from '@/features/census/controllers/patientRowMainViewController';
import {
  buildPatientRowModalRenderModel,
  resolvePatientRowDemographicsBinding,
  resolvePatientRowModalMountState,
  resolvePatientRowModalVisibilityState,
} from '@/features/census/controllers/patientRowModalRenderController';
import { derivePatientRowState } from '@/features/census/controllers/patientRowStateController';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { PatientData } from '@/types/domain/patient';
import { describe, expect, it, vi } from 'vitest';

describe('patientRowIndicatorsController', () => {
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
      expect(resolveIsNewAdmissionForRecord({ recordDate, admissionDate: '2026-03-06' })).toBe(
        false
      );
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
});

describe('patientRowInputController', () => {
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
});

describe('patientRowMainViewController', () => {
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
});

describe('patientRowModalRenderController', () => {
  describe('patientRowModalRenderController', () => {
    it('builds demographics and visibility state from modal props', () => {
      const onSaveDemographics = vi.fn();
      const onSaveCribDemographics = vi.fn();

      const result = buildPatientRowModalRenderModel({
        bedId: 'R1',
        data: DataFactory.createMockPatient('R1', {
          patientName: 'RN principal',
          rut: '',
          bedMode: 'Cuna',
        }),
        isSubRow: false,
        showDemographics: true,
        showClinicalDocuments: false,
        canOpenClinicalDocuments: false,
        showExamRequest: false,
        canOpenExamRequest: true,
        showImagingRequest: false,
        canOpenImagingRequest: true,
        showHistory: false,
        canOpenHistory: true,
        onSaveDemographics,
        onSaveCribDemographics,
      });

      expect(result.visibilityState.shouldRenderDemographics).toBe(true);
      expect(result.demographicsBinding.targetBedId).toBe('R1');
      expect(result.demographicsBinding.isRnIdentityContext).toBe(true);
      expect(result.historyPatientRut).toBe('');
      expect(result.historyPatientName).toBe('RN principal');
      expect(result.demographicsKey).toContain('demographics-R1-open');
      expect(result.shouldRenderAnyModal).toBe(true);
    });

    it('keeps the demographics modal key stable across transient identity changes in the same bed', () => {
      const onSaveDemographics = vi.fn();
      const onSaveCribDemographics = vi.fn();

      const baseInput = {
        bedId: 'R1',
        isSubRow: false,
        showDemographics: true,
        showClinicalDocuments: false,
        canOpenClinicalDocuments: false,
        showExamRequest: false,
        canOpenExamRequest: true,
        showImagingRequest: false,
        canOpenImagingRequest: true,
        showHistory: false,
        canOpenHistory: true,
        onSaveDemographics,
        onSaveCribDemographics,
      } as const;

      const first = buildPatientRowModalRenderModel({
        ...baseInput,
        data: DataFactory.createMockPatient('R1', {
          patientName: ' ',
          rut: '',
          identityStatus: 'official',
        }),
      });

      const second = buildPatientRowModalRenderModel({
        ...baseInput,
        data: DataFactory.createMockPatient('R1', {
          patientName: '',
          rut: '',
          identityStatus: 'official',
        }),
      });

      expect(first.demographicsKey).toBe(second.demographicsKey);
    });

    it('derives a mount state that stays false when every modal is unavailable', () => {
      const result = resolvePatientRowModalMountState({
        showDemographics: false,
        showClinicalDocuments: true,
        canOpenClinicalDocuments: false,
        showExamRequest: true,
        canOpenExamRequest: false,
        showImagingRequest: true,
        canOpenImagingRequest: false,
        showHistory: true,
        canOpenHistory: false,
      });

      expect(result.visibilityState).toEqual({
        shouldRenderDemographics: false,
        shouldRenderClinicalDocuments: false,
        shouldRenderExamRequest: false,
        shouldRenderImagingRequest: false,
        shouldRenderHistory: false,
      });
      expect(result.shouldRenderAnyModal).toBe(false);
    });

    it('targets main vs crib demographics bindings according to row context', () => {
      const onSaveDemographics = vi.fn();
      const onSaveCribDemographics = vi.fn();
      const patient = DataFactory.createMockPatient('R1', { bedMode: 'Cama' });

      const parent = resolvePatientRowDemographicsBinding({
        bedId: 'R1',
        isSubRow: false,
        data: patient,
        onSaveDemographics,
        onSaveCribDemographics,
      });
      expect(parent.targetBedId).toBe('R1');
      expect(parent.isRnIdentityContext).toBe(false);
      expect(parent.onSave).toBe(onSaveDemographics);

      const crib = resolvePatientRowDemographicsBinding({
        bedId: 'R1',
        isSubRow: true,
        data: patient,
        onSaveDemographics,
        onSaveCribDemographics,
      });
      expect(crib.targetBedId).toBe('R1-cuna');
      expect(crib.isRnIdentityContext).toBe(true);
      expect(crib.onSave).toBe(onSaveCribDemographics);
    });

    it('gates each clinical modal on both request flag and authorization capability', () => {
      expect(
        resolvePatientRowModalVisibilityState({
          showDemographics: true,
          showClinicalDocuments: true,
          canOpenClinicalDocuments: true,
          showExamRequest: true,
          canOpenExamRequest: true,
          showImagingRequest: true,
          canOpenImagingRequest: true,
          showHistory: true,
          canOpenHistory: true,
        })
      ).toEqual({
        shouldRenderDemographics: true,
        shouldRenderClinicalDocuments: true,
        shouldRenderExamRequest: true,
        shouldRenderImagingRequest: true,
        shouldRenderHistory: true,
      });

      expect(
        resolvePatientRowModalVisibilityState({
          showDemographics: false,
          showClinicalDocuments: false,
          canOpenClinicalDocuments: true,
          showExamRequest: false,
          canOpenExamRequest: true,
          showImagingRequest: false,
          canOpenImagingRequest: true,
          showHistory: false,
          canOpenHistory: true,
        })
      ).toEqual({
        shouldRenderDemographics: false,
        shouldRenderClinicalDocuments: false,
        shouldRenderExamRequest: false,
        shouldRenderImagingRequest: false,
        shouldRenderHistory: false,
      });
    });
  });
});

describe('patientRowStateController', () => {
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
