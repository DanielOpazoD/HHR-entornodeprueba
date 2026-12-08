import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveCensusEmailSendOutcomePresentation } from '@/features/census/email/controllers/censusEmailDeliveryRuntime';
import {
  buildCreatedRecipientList,
  resolveCreateRecipientListError,
  resolveDeleteRecipientListError,
  resolveRecipientListFallback,
  resolveRenamedRecipientListName,
} from '@/features/census/email/controllers/censusEmailRecipientListDomain';
import { executeBedManagementAction } from '@/hooks/controllers/bedManagementDispatchController';
import {
  buildUpdatePatientPatches,
  filterUnchangedBedFieldPatches,
  shouldAnchorFirstSeenDate,
} from '@/hooks/controllers/bedManagementPatchController';
import { buildUpdatePatientActionPatch } from '@/hooks/useBedManagementReducer';
import {
  createApplicationFailed,
  createApplicationPartial,
  createApplicationSuccess,
} from '@/shared/contracts/applicationOutcomeFactories';
import { DataFactory } from '@/tests/factories/DataFactory';
import { PatientStatus, Specialty } from '@/types/domain/patientClassification';
import { arePatchValuesDeepEqual } from '@/utils/patchValueEquality';
import { editsPatientDocumentIdentity } from '@/utils/patientDocumentIdentity';
import { describe, expect, it, vi } from 'vitest';

describe('bedManagementPatchController', () => {
  describe('bedManagementPatchController', () => {
    it('preserves specialty and clinical episode when manually correcting identity fields on an occupied bed', () => {
      const record = DataFactory.createMockDailyRecord('2026-05-14');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Antiguo',
        rut: '11.111.111-1',
        documentType: 'RUT',
        clinicalEpisodeId: 'old-episode',
        specialty: Specialty.MEDICINA,
        pathology: 'Diagnóstico sincronizado',
      });
      const patch = buildUpdatePatientPatches(record, 'R1', {
        patientName: 'Paciente Corregido',
        rut: '22.222.222-2',
        documentType: 'Pasaporte',
      });
      expect(patch).toEqual({
        'beds.R1.patientName': 'Paciente Corregido',
        'beds.R1.rut': '22.222.222-2',
        'beds.R1.documentType': 'Pasaporte',
        'beds.R1.documentManualOverride': true,
      });
    });
    it('persists a custom free-text specialty in the daily census bed patch', () => {
      const record = DataFactory.createMockDailyRecord('2026-05-11');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        devices: ['VVP#1'],
        deviceDetails: {
          'VVP#1': {
            installationDate: '2026-05-11',
            removalDate: undefined,
            note: 'Vía permeable',
          },
        },
        pathology: 'Neumonía mixta',
        specialty: Specialty.MEDICINA,
        secondarySpecialty: Specialty.CIRUGIA,
      });

      const patch = buildUpdatePatientPatches(record, 'R1', {
        specialty: 'ORL' as never,
        secondarySpecialty: undefined,
      });

      expect(patch).toMatchObject({
        'beds.R1.specialty': 'ORL',
        'beds.R1.secondarySpecialty': undefined,
      });
      expect(patch).not.toHaveProperty('beds.R1.devices');
      expect(patch).not.toHaveProperty('beds.R1.deviceDetails');
      expect(patch).not.toHaveProperty('beds.R1.pathology');
    });

    it('preserves episode ownership, diagnosis and clinical events when editing identity in an occupied bed', () => {
      const record = DataFactory.createMockDailyRecord('2026-05-14');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Antiguo',
        rut: '11.111.111-1',
        admissionDate: '2026-05-14',
        firstSeenDate: '2026-05-13',
        clinicalEpisodeId: 'ep_old_patient',
        pathology: 'Diagnóstico previo',
        clinicalEvents: [{ id: 'event-old', text: 'Evento previo' } as never],
      });

      const patch = buildUpdatePatientPatches(record, 'R1', {
        patientName: 'Paciente Corregido',
        rut: '22.222.222-2',
      });

      expect(patch).toEqual({
        'beds.R1.patientName': 'Paciente Corregido',
        'beds.R1.rut': '22.222.222-2',
        'beds.R1.documentManualOverride': true,
      });
    });
    it('keeps the protected specialty request scalar so the server clears obstetrics atomically', () => {
      const record = DataFactory.createMockDailyRecord('2026-05-14');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        clinicalEpisodeId: 'synthetic-episode',
        specialty: Specialty.GINECOBSTETRICIA,
        ginecobstetriciaType: 'Obstétrica',
        deliveryRoute: 'Cesárea',
        deliveryDate: '2026-05-13',
        deliveryCesareanLabor: 'Con TdP',
      });
      const patch = buildUpdatePatientPatches(record, 'R1', { specialty: Specialty.MEDICINA });
      expect(patch).toEqual({ 'beds.R1.specialty': Specialty.MEDICINA });
    });
  });
});

describe('bedManagementPatchDiff', () => {
  /**
   * Contrato de diff del guardado de paciente (Fase 2): los guardados del censo
   * reenvían el objeto completo, y cada campo presente-pero-idéntico engordaba
   * la escritura y disparaba side-effects «por presencia». El parche final debe
   * contener SOLO lo que cambia, sin romper el contrato de acompañamiento del
   * servidor (bedTypeOverrides viaja con un parche UPC de la misma cama).
   */
  describe('parches por diff del guardado de paciente', () => {
    const makeRecordWithPatient = (overrides: Record<string, unknown> = {}) => {
      const record = DataFactory.createMockDailyRecord('2026-04-20');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        patientName: 'Paciente Uno',
        rut: '11.111.111-1',
        pathology: 'Neumonia',
        specialty: Specialty.MEDICINA,
        ...overrides,
      });
      return record;
    };

    it('un reenvío completo con un solo cambio real emite solo ese campo', () => {
      const record = makeRecordWithPatient();
      const current = record.beds.R1;

      const patch = buildUpdatePatientPatches(record, 'R1', {
        patientName: current.patientName,
        rut: current.rut,
        pathology: current.pathology,
        specialty: current.specialty,
        age: '46',
      });

      expect(Object.keys(patch)).toEqual(['beds.R1.age']);
    });

    it('un objeto reenviado deep-igual (otra referencia) también se poda', () => {
      const checklist = {
        uciCriteria: ['uci_vmi'],
        utiCriteria: [],
        classification: 'UPC_UCI',
        evaluatedAt: '2026-04-20T00:00:00Z',
      };
      const record = makeRecordWithPatient({ isUPC: true, upcChecklist: checklist });

      const patch = buildUpdatePatientPatches(record, 'R1', {
        isUPC: true,
        upcChecklist: JSON.parse(JSON.stringify(checklist)),
      });

      expect(patch).toEqual({});
    });

    it('los clears de ginecobstetricia «por presencia» no se emiten si ya no hay nada que borrar', () => {
      const record = makeRecordWithPatient();

      const patch = buildUpdatePatientPatches(record, 'R1', {
        specialty: record.beds.R1.specialty,
      });

      expect(patch).toEqual({});
    });

    it('los clears sí fluyen cuando reparan deriva real (campo obstétrico huérfano)', () => {
      const record = makeRecordWithPatient({
        specialty: Specialty.GINECOBSTETRICIA,
        ginecobstetriciaType: 'Ginecológica',
        deliveryRoute: 'Cesárea',
      });

      const patch = buildUpdatePatientPatches(record, 'R1', {
        ginecobstetriciaType: 'Ginecológica',
      });

      expect(patch).toMatchObject({ 'beds.R1.deliveryRoute': undefined });
    });

    it('si bedTypeOverrides sobrevive al diff, re-ancla isUPC como acompañante del sobre clínico', () => {
      const record = makeRecordWithPatient({ isUPC: true });

      const filtered = filterUnchangedBedFieldPatches(record, 'R1', {
        'bedTypeOverrides.R1': 'UCI',
        'beds.R1.isUPC': true,
      });

      // isUPC no cambió (se podaría), pero el override huérfano sería rechazado
      // por el servidor («must accompany a UPC patch»): el guard lo re-ancla.
      expect(filtered).toEqual({
        'bedTypeOverrides.R1': 'UCI',
        'beds.R1.isUPC': true,
      });
    });

    it('un bedTypeOverrides sin cambio real se poda junto con su acompañante', () => {
      const record = makeRecordWithPatient({ isUPC: true });
      record.bedTypeOverrides = { R1: 'UCI' } as typeof record.bedTypeOverrides;

      const filtered = filterUnchangedBedFieldPatches(record, 'R1', {
        'bedTypeOverrides.R1': 'UCI',
        'beds.R1.isUPC': true,
      });

      expect(filtered).toEqual({});
    });
  });

  describe('arePatchValuesDeepEqual · semántica de parche', () => {
    it('trata undefined y clave ausente como equivalentes', () => {
      expect(arePatchValuesDeepEqual({ a: undefined }, {})).toBe(true);
      expect(arePatchValuesDeepEqual(undefined, undefined)).toBe(true);
      expect(arePatchValuesDeepEqual(undefined, null)).toBe(false);
      expect(arePatchValuesDeepEqual(undefined, '')).toBe(false);
    });

    it('compara arreglos y objetos anidados por contenido y orden', () => {
      expect(arePatchValuesDeepEqual([{ a: 1 }], [{ a: 1 }])).toBe(true);
      expect(arePatchValuesDeepEqual([1, 2], [2, 1])).toBe(false);
      expect(arePatchValuesDeepEqual({ a: { b: [1] } }, { a: { b: [1] } })).toBe(true);
      expect(arePatchValuesDeepEqual({ a: { b: [1] } }, { a: { b: [1, 2] } })).toBe(false);
    });
  });
});

describe('bedManagementPatientIdentityPatchController', () => {
  describe('bedManagementPatientIdentityPatchController', () => {
    it.each([
      ['12345678-5', '12.345.678-5', 'RUT', 'RUT', false],
      ['12.345.678-5', '22.222.222-2', 'RUT', 'RUT', true],
      ['55.667.788-4', '55.667.788-4', 'RUT', 'Pasaporte', true],
      ['55.667.788-4', 'US556677884', 'RUT', 'Pasaporte', true],
      ['12-34', '1234', 'Pasaporte', 'Pasaporte', true],
    ] as const)(
      'preserves clinical data and episode ownership when manually correcting identity (%s -> %s, %s -> %s)',
      (currentRut, nextRut, currentDocumentType, nextDocumentType, marksManualDocument) => {
        const record = DataFactory.createMockDailyRecord('2026-02-20');
        record.beds.R1 = DataFactory.createMockPatient('R1', {
          patientName: 'Original Name',
          rut: currentRut,
          documentType: currentDocumentType,
          clinicalEpisodeId: 'existing-episode',
          firstSeenDate: '2026-02-19',
          pathology: 'Existing diagnosis',
          cie10Code: 'J18.9',
          cie10Description: 'Neumonía',
        });
        const patch = buildUpdatePatientPatches(record, 'R1', {
          patientName: 'Corrected Name',
          rut: nextRut,
          documentType: nextDocumentType,
        });

        if (nextRut !== currentRut) {
          expect(patch['beds.R1.rut']).toBe(nextRut);
        }
        if (nextDocumentType !== currentDocumentType) {
          expect(patch['beds.R1.documentType']).toBe(nextDocumentType);
        }
        if (marksManualDocument) {
          expect(patch['beds.R1.documentManualOverride']).toBe(true);
        } else {
          expect(patch).not.toHaveProperty('beds.R1.documentManualOverride');
        }

        for (const field of [
          'pathology',
          'cie10Code',
          'cie10Description',
          'diagnosisManualOverride',
          'specialty',
          'specialtyAssignment',
          'clinicalEpisodeId',
          'firstSeenDate',
          'devices',
          'cudyr',
        ]) {
          expect(Object.keys(patch)).not.toContain('beds.R1.' + field);
        }
        expect(patch).not.toHaveProperty('bedTypeOverrides.R1');
      }
    );

    it('does not mark documentManualOverride for empty-bed admissions or unchanged resends', () => {
      expect(
        editsPatientDocumentIdentity(
          { patientName: '', rut: '', documentType: 'RUT' },
          { patientName: 'Paciente Nuevo', rut: '12.345.678-5', documentType: 'RUT' }
        )
      ).toBe(false);
      expect(
        editsPatientDocumentIdentity(
          { patientName: 'Paciente', rut: '12.345.678-5', documentType: undefined },
          { patientName: 'Paciente', rut: '12.345.678-5', documentType: 'RUT', age: '45' }
        )
      ).toBe(false);
      expect(
        editsPatientDocumentIdentity(
          { patientName: 'Paciente', rut: '12345678-5', documentType: 'RUT' },
          { rut: '12.345.678-5', documentType: 'RUT' }
        )
      ).toBe(false);
    });

    it('anchors firstSeenDate only when an empty identity becomes real', () => {
      expect(
        shouldAnchorFirstSeenDate({
          currentPatientName: '',
          currentRut: '',
          nextPatientName: 'Paciente Demo',
          nextRut: '',
          currentFirstSeenDate: '',
        })
      ).toBe(true);

      expect(
        shouldAnchorFirstSeenDate({
          currentPatientName: 'Paciente previo',
          currentRut: '',
          nextPatientName: 'Paciente Demo',
          nextRut: '',
          currentFirstSeenDate: '',
        })
      ).toBe(false);

      expect(
        shouldAnchorFirstSeenDate({
          currentPatientName: '',
          currentRut: '',
          nextPatientName: 'Paciente Demo',
          nextRut: '',
          currentFirstSeenDate: '2026-04-30',
        })
      ).toBe(true);
    });
  });
});

describe('bedManagementSpecialtyPrecedence', () => {
  describe('manual specialty precedence across structural edits', () => {
    const makeRecord = () =>
      DataFactory.createMockDailyRecord('2026-09-23', {
        lastUpdated: '2026-09-23T10:00:00.000Z',
        beds: {
          R1: {
            ...createEmptyPatient('R1'),
            patientName: 'Paciente',
            rut: '11.111.111-1',
            clinicalEpisodeId: 'synthetic-episode',
            specialty: '',
            status: PatientStatus.ESTABLE,
            admissionDate: '2026-09-23',
            isBlocked: false,
            devices: [],
          },
        },
        discharges: [],
        transfers: [],
        cma: [],
      });

    it('does not write structure before a simultaneous manual choice', async () => {
      const record = makeRecord();
      const patchRecord = vi.fn().mockResolvedValue(undefined);
      const result = await executeBedManagementAction({
        currentRecord: record,
        action: {
          type: 'UPDATE_PATIENT_MULTIPLE',
          bedId: 'R1',
          fields: { patientName: 'Cambio', specialty: Specialty.CIRUGIA },
        },
        validation: { processFieldValue: vi.fn((_field, value) => ({ valid: true, value })) },
        bedAudit: {
          auditPatientChange: vi.fn(),
          auditPatientCleared: vi.fn(),
          auditPatientModified: vi.fn(),
          auditPatientMovement: vi.fn(),
        },
        patchRecord,
      });
      expect(result).toBe(false);
      expect(patchRecord).not.toHaveBeenCalled();
    });

    it('saves an ordinary field when a form repeats the unchanged specialty', async () => {
      const patchRecord = vi.fn().mockResolvedValue(undefined);
      const result = await executeBedManagementAction({
        currentRecord: makeRecord(),
        action: {
          type: 'UPDATE_PATIENT_MULTIPLE',
          bedId: 'R1',
          fields: { patientName: 'Cambio', specialty: Specialty.EMPTY },
        },
        validation: { processFieldValue: vi.fn((_field, value) => ({ valid: true, value })) },
        bedAudit: {
          auditPatientChange: vi.fn(),
          auditPatientCleared: vi.fn(),
          auditPatientModified: vi.fn(),
          auditPatientMovement: vi.fn(),
        },
        patchRecord,
      });
      expect(result).toBe(true);
      expect(patchRecord).toHaveBeenCalledOnce();
      expect(patchRecord.mock.calls[0][0]).toHaveProperty('beds.R1.patientName', 'Cambio');
      expect(patchRecord.mock.calls[0][0]).not.toHaveProperty('beds.R1.specialty');
      expect(patchRecord.mock.calls[0][1]?.specialtyIntent).toBeUndefined();
    });
  });
});

describe('bedManagementUpdatePatientController', () => {
  describe('bedManagementUpdatePatientController', () => {
    it('clears cie10 fields when pathology changes through a single-field update', () => {
      const record = DataFactory.createMockDailyRecord('2026-04-19');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        pathology: 'Neumonia',
        cie10Code: 'J18',
        cie10Description: 'Neumonia no especificada',
      });

      const patch = buildUpdatePatientActionPatch(record, {
        bedId: 'R1',
        field: 'pathology',
        value: 'Bronquitis',
      });

      expect(patch).toMatchObject({
        'beds.R1.pathology': 'Bronquitis',
        'beds.R1.cie10Code': undefined,
        'beds.R1.cie10Description': undefined,
      });
    });

    it('emite un parche VACÍO cuando la patología no cambia (CIE-10 intacto, nada que escribir)', () => {
      // Contrato de diff (Fase 2): un valor presente-pero-idéntico no se reemite,
      // así que tampoco existe escritura que pudiera arrastrar side-effects.
      const record = DataFactory.createMockDailyRecord('2026-04-19');
      record.beds.R1 = DataFactory.createMockPatient('R1', {
        pathology: 'Neumonia',
        cie10Code: 'J18',
        cie10Description: 'Neumonia no especificada',
      });

      const patch = buildUpdatePatientActionPatch(record, {
        bedId: 'R1',
        field: 'pathology',
        value: 'Neumonia',
      });

      expect(patch).toEqual({});
    });
  });
});

describe('censusEmailOutcomeController', () => {
  describe('censusEmailOutcomeController', () => {
    it('maps success outcome to success state without alert', () => {
      const presentation = resolveCensusEmailSendOutcomePresentation(createApplicationSuccess({}), {
        fallbackErrorMessage: 'fallback',
        partialTitle: 'partial',
        errorTitle: 'error',
      });

      expect(presentation).toEqual({
        nextStatus: 'success',
        error: null,
        state: 'ok',
        actionRequired: false,
      });
    });

    it('maps partial outcome to success state with warning alert', () => {
      const presentation = resolveCensusEmailSendOutcomePresentation(
        createApplicationPartial({}, [
          { kind: 'unknown', message: 'backup warning', userSafeMessage: 'warning safe' },
        ]),
        {
          fallbackErrorMessage: 'fallback',
          partialTitle: 'partial',
          errorTitle: 'error',
        }
      );

      expect(presentation.nextStatus).toBe('success');
      expect(presentation.alertTitle).toBe('partial');
      expect(presentation.alertMessage).toContain('warning safe');
      expect(presentation.state).toBe('pending');
      expect(presentation.actionRequired).toBe(false);
    });

    it('maps validation failures to validation title when requested', () => {
      const presentation = resolveCensusEmailSendOutcomePresentation(
        createApplicationFailed(null, [
          {
            kind: 'validation',
            message: 'missing recipient',
            userSafeMessage: 'recipient safe',
          },
        ]),
        {
          fallbackErrorMessage: 'fallback',
          partialTitle: 'partial',
          errorTitle: 'error',
          validationTitle: 'validation',
          shouldUseValidationTitle: true,
        }
      );

      expect(presentation.nextStatus).toBe('error');
      expect(presentation.error).toBe('recipient safe');
      expect(presentation.alertTitle).toBe('validation');
      expect(presentation.state).toBe('blocked');
      expect(presentation.actionRequired).toBe(true);
    });
  });
});

describe('censusEmailRecipientListController', () => {
  describe('censusEmailRecipientListController', () => {
    it('validates create permissions and name', () => {
      expect(resolveCreateRecipientListError(false, 'Nueva')).toContain('permisos');
      expect(resolveCreateRecipientListError(true, '   ')).toContain('nombre');
      expect(resolveCreateRecipientListError(true, 'Nueva')).toBeNull();
    });

    it('builds a created recipient list with actor metadata', () => {
      const created = buildCreatedRecipientList(
        'Lista Nueva',
        ['uno@test.com'],
        ['census-default'],
        {
          uid: 'u1',
          email: 'admin@test.com',
        }
      );

      expect(created.id).toBe('lista-nueva');
      expect(created.updatedByEmail).toBe('admin@test.com');
      expect(created.recipients).toEqual(['uno@test.com']);
    });

    it('resolves default list rename and deletion fallback', () => {
      expect(resolveRenamedRecipientListName('census-default', 'Otro nombre')).toBe(
        'Censo diario (predeterminado)'
      );

      const fallback = resolveRecipientListFallback(
        [{ id: 'census-default' }, { id: 'secundaria' }] as never,
        'census-default'
      );

      expect(fallback?.id).toBe('secundaria');
      expect(
        resolveDeleteRecipientListError(true, [{ id: 'census-default' }] as never, 'census-default')
      ).toContain('al menos una');
    });
  });
});
