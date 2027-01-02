import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { executeWriteAuditEvent as ExecuteWriteAuditEventType } from '@/application/audit/writeAuditEventUseCase';
import {
  buildAdmitPatientPatch,
  executeAdmitPatientCommand,
  persistAdmitPatient,
  resolveEmptyBedSaveAction,
  validateAdmitPatientInput,
  type AdmitPatientInput,
  type AdmitPatientPersistenceFn,
} from '@/features/census/controllers/admitPatientController';
import { captureAuthoringSession } from '@/services/session/authoringSession';
import { createApplicationSuccess } from '@/shared/contracts/applicationOutcomeFactories';
import type { PatientData } from '@/types/domain/patient';

type WriteAuditEventFn = typeof ExecuteWriteAuditEventType;

const baseInput = (overrides: Partial<AdmitPatientInput> = {}): AdmitPatientInput => ({
  bedId: 'H5C1',
  patientName: 'Paciente Demo',
  rut: '11.111.111-1',
  pathology: 'Diagnóstico demo',
  admissionDate: '2026-05-03',
  recordDate: '2026-05-03',
  actor: 'nurse@hospital.cl',
  ...overrides,
});

describe('validateAdmitPatientInput', () => {
  it('accepts a fully populated valid input', () => {
    expect(validateAdmitPatientInput(baseInput())).toEqual({ ok: true });
  });

  it.each([
    ['bedId', { bedId: '' }],
    ['patientName', { patientName: '   ' }],
    ['rut', { rut: '' }],
    ['admissionDate', { admissionDate: '' }],
    ['recordDate', { recordDate: '' }],
  ] as const)('flags missing %s with the field name', (field, override) => {
    const result = validateAdmitPatientInput(baseInput(override));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.field).toBe(field);
    }
  });
});

describe('buildAdmitPatientPatch & persistAdmitPatient', () => {
  it('emits paths scoped to the target bedId for the four admission fields', () => {
    expect(buildAdmitPatientPatch(baseInput({ clinicalEpisodeId: 'ep-admission' }))).toEqual({
      'beds.H5C1.patientName': 'Paciente Demo',
      'beds.H5C1.rut': '11.111.111-1',
      'beds.H5C1.admissionDate': '2026-05-03',
      'beds.H5C1.pathology': 'Diagnóstico demo',
      'beds.H5C1.clinicalEpisodeId': 'ep-admission',
    });
  });

  it('omits pathology when not supplied and preserves empty string when cleared', () => {
    const omitted = buildAdmitPatientPatch(baseInput({ pathology: undefined }));
    expect(Object.keys(omitted)).not.toContain('beds.H5C1.pathology');

    const cleared = buildAdmitPatientPatch(baseInput({ pathology: '' })) as Record<string, unknown>;
    expect(cleared['beds.H5C1.pathology']).toBe('');
  });

  it('persists imported demographics, devices and provenance in the same atomic patch', () => {
    const patch = buildAdmitPatientPatch(
      baseInput({
        clinicalEpisodeId: '98765',
        admissionTime: '06:35',
        firstName: 'José Ángel',
        lastName: 'Muñoz',
        secondLastName: 'Rapa Nui',
        birthDate: '1980-05-04',
        biologicalSex: 'Masculino',
        devices: ['VVP', 'CVC'],
        deviceDetails: {
          'VVP#1': { installationDate: '2026-08-28' },
          CVC: { installationDate: '2026-08-27' },
        },
        deviceInstanceHistory: [
          {
            id: 'device-1',
            type: 'VVP#1',
            clinicalEpisodeId: '98765',
            installationDate: '2026-08-28',
            installationTime: '07:15',
            status: 'Active',
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        eloisaManualImportAudit: {
          method: 'eloisa_manual_code',
          importedBy: 'nurse@hospital.cl',
          importedAt: '2026-08-28T20:20:00.000Z',
          capturedAt: '2026-08-28T20:15:00.000Z',
          formatVersion: 1,
          encounterId: '98765',
          integrity: 'sha256_checksum',
          sourceTrust: 'user_confirmed_unverified',
        },
      })
    ) as Record<string, unknown>;
    expect(patch).toMatchObject({
      'beds.H5C1.admissionTime': '06:35',
      'beds.H5C1.firstName': 'José Ángel',
      'beds.H5C1.lastName': 'Muñoz',
      'beds.H5C1.secondLastName': 'Rapa Nui',
      'beds.H5C1.birthDate': '1980-05-04',
      'beds.H5C1.biologicalSex': 'Masculino',
      'beds.H5C1.devices': ['VVP', 'CVC'],
      'beds.H5C1.eloisaManualImportAudit': expect.objectContaining({
        method: 'eloisa_manual_code',
        encounterId: '98765',
        sourceTrust: 'user_confirmed_unverified',
      }),
    });
  });

  it('replaces residual data in an empty bed for a manual Eloísa admission', () => {
    const patch = buildAdmitPatientPatch(
      baseInput({
        pathology: undefined,
        secondLastName: undefined,
        birthDate: undefined,
        admissionTime: undefined,
        biologicalSex: undefined,
        devices: undefined,
        eloisaManualAdmissionSource: {
          method: 'eloisa_manual_code',
          capturedAt: '2026-08-28T20:15:00.000Z',
          formatVersion: 1,
          encounterId: '98765',
        },
        eloisaManualImportAudit: {
          method: 'eloisa_manual_code',
          importedBy: 'nurse@hospital.cl',
          importedAt: '2026-08-28T20:20:00.000Z',
          capturedAt: '2026-08-28T20:15:00.000Z',
          formatVersion: 1,
          encounterId: '98765',
          integrity: 'sha256_checksum',
          sourceTrust: 'user_confirmed_unverified',
        },
        baseRecord: {
          date: '2026-05-03',
          lastUpdated: '2026-05-03T09:00:00.000Z',
          beds: {
            H5C1: {
              patientName: '',
              pathology: 'Diagnóstico residual',
              secondLastName: 'Residual',
              birthDate: '1950-01-01',
              admissionTime: '01:23',
              biologicalSex: 'Femenino',
              devices: ['CVC'],
              bedName: 'Cama 5-1',
            } as NonNullable<AdmitPatientInput['baseRecord']>['beds'][string],
          },
          discharges: [],
          transfers: [],
          cma: [],
          activeExtraBeds: [],
        },
      })
    ) as Record<string, unknown>;

    expect(patch['beds.H5C1']).toMatchObject({
      bedName: 'Cama 5-1',
      patientName: 'Paciente Demo',
      pathology: '',
      secondLastName: '',
      birthDate: '',
      admissionTime: '',
      biologicalSex: 'Indeterminado',
      devices: [],
      eloisaManualImportAudit: expect.objectContaining({ encounterId: '98765' }),
    });
  });

  it('persists with authoringSession + baseRecord and rejects blocked/local_failed repository results', async () => {
    const persist = vi.fn().mockResolvedValue(undefined);
    const baseRecord: NonNullable<AdmitPatientInput['baseRecord']> = {
      date: '2026-05-03',
      lastUpdated: '2026-05-03T09:00:00.000Z',
      beds: {},
      discharges: [],
      transfers: [],
      cma: [],
      activeExtraBeds: [],
    };
    const snapshot = await persistAdmitPatient(baseInput({ baseRecord }), persist);

    expect(persist).toHaveBeenCalledWith(
      '2026-05-03',
      expect.objectContaining({ 'beds.H5C1.patientName': 'Paciente Demo' }),
      { authoringSession: captureAuthoringSession(), baseRecord }
    );
    expect(snapshot.clinicalEpisodeId).toMatch(/^ep_/);

    const blockedPersist = vi.fn().mockResolvedValueOnce({
      date: '2026-05-03',
      savedHere: false,
      state: 'not_saved',
      reason: 'blocked',
      userSafeMessage: 'No se encontró un registro local válido para aplicar el cambio.',
    }) as unknown as AdmitPatientPersistenceFn;
    await expect(persistAdmitPatient(baseInput(), blockedPersist)).rejects.toThrow(
      'No se encontró un registro local válido para aplicar el cambio.'
    );
  });
});

describe('executeAdmitPatientCommand', () => {
  let writeAuditEvent: WriteAuditEventFn;
  let persist: AdmitPatientPersistenceFn;

  beforeEach(() => {
    persist = vi.fn().mockResolvedValue(undefined);
    writeAuditEvent = vi
      .fn()
      .mockResolvedValue(createApplicationSuccess(null)) as unknown as WriteAuditEventFn;
  });

  it('blocks anonymous actors and validation errors before touching persistence or audit', async () => {
    const anonOutcome = await executeAdmitPatientCommand(baseInput({ actor: 'anon' }), {
      persist,
      writeAuditEvent,
    });
    expect(anonOutcome.status).toBe('failed');
    expect(anonOutcome.issues[0]?.kind).toBe('permission');
    expect(persist).not.toHaveBeenCalled();
    expect(writeAuditEvent).not.toHaveBeenCalled();

    const invalidOutcome = await executeAdmitPatientCommand(baseInput({ bedId: '' }), {
      persist,
      writeAuditEvent,
    });
    expect(invalidOutcome.status).toBe('failed');
    expect(invalidOutcome.issues[0]?.kind).toBe('validation');
    expect(invalidOutcome.issues[0]?.technicalContext).toMatchObject({ field: 'bedId' });
    expect(persist).not.toHaveBeenCalled();
  });

  it('generates clinicalEpisodeId and adds private Eloísa provenance without leaking codes to audit', async () => {
    const outcome = await executeAdmitPatientCommand(
      baseInput({
        clinicalEpisodeId: undefined,
        eloisaManualAdmissionSource: {
          method: 'eloisa_manual_code',
          capturedAt: '2026-08-28T20:15:00.000Z',
          formatVersion: 1,
          encounterId: '98765',
        },
      }),
      {
        persist,
        writeAuditEvent,
        createClinicalEpisodeId: () => 'admission-id',
        now: () => new Date('2026-08-28T20:20:00.000Z'),
      }
    );

    expect(outcome.status).toBe('success');
    expect(outcome.data?.clinicalEpisodeId).toBe('ep_admission-id');
    const [, persistedPatch] = (persist as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect((persistedPatch as Record<string, unknown>)['beds.H5C1']).toMatchObject({
      clinicalEpisodeId: 'ep_admission-id',
      eloisaManualImportAudit: {
        method: 'eloisa_manual_code',
        importedBy: 'nurse@hospital.cl',
        importedAt: '2026-08-28T20:20:00.000Z',
        capturedAt: '2026-08-28T20:15:00.000Z',
        formatVersion: 1,
        encounterId: '98765',
        integrity: 'sha256_checksum',
        sourceTrust: 'user_confirmed_unverified',
      },
    });
    expect(writeAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({
          clinicalEpisodeId: 'ep_admission-id',
          admissionMethod: 'eloisa_manual_code',
          formatVersion: 1,
          sourceTrust: 'user_confirmed_unverified',
        }),
      })
    );
  });

  it('returns degraded with the persisted snapshot when audit fails', async () => {
    writeAuditEvent = vi.fn().mockResolvedValue({
      status: 'failed',
      data: null,
      issues: [{ kind: 'permission', message: 'Audit rejected' }],
    }) as unknown as WriteAuditEventFn;

    const outcome = await executeAdmitPatientCommand(baseInput(), { persist, writeAuditEvent });
    expect(outcome.status).toBe('degraded');
    expect(outcome.data).not.toBeNull();
    expect(outcome.issues[0]?.message).toBe('Audit rejected');
    expect(outcome.userSafeMessage).toMatch(/auditoría/i);
  });
});

describe('resolveEmptyBedSaveAction', () => {
  const admission = {
    patientName: 'Paciente Demo',
    rut: '11.111.111-1',
    admissionDate: '2026-05-03',
  };

  it.each([
    {},
    { admissionDate: admission.admissionDate },
    { patientName: ' ', rut: ' ', devices: [] },
  ])('skips saves without identity %j', fields => {
    expect(resolveEmptyBedSaveAction(fields)).toEqual({ kind: 'noop' });
  });

  it.each([undefined, ' Diagnóstico demo '])(
    'trims required fields and preserves pathology %j',
    pathology => {
      expect(
        resolveEmptyBedSaveAction({
          patientName: ' Paciente Demo ',
          rut: ' 11.111.111-1 ',
          admissionDate: ' 2026-05-03 ',
          ...(pathology !== undefined && { pathology }),
        })
      ).toStrictEqual({ kind: 'admit-command', input: { ...admission, pathology } });
    }
  );

  it.each<Partial<PatientData>>([
    { rut: admission.rut, admissionDate: admission.admissionDate },
    { patientName: admission.patientName, admissionDate: admission.admissionDate },
    { patientName: admission.patientName, rut: admission.rut },
    { ...admission, patientName: '' },
    { ...admission, rut: ' ' },
    { ...admission, admissionDate: '' },
    { ...admission, bedMode: 'Cama' },
    { ...admission, devices: [] },
    { ...admission, status: undefined },
  ])('preserves the entire incomplete or mixed edit %j', fields => {
    const action = resolveEmptyBedSaveAction(fields);
    expect(action.kind).toBe('legacy-dispatch');
    if (action.kind === 'legacy-dispatch') expect(action.input).toBe(fields);
  });
});
