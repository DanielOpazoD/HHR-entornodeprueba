import { BEDS } from '@/constants/beds';
import {
  resolvePatientActionMenuPanelModel,
  resolvePatientActionMenuViewState,
} from '@/features/census/controllers/patientActionMenuController';
import {
  buildPatientBedConfigCardState,
  calculateBedOperationalDays,
  resolvePatientBedIndicators,
} from '@/features/census/controllers/patientBedConfigCardController';
import { buildPatientBedConfigSections } from '@/features/census/controllers/patientBedConfigSectionsController';
import { resolvePatientClinicalTopics } from '@/features/census/controllers/patientClinicalTopicsController';
import {
  buildPatientActionSectionBinding,
  buildPatientClinicalAccessBinding,
} from '@/features/census/controllers/patientRowActionSectionBindingsController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { Trash2 } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';

describe('patientActionMenuPanelController', () => {
  describe('patientActionMenuController', () => {
    it('maps view state and keeps provided utility actions', () => {
      const model = resolvePatientActionMenuPanelModel({
        viewState: {
          showDemographicsAction: true,
          showMenuTrigger: true,
          showHistoryAction: true,
          showUtilityActions: true,
          showClinicalSection: true,
          showBuiltInClinicalActions: true,
          showClinicalDocumentsAction: true,
          showExamRequestAction: false,
          showImagingRequestAction: true,
        },
        utilityActions: [
          {
            action: 'clear',
            label: 'Limpiar',
            title: 'Borrar datos',
            icon: Trash2,
            iconClassName: 'x',
            visibleWhenBlocked: true,
          },
        ],
        showCmaAction: true,
      });

      expect(model.showHistoryAction).toBe(true);
      expect(model.showUtilityActions).toBe(true);
      expect(model.utilityActions.map(action => action.action)).toEqual(['clear']);
      expect(model.clinicalActions.map(action => action.action)).toEqual([
        'discharge',
        'transfer',
        'cma',
      ]);
    });

    it('hides CMA action when the binding marks it as not applicable', () => {
      const model = resolvePatientActionMenuPanelModel({
        viewState: {
          showDemographicsAction: true,
          showMenuTrigger: true,
          showHistoryAction: true,
          showUtilityActions: true,
          showClinicalSection: true,
          showBuiltInClinicalActions: true,
          showClinicalDocumentsAction: true,
          showExamRequestAction: true,
          showImagingRequestAction: true,
        },
        utilityActions: [],
        showCmaAction: false,
      });

      expect(model.clinicalActions.map(action => action.action)).toEqual(['discharge', 'transfer']);
    });

    it('removes built-in clinical actions for specialist census access', () => {
      const model = resolvePatientActionMenuPanelModel({
        viewState: {
          showDemographicsAction: false,
          showMenuTrigger: true,
          showHistoryAction: false,
          showUtilityActions: false,
          showClinicalSection: true,
          showBuiltInClinicalActions: false,
          showClinicalDocumentsAction: true,
          showExamRequestAction: true,
          showImagingRequestAction: true,
        },
        utilityActions: [],
        showCmaAction: true,
      });

      expect(model.clinicalActions).toEqual([]);
    });

    it('does not expose built-in clinical actions outside the allowed subset', () => {
      const model = resolvePatientActionMenuPanelModel({
        viewState: {
          showDemographicsAction: true,
          showMenuTrigger: true,
          showHistoryAction: true,
          showUtilityActions: true,
          showClinicalSection: true,
          showBuiltInClinicalActions: true,
          showClinicalDocumentsAction: false,
          showExamRequestAction: false,
          showImagingRequestAction: false,
        },
        utilityActions: [],
        allowedActions: ['clear'],
      });

      expect(model.clinicalActions).toEqual([]);
    });
  });
});

describe('patientActionMenuViewController', () => {
  describe('patientActionMenuController', () => {
    it('shows all interactive actions for editable, unblocked rows', () => {
      const view = resolvePatientActionMenuViewState({
        isBlocked: false,
        readOnly: false,
        accessProfile: 'default',
        hasHistoryAction: true,
        hasClinicalDocumentsAction: true,
        hasExamRequestAction: true,
        hasImagingRequestAction: true,
      });

      expect(view).toEqual({
        showDemographicsAction: true,
        showMenuTrigger: true,
        showHistoryAction: true,
        showUtilityActions: true,
        showClinicalSection: true,
        showBuiltInClinicalActions: true,
        showClinicalDocumentsAction: true,
        showExamRequestAction: true,
        showImagingRequestAction: true,
      });
    });

    it('hides clinical exam-request action when bed is blocked', () => {
      const view = resolvePatientActionMenuViewState({
        isBlocked: true,
        readOnly: false,
        accessProfile: 'default',
        hasHistoryAction: true,
        hasClinicalDocumentsAction: true,
        hasExamRequestAction: true,
        hasImagingRequestAction: true,
      });

      expect(view.showDemographicsAction).toBe(false);
      expect(view.showMenuTrigger).toBe(true);
      expect(view.showHistoryAction).toBe(true);
      expect(view.showUtilityActions).toBe(true);
      expect(view.showClinicalSection).toBe(false);
      expect(view.showBuiltInClinicalActions).toBe(false);
      expect(view.showClinicalDocumentsAction).toBe(false);
      expect(view.showExamRequestAction).toBe(false);
      expect(view.showImagingRequestAction).toBe(false);
    });

    it('hides trigger and demographics in read-only mode', () => {
      const view = resolvePatientActionMenuViewState({
        isBlocked: false,
        readOnly: true,
        accessProfile: 'default',
        hasHistoryAction: false,
        hasClinicalDocumentsAction: true,
        hasExamRequestAction: true,
        hasImagingRequestAction: true,
      });

      expect(view.showDemographicsAction).toBe(false);
      expect(view.showMenuTrigger).toBe(false);
      expect(view.showHistoryAction).toBe(false);
      expect(view.showUtilityActions).toBe(false);
      expect(view.showClinicalSection).toBe(true);
      expect(view.showBuiltInClinicalActions).toBe(false);
      expect(view.showClinicalDocumentsAction).toBe(true);
      expect(view.showExamRequestAction).toBe(false);
      expect(view.showImagingRequestAction).toBe(false);
    });

    it('keeps read-only navigation actions visible during a freshness clinical lock', () => {
      const view = resolvePatientActionMenuViewState({
        isBlocked: false,
        readOnly: false,
        clinicalEditingDisabled: true,
        accessProfile: 'default',
        hasHistoryAction: true,
        hasClinicalDocumentsAction: true,
        hasExamRequestAction: true,
        hasImagingRequestAction: true,
      });

      expect(view).toMatchObject({
        showDemographicsAction: false,
        showMenuTrigger: true,
        showHistoryAction: true,
        showUtilityActions: false,
        showClinicalSection: true,
        showBuiltInClinicalActions: false,
        showClinicalDocumentsAction: true,
        showExamRequestAction: false,
        showImagingRequestAction: false,
      });
    });

    it('keeps only clinical documents, exam and imaging actions for specialist census access', () => {
      const view = resolvePatientActionMenuViewState({
        isBlocked: false,
        readOnly: true,
        accessProfile: 'specialist',
        hasPatientIdentity: true,
        hasHistoryAction: true,
        hasClinicalDocumentsAction: true,
        hasExamRequestAction: true,
        hasImagingRequestAction: true,
      });

      expect(view).toEqual({
        showDemographicsAction: true,
        showMenuTrigger: false,
        showHistoryAction: false,
        showUtilityActions: false,
        showClinicalSection: true,
        showBuiltInClinicalActions: false,
        showClinicalDocumentsAction: true,
        showExamRequestAction: true,
        showImagingRequestAction: true,
      });
    });

    it('hides the quick actions trigger when the row has neither patient name nor rut', () => {
      const view = resolvePatientActionMenuViewState({
        isBlocked: false,
        readOnly: false,
        accessProfile: 'default',
        hasPatientIdentity: false,
        hasHistoryAction: false,
        hasClinicalDocumentsAction: false,
        hasExamRequestAction: false,
        hasImagingRequestAction: false,
      });

      expect(view.showMenuTrigger).toBe(false);
    });
  });
});

describe('patientBedConfigCardController', () => {
  describe('patientBedConfigCardController', () => {
    it('builds derived view state for active non-blocked patient', () => {
      const result = buildPatientBedConfigCardState({
        admissionDate: '2026-02-10',
        currentDateString: '2026-02-15',
        patientName: 'Paciente',
        isBlocked: false,
        hasCompanion: true,
        hasClinicalCrib: false,
        isCunaMode: false,
        readOnly: false,
      });

      expect(result.daysHospitalized).toBe(5);
      expect(result.showDaysCounter).toBe(true);
      expect(result.showIndicators).toBe(true);
      expect(result.showMenu).toBe(true);
      expect(result.showClinicalCribToggle).toBe(true);
      expect(result.showClinicalCribActions).toBe(false);
      expect(result.showLegacyCompanionCleanup).toBe(true);
    });

    it('hides interactive blocks when row is blocked/readOnly', () => {
      const blocked = buildPatientBedConfigCardState({
        admissionDate: '2026-02-10',
        currentDateString: '2026-02-15',
        patientName: 'Paciente',
        isBlocked: true,
        hasCompanion: false,
        hasClinicalCrib: true,
        isCunaMode: true,
        readOnly: true,
      });

      expect(blocked.showDaysCounter).toBe(false);
      expect(blocked.showIndicators).toBe(false);
      expect(blocked.showMenu).toBe(false);
      expect(blocked.showClinicalCribToggle).toBe(false);
      expect(blocked.showClinicalCribActions).toBe(true);
      expect(blocked.showLegacyCompanionCleanup).toBe(false);
    });

    it('builds CUNA indicator badge when bed is in cuna mode', () => {
      const indicators = resolvePatientBedIndicators({
        isCunaMode: true,
        hasCompanion: true,
        hasClinicalCrib: true,
      });

      expect(indicators.map(item => item.key)).toEqual(['cuna']);
      expect(indicators.map(item => item.label)).toEqual(['CUNA']);
    });
  });
});

describe('patientBedConfigSectionsController', () => {
  const buildSections = (
    bedId: string,
    options: { isExtra: boolean; location: string; isCunaMode?: boolean }
  ) => {
    const bed = BEDS.find(candidate => candidate.id === bedId);
    if (!bed) throw new Error(`Unknown bed ${bedId}`);
    const onTextChange = vi.fn(() => vi.fn());

    const sections = buildPatientBedConfigSections({
      props: {
        bed: { ...bed, isExtra: options.isExtra },
        data: DataFactory.createMockPatient(bedId, { location: options.location }),
        currentDateString: '2026-03-05',
        isBlocked: false,
        hasCompanion: false,
        hasClinicalCrib: false,
        isCunaMode: options.isCunaMode ?? false,
        onToggleCompanion: vi.fn(),
        onToggleClinicalCrib: vi.fn(),
        onTextChange,
        onUpdateClinicalCrib: vi.fn(),
        readOnly: false,
      },
      viewState: {
        daysHospitalized: 1,
        indicators: [],
        showDaysCounter: true,
        showIndicators: false,
        showMenu: false,
        showClinicalCribToggle: false,
        showClinicalCribActions: false,
        showLegacyCompanionCleanup: false,
      },
      handlers: {
        handleToggleCompanion: vi.fn(),
        handleToggleClinicalCrib: vi.fn(),
        handleRemoveClinicalCrib: vi.fn(),
      },
    });

    return { sections, onTextChange };
  };

  describe('patientBedConfigSectionsController', () => {
    it('uses the same physical crib label for a standalone RN and an associated crib', () => {
      const { sections } = buildSections('R3', { isExtra: false, location: '', isCunaMode: true });
      expect(sections.display.bedName).toBe('C-R3');
      expect(sections.display.showCunaIcon).toBe(false);
    });
    it('builds display, menu and extra location bindings from bed config state', () => {
      const onTextChange = vi.fn(() => vi.fn());

      const sections = buildPatientBedConfigSections({
        props: {
          bed: { ...BEDS[0], isExtra: true },
          data: DataFactory.createMockPatient('R1', { location: 'Sala Norte' }),
          currentDateString: '2026-03-05',
          isBlocked: false,
          hasCompanion: true,
          hasClinicalCrib: true,
          isCunaMode: false,
          onToggleCompanion: vi.fn(),
          onToggleClinicalCrib: vi.fn(),
          onTextChange,
          onUpdateClinicalCrib: vi.fn(),
          readOnly: false,
          align: 'bottom',
        },
        viewState: {
          daysHospitalized: 3,
          indicators: [
            {
              key: 'crib',
              className: 'x',
              title: 'Cuna',
              label: 'C',
            },
          ],
          showDaysCounter: true,
          showIndicators: true,
          showMenu: true,
          showClinicalCribToggle: true,
          showClinicalCribActions: true,
          showLegacyCompanionCleanup: true,
        },
        handlers: {
          handleToggleCompanion: vi.fn(),
          handleToggleClinicalCrib: vi.fn(),
          handleRemoveClinicalCrib: vi.fn(),
        },
      });

      expect(sections.display.bedName).toBe(BEDS[0].name);
      expect(sections.display.daysHospitalized).toBe(3);
      expect(sections.menu.align).toBe('bottom');
      expect(sections.menu.showLegacyCompanionCleanup).toBe(true);
      expect(sections.extraLocation.shouldRender).toBe(true);
      expect(sections.extraLocation.value).toBe('Sala Norte');
      expect(onTextChange).toHaveBeenCalledWith('location');
    });

    it('keeps the manual location editor for regular extra beds', () => {
      const { sections } = buildSections('E1', { isExtra: true, location: 'UEA / B1' });

      expect(sections.extraLocation.shouldRender).toBe(true);
      expect(sections.extraLocation.value).toBe('UEA / B1');
    });

    it.each(['BOX1', 'BOX2', 'BOX3'])(
      'hides the manual location editor on the Rayen-managed box UEA bed %s',
      bedId => {
        const { sections } = buildSections(bedId, { isExtra: true, location: 'AMQI / B1UEA' });

        expect(sections.extraLocation.shouldRender).toBe(false);
      }
    );
  });
});

describe('patientBedConfigViewController', () => {
  describe('patientBedConfigViewController', () => {
    it('returns null when required dates are missing', () => {
      expect(
        calculateBedOperationalDays({ admissionDate: undefined, currentDate: '2026-02-15' })
      ).toBeNull();
      expect(
        calculateBedOperationalDays({ admissionDate: '2026-02-10', currentDate: undefined })
      ).toBeNull();
    });

    it('returns non-negative day difference', () => {
      expect(
        calculateBedOperationalDays({
          admissionDate: '2026-02-10',
          currentDate: '2026-02-15',
        })
      ).toBe(5);

      expect(
        calculateBedOperationalDays({
          admissionDate: '2026-02-16',
          currentDate: '2026-02-15',
        })
      ).toBe(0);
    });

    it('normalizes ISO datetime values before calculating elapsed days', () => {
      expect(
        calculateBedOperationalDays({
          admissionDate: '2026-02-10T23:59:00.000Z',
          currentDate: '2026-02-15T01:00:00.000Z',
        })
      ).toBe(5);
    });
  });
});

describe('patientClinicalAccessBinding', () => {
  const callbacks = () => ({
    onAction: vi.fn(),
    onOpenDemographics: vi.fn(),
    onOpenClinicalDocuments: vi.fn(),
    onOpenExamRequest: vi.fn(),
    onOpenImagingRequest: vi.fn(),
    onOpenHistory: vi.fn(),
  });

  const binding = ({
    readOnly = false,
    isBlocked = false,
    accessProfile = 'default' as 'default' | 'specialist',
    patientName = 'Paciente de prueba',
    rut = '12.345.678-5',
  } = {}) => {
    const handlers = callbacks();
    const action = buildPatientActionSectionBinding({
      isBlocked,
      readOnly,
      accessProfile,
      actionMenuAlign: 'top',
      data: DataFactory.createMockPatient('R1', {
        patientName,
        rut,
        clinicalEpisodeId: '141336',
      }),
      currentDateString: '2026-03-05',
      indicators: { hasClinicalDocument: true, isNewAdmission: false },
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
        showBlockedContent: isBlocked,
      },
      clinicalDocumentCount: 2,
      ...handlers,
    });
    return { handlers, access: buildPatientClinicalAccessBinding(action) };
  };

  describe('buildPatientClinicalAccessBinding', () => {
    it('offers requests and documents on an editable census', () => {
      const { handlers, access } = binding();

      expect(access).toMatchObject({
        censusDate: '2026-03-05',
        onRequestExams: handlers.onOpenExamRequest,
        onRequestImaging: handlers.onOpenImagingRequest,
        onViewClinicalDocuments: handlers.onOpenClinicalDocuments,
        clinicalDocumentCount: 2,
      });
    });

    it('keeps reading but drops requests on a read-only census', () => {
      const { handlers, access } = binding({ readOnly: true });

      expect(access?.patient.patientName).toBe('Paciente de prueba');
      expect(access?.onRequestExams).toBeUndefined();
      expect(access?.onRequestImaging).toBeUndefined();
      expect(access?.onViewClinicalDocuments).toBe(handlers.onOpenClinicalDocuments);
    });

    it('lets a specialist request on a read-only census, as the row menu does', () => {
      const { handlers, access } = binding({ readOnly: true, accessProfile: 'specialist' });

      expect(access?.onRequestExams).toBe(handlers.onOpenExamRequest);
      expect(access?.onRequestImaging).toBe(handlers.onOpenImagingRequest);
    });

    it('leaves the cell empty for a blocked bed or a bed without a patient', () => {
      expect(binding({ isBlocked: true }).access).toBeUndefined();
      expect(binding({ patientName: '', rut: '' }).access).toBeUndefined();
    });
  });
});

describe('patientClinicalTopicsController', () => {
  const patient = (overrides: Parameters<typeof DataFactory.createMockPatient>[1]) =>
    DataFactory.createMockPatient('R2', {
      patientName: 'Paciente de prueba',
      rut: '12.345.678-5',
      clinicalEpisodeId: '141336',
      ...overrides,
    });

  describe('resolvePatientClinicalTopics', () => {
    it('offers every topic to a synced patient with a valid RUT', () => {
      expect(resolvePatientClinicalTopics(patient({}))).toEqual({
        clinicalPanel: true,
        laboratory: true,
        imaging: true,
        clinicalExplorer: true,
      });
    });

    it('offers nothing without a patient or a name', () => {
      const none = {
        clinicalPanel: false,
        laboratory: false,
        imaging: false,
        clinicalExplorer: false,
      };
      expect(resolvePatientClinicalTopics(undefined)).toEqual(none);
      expect(resolvePatientClinicalTopics(patient({ patientName: '  ' }))).toEqual(none);
    });

    it('keeps imaging but not the episode topics before an Eloísa sync', () => {
      expect(resolvePatientClinicalTopics(patient({ clinicalEpisodeId: '' }))).toEqual({
        clinicalPanel: false,
        laboratory: false,
        imaging: true,
        clinicalExplorer: false,
      });
    });

    it('never searches Syslab or MMRAD with a passport', () => {
      expect(
        resolvePatientClinicalTopics(patient({ rut: 'AB123456', documentType: 'Pasaporte' }))
      ).toEqual({
        clinicalPanel: true,
        laboratory: false,
        imaging: false,
        clinicalExplorer: false,
      });
    });

    it('leaves MMRAD and the integrated view out for a RUT with a wrong check digit', () => {
      expect(resolvePatientClinicalTopics(patient({ rut: '12.345.678-4' }))).toEqual({
        clinicalPanel: true,
        laboratory: true,
        imaging: false,
        clinicalExplorer: false,
      });
    });

    it('treats a dash as no RUT', () => {
      expect(resolvePatientClinicalTopics(patient({ rut: '-' })).laboratory).toBe(false);
    });
  });
});
