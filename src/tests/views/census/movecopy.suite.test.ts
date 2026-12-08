import { BEDS } from '@/constants/beds';
import { CensusManager } from '@/domain/CensusManager';
import {
  addDaysToIsoDate,
  buildMoveCopyDateOptions,
  resolveMoveCopyBaseDate,
  resolveMoveCopyBedOptions,
  resolveMoveCopySourceBedName,
} from '@/features/census/components/movements/moveCopyModalController';
import { resolveNameInputState } from '@/features/census/components/patient-row/nameInputController';
import {
  CLINICAL_ACTIONS,
  getVisibleUtilityActions,
} from '@/features/census/components/patient-row/patientActionMenuConfig';
import {
  buildCmaClinicalDocumentsPatientSnapshot,
  buildDischargeClinicalDocumentsPatientSnapshot,
} from '@/features/census/controllers/movementClinicalDocumentsController';
import {
  buildPatientActionMenuInteractionHandlers,
  buildPatientActionMenuModel,
  resolvePatientActionMenuBinding,
  resolvePatientActionMenuCallbackAvailability,
  resolvePatientActionMenuDemographicsInteraction,
} from '@/features/census/controllers/patientActionMenuController';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it, vi } from 'vitest';

describe('moveCopyModalController', () => {
  describe('moveCopyModalController', () => {
    it('adds days against a domain base date and preserves month/year boundaries', () => {
      expect(addDaysToIsoDate('2026-03-01', -1)).toBe('2026-02-28');
      expect(addDaysToIsoDate('2026-12-31', 1)).toBe('2027-01-01');
    });

    it('builds ayer/hoy/manana options using the provided base date', () => {
      const options = buildMoveCopyDateOptions('2026-02-13');
      expect(options.map(option => option.isoDate)).toEqual([
        '2026-02-12',
        '2026-02-13',
        '2026-02-14',
      ]);
      expect(options.map(option => option.label)).toEqual(['Ayer', 'Hoy', 'Mañana']);
      expect(options.map(option => option.displayDate)).toEqual(['12-02', '13-02', '14-02']);
    });

    it('falls back to fallback date when current record date is invalid', () => {
      expect(resolveMoveCopyBaseDate('invalid-date', '2026-02-15')).toBe('2026-02-15');
      expect(resolveMoveCopyBaseDate('2026-02-31', '2026-02-15')).toBe('2026-02-15');
      expect(resolveMoveCopyBaseDate(' 2026-02-14 ', '2026-02-15')).toBe('2026-02-14');
      expect(resolveMoveCopyBaseDate(undefined, '2026-02-15')).toBe('2026-02-15');
      expect(resolveMoveCopyBaseDate('2026-02-14', '2026-02-15')).toBe('2026-02-14');
    });

    it('keeps input unchanged when addDays receives malformed iso date', () => {
      expect(addDaysToIsoDate('2026/02/14', 1)).toBe('2026/02/14');
      expect(addDaysToIsoDate('2026-02-31', -1)).toBe('2026-02-31');
    });

    it('resolves source bed name and builds bed options filtering source bed', () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-13', {
        activeExtraBeds: ['E1', 'CMA_R1', 'BOX1'],
      });

      expect(resolveMoveCopySourceBedName(BEDS, 'R1')).toBe('R1');
      expect(resolveMoveCopySourceBedName(BEDS, 'UNKNOWN')).toBe('');

      const options = resolveMoveCopyBedOptions({
        allBeds: BEDS,
        currentRecord,
        targetRecord: currentRecord,
        sourceBedId: 'R1',
        targetBedId: 'R2',
      });

      expect(options.some(option => option.id === 'R1')).toBe(false);
      expect(options.some(option => option.id === 'E1')).toBe(false);
      expect(options.map(option => option.id)).toEqual(expect.arrayContaining(['CMA_R1', 'BOX1']));
      expect(options.some(option => option.id === 'E2')).toBe(false);
      expect(options.find(option => option.id === 'R2')?.isSelected).toBe(true);
    });

    it('marks occupied beds as disabled and free beds as enabled', () => {
      const targetRecord = DataFactory.createMockDailyRecord('2026-02-14', {
        beds: {
          ...DataFactory.createMockDailyRecord('2026-02-14').beds,
          R3: DataFactory.createMockPatient('R3', { patientName: 'Paciente ocupado' }),
        },
      });
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-13');

      const options = resolveMoveCopyBedOptions({
        allBeds: BEDS,
        currentRecord,
        targetRecord,
        sourceBedId: 'R1',
        targetBedId: null,
      });

      expect(options.find(option => option.id === 'R3')).toMatchObject({
        isOccupied: true,
        isUnverified: false,
        isDisabled: true,
        statusLabel: 'Ocupada',
      });
      expect(options.find(option => option.id === 'R2')).toMatchObject({
        isOccupied: false,
        isUnverified: false,
        isDisabled: false,
        statusLabel: 'Libre',
      });
    });

    it('marks beds as Sin verificar instead of Libre when availability is unverified and targetRecord is null', () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-13');

      const options = resolveMoveCopyBedOptions({
        allBeds: BEDS,
        currentRecord,
        targetRecord: null,
        selectedDate: '2026-02-14',
        sourceBedId: 'R1',
        targetBedId: 'R2',
        availabilityUnverified: true,
      });

      expect(options.find(option => option.id === 'R2')).toMatchObject({
        isOccupied: false,
        isUnverified: true,
        isDisabled: false,
        isSelected: true,
        statusLabel: 'Sin verificar',
      });
      expect(options.every(option => option.statusLabel === 'Sin verificar')).toBe(true);
    });

    it('allows selecting source bed only when copying to a different date', () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-13');

      const sameDayOptions = resolveMoveCopyBedOptions({
        allBeds: BEDS,
        currentRecord,
        targetRecord: currentRecord,
        selectedDate: '2026-02-13',
        sourceBedId: 'R1',
        targetBedId: null,
      });
      expect(sameDayOptions.some(option => option.id === 'R1')).toBe(false);

      const futureOptions = resolveMoveCopyBedOptions({
        allBeds: BEDS,
        currentRecord,
        targetRecord: DataFactory.createMockDailyRecord('2026-02-14'),
        selectedDate: '2026-02-14',
        sourceBedId: 'R1',
        targetBedId: null,
      });
      expect(futureOptions.some(option => option.id === 'R1')).toBe(true);
      expect(futureOptions.find(option => option.id === 'R1')?.isDisabled).toBe(false);
    });

    it('marks blocked destination beds as Bloqueada and disables selecting them', () => {
      const currentRecord = DataFactory.createMockDailyRecord('2026-02-13');
      currentRecord.beds.R2 = DataFactory.createMockPatient('R2', {
        patientName: '',
        isBlocked: true,
        blockedReason: 'Mantención',
      });

      const options = resolveMoveCopyBedOptions({
        allBeds: BEDS,
        currentRecord,
        targetRecord: currentRecord,
        selectedDate: '2026-02-13',
        sourceBedId: 'R1',
        targetBedId: null,
      });

      expect(options.find(option => option.id === 'R2')).toMatchObject({
        isBlocked: true,
        isDisabled: true,
        statusLabel: 'Bloqueada',
      });

      currentRecord.beds.R1 = DataFactory.createMockPatient('R1', { patientName: 'Paciente Uno' });
      expect(
        CensusManager.validateMovement(
          { type: 'move', sourceBedId: 'R1', targetBedId: 'R2' },
          currentRecord
        )
      ).toEqual({
        isValid: false,
        error: 'La cama de destino está bloqueada.',
      });
    });
  });
});

describe('movementClinicalDocumentsController', () => {
  describe('movementClinicalDocumentsController', () => {
    it('builds discharge document context from the historical movement snapshot', () => {
      const snapshot = buildDischargeClinicalDocumentsPatientSnapshot(
        DataFactory.createMockDischarge({
          id: 'd-docs',
          bedId: 'R2',
          patientName: 'Current row label',
          rut: '22.222.222-2',
          clinicalEpisodeId: 'ep_discharge_case',
          originalData: DataFactory.createMockPatient('R2', {
            patientName: 'Historical Discharge Patient',
            rut: '22.222.222-2',
            clinicalEpisodeId: 'ep_stale_original',
            admissionDate: '2026-02-12',
            admissionTime: '08:15',
          }),
        }),
        '2026-02-14'
      );

      expect(snapshot.patientName).toBe('Historical Discharge Patient');
      expect(snapshot.rut).toBe('22.222.222-2');
      expect(snapshot.bedId).toBe('R2');
      expect(snapshot.admissionDate).toBe('2026-02-12');
      expect(snapshot.admissionTime).toBe('08:15');
      expect(snapshot.clinicalEpisodeId).toBe('ep_discharge_case');
    });

    it('builds CMA document context from the historical movement snapshot after bed reuse', () => {
      const snapshot = buildCmaClinicalDocumentsPatientSnapshot(
        DataFactory.createMockCMA({
          id: 'cma-docs',
          originalBedId: 'R3',
          patientName: 'Current CMA row label',
          rut: '33.333.333-3',
          clinicalEpisodeId: 'ep_cma_case',
          originalData: DataFactory.createMockPatient('R3', {
            patientName: 'Historical CMA Patient',
            rut: '33.333.333-3',
            clinicalEpisodeId: 'ep_old_original',
            admissionDate: '2026-04-28',
            admissionTime: '10:30',
          }),
        }),
        '2026-04-30'
      );

      expect(snapshot.patientName).toBe('Historical CMA Patient');
      expect(snapshot.rut).toBe('33.333.333-3');
      expect(snapshot.bedId).toBe('R3');
      expect(snapshot.admissionDate).toBe('2026-04-28');
      expect(snapshot.admissionTime).toBe('10:30');
      expect(snapshot.clinicalEpisodeId).toBe('ep_cma_case');
    });

    it('falls back to explicit movement fields for legacy records without originalData', () => {
      const snapshot = buildDischargeClinicalDocumentsPatientSnapshot(
        DataFactory.createMockDischarge({
          id: 'd-legacy',
          bedId: 'R4',
          bedName: 'Cama R4',
          patientName: 'Legacy Discharge',
          rut: '44.444.444-4',
          diagnosis: 'Diagnostico legacy',
          specialty: 'Cirugia',
          clinicalEpisodeId: 'ep_legacy_discharge',
          admissionDate: '2026-05-01',
          originalData: undefined,
        }),
        '2026-05-03'
      );

      expect(snapshot.patientName).toBe('Legacy Discharge');
      expect(snapshot.rut).toBe('44.444.444-4');
      expect(snapshot.bedId).toBe('R4');
      expect(snapshot.bedName).toBe('Cama R4');
      expect(snapshot.pathology).toBe('Diagnostico legacy');
      expect(snapshot.specialty).toBe('Cirugia');
      expect(snapshot.admissionDate).toBe('2026-05-01');
      expect(snapshot.clinicalEpisodeId).toBe('ep_legacy_discharge');
    });
  });
});

describe('nameInputController', () => {
  describe('nameInputController', () => {
    it.each(['rn', 'Rn', 'rN', 'RN'])(
      'displays %s as RN without rewriting stored identity',
      prefix => {
        const data = DataFactory.createMockPatient('R1', {
          patientName: `${prefix} de Madre`,
          firstName: '',
          lastName: '',
          secondLastName: '',
        });
        expect(resolveNameInputState({ data }).fullName).toBe('RN de Madre');
        expect(data.patientName).toBe(`${prefix} de Madre`);
      }
    );
    it('builds the full name from split identity fields when legacy name is empty', () => {
      const data = DataFactory.createMockPatient('R1', {
        patientName: '',
        firstName: 'Juan Carlos',
        lastName: 'Perez',
        secondLastName: 'Soto',
      });

      expect(resolveNameInputState({ data })).toEqual({
        fullName: 'Juan Carlos Perez Soto',
        displayName: 'Juan Carlos Perez Soto',
        canEditInlineName: false,
      });
    });

    it('prefers the legacy patient name when split fields are inconsistent', () => {
      const data = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Nuevo',
        firstName: 'Paciente',
        lastName: 'Antiguo',
        secondLastName: 'Persistente',
      });

      expect(resolveNameInputState({ data })).toEqual({
        fullName: 'Paciente Nuevo',
        displayName: 'Paciente Nuevo',
        canEditInlineName: false,
      });
    });

    it('keeps main-row names read-only', () => {
      const data = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Principal',
        identityStatus: 'official',
        rut: '12.345.678-9',
      });

      expect(resolveNameInputState({ data, isSubRow: false })).toEqual({
        fullName: 'Paciente Principal',
        displayName: 'Paciente Principal',
        canEditInlineName: false,
      });
    });

    it('keeps official clinical crib identities read-only', () => {
      const data = DataFactory.createMockPatient('R1-cuna', {
        patientName: 'Jose Tuki',
        firstName: 'Jose',
        lastName: 'Tuki',
        secondLastName: '',
        identityStatus: 'official',
        rut: '12.345.678-9',
      });

      expect(resolveNameInputState({ data, isSubRow: true })).toEqual({
        fullName: 'Jose Tuki',
        displayName: 'Jose Tuki',
        canEditInlineName: false,
      });
    });

    it('allows inline editing only for provisional clinical crib rows', () => {
      const data = DataFactory.createMockPatient('R1-cuna', {
        patientName: 'RN de Madre',
        identityStatus: 'provisional',
        rut: '',
      });

      expect(resolveNameInputState({ data, isSubRow: true })).toEqual({
        fullName: 'RN de Madre',
        displayName: 'RN de Madre',
        canEditInlineName: true,
      });
    });

    it('shows the first three given names but keeps the stored full name as the value', () => {
      const data = DataFactory.createMockPatient('R1', {
        patientName: 'Ana María de los Ángeles Valentina Rosa Elena de la Fuente Pakarati',
        firstName: 'Ana María de los Ángeles Valentina Rosa Elena',
        lastName: 'de la Fuente',
        secondLastName: 'Pakarati',
      });

      expect(resolveNameInputState({ data })).toEqual({
        fullName: 'Ana María de los Ángeles Valentina Rosa Elena de la Fuente Pakarati',
        displayName: 'Ana María de los Ángeles de la Fuente Pakarati',
        canEditInlineName: false,
      });
    });
  });
});

describe('patientActionMenuConfig', () => {
  describe('patientActionMenuConfig', () => {
    it('shows only safe utility actions when bed is blocked', () => {
      const actions = getVisibleUtilityActions(true).map(action => action.action);
      expect(actions).toEqual(['clear']);
    });

    it('shows full utility actions when bed is editable', () => {
      const actions = getVisibleUtilityActions(false).map(action => action.action);
      expect(actions).toEqual(['clear', 'copy', 'move']);
    });

    it('keeps clinical actions stable and ordered', () => {
      const actions = CLINICAL_ACTIONS.map(action => action.action);
      expect(actions).toEqual(['discharge', 'transfer', 'cma']);
    });
  });
});

describe('patientActionMenuController', () => {
  describe('patientActionMenuController', () => {
    it('derives callback availability from optional handlers', () => {
      expect(
        resolvePatientActionMenuCallbackAvailability({
          onViewHistory: vi.fn(),
          onViewClinicalDocuments: undefined,
          onViewExamRequest: vi.fn(),
          onViewImagingRequest: undefined,
        })
      ).toEqual({
        hasHistoryAction: true,
        hasClinicalDocumentsAction: false,
        hasExamRequestAction: true,
        hasImagingRequestAction: false,
      });
    });

    it('disables demographics opening for specialist access while preserving it for default access', () => {
      const onViewDemographics = vi.fn();

      expect(
        resolvePatientActionMenuDemographicsInteraction({
          accessProfile: 'specialist',
          onViewDemographics,
        })
      ).toBeUndefined();

      expect(
        resolvePatientActionMenuDemographicsInteraction({
          accessProfile: 'default',
          onViewDemographics,
        })
      ).toBe(onViewDemographics);
    });

    it('builds a full action-menu model from row state and callback availability', () => {
      const model = buildPatientActionMenuModel({
        align: 'bottom',
        isBlocked: true,
        readOnly: false,
        showCmaAction: false,
        indicators: {
          hasClinicalDocument: true,
          isNewAdmission: true,
        },
        callbackAvailability: {
          hasHistoryAction: true,
          hasClinicalDocumentsAction: true,
          hasExamRequestAction: true,
          hasImagingRequestAction: false,
        },
      });

      expect(model.binding.align).toBe('bottom');
      expect(model.binding.indicators).toEqual({
        hasClinicalDocument: true,
        isNewAdmission: true,
      });
      expect(model.binding.availability.showClinicalDocumentsAction).toBe(false);
      expect(model.utilityActions.map(action => action.action)).toEqual(['clear']);
    });

    it('hides utility actions for specialist access even when the row is editable', () => {
      const model = buildPatientActionMenuModel({
        isBlocked: false,
        readOnly: false,
        accessProfile: 'specialist',
        callbackAvailability: {
          hasHistoryAction: false,
          hasClinicalDocumentsAction: true,
          hasExamRequestAction: true,
          hasImagingRequestAction: true,
        },
      });

      expect(model.utilityActions).toEqual([]);
    });

    it('limits utility actions to the explicitly allowed subset', () => {
      const model = buildPatientActionMenuModel({
        isBlocked: false,
        readOnly: false,
        allowedActions: ['clear'],
        callbackAvailability: {
          hasHistoryAction: true,
          hasClinicalDocumentsAction: false,
          hasExamRequestAction: false,
          hasImagingRequestAction: false,
        },
      });

      expect(model.utilityActions.map(action => action.action)).toEqual(['clear']);
    });

    it('builds an explicit action menu binding with availability and indicators', () => {
      const binding = resolvePatientActionMenuBinding({
        align: 'bottom',
        isBlocked: false,
        readOnly: false,
        hasHistoryAction: true,
        hasClinicalDocumentsAction: true,
        hasExamRequestAction: true,
        hasImagingRequestAction: false,
        indicators: {
          hasClinicalDocument: true,
          isNewAdmission: true,
        },
      });

      expect(binding.align).toBe('bottom');
      expect(binding.showCmaAction).toBe(true);
      expect(binding.indicators).toEqual({
        hasClinicalDocument: true,
        isNewAdmission: true,
      });
      expect(binding.availability.showClinicalDocumentsAction).toBe(true);
      expect(binding.availability.showImagingRequestAction).toBe(false);
    });
  });
});

describe('patientActionMenuInteractionController', () => {
  describe('patientActionMenuController', () => {
    it('closes after action and after each clinical callback', () => {
      const close = vi.fn();
      const onAction = vi.fn();
      const onViewHistory = vi.fn();
      const onViewClinicalDocuments = vi.fn();
      const onViewExamRequest = vi.fn();
      const onViewImagingRequest = vi.fn();

      const handlers = buildPatientActionMenuInteractionHandlers({
        onAction,
        onViewHistory,
        onViewClinicalDocuments,
        onViewExamRequest,
        onViewImagingRequest,
        close,
      });

      handlers.handleAction('clear');
      handlers.handleViewHistory();
      handlers.handleViewClinicalDocuments();
      handlers.handleViewExamRequest();
      handlers.handleViewImagingRequest();

      expect(onAction).toHaveBeenCalledWith('clear');
      expect(onViewHistory).toHaveBeenCalled();
      expect(onViewClinicalDocuments).toHaveBeenCalled();
      expect(onViewExamRequest).toHaveBeenCalled();
      expect(onViewImagingRequest).toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(5);
    });

    it('still closes when an optional callback is missing', () => {
      const close = vi.fn();
      const handlers = buildPatientActionMenuInteractionHandlers({
        onAction: vi.fn(),
        close,
      });

      handlers.handleViewHistory();
      handlers.handleViewClinicalDocuments();
      handlers.handleViewExamRequest();
      handlers.handleViewImagingRequest();

      expect(close).toHaveBeenCalledTimes(4);
    });
  });
});
