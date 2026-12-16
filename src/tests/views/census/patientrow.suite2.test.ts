import {
  buildSpecialtyRoundCandidates,
  hasPendingSpecialty,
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
  resolvePatientRowDemographicsBinding,
  resolvePatientRowModalMountState,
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
