import { describe, expect, it } from 'vitest';
import { resolveEmptyBedSaveAction } from '@/features/census/controllers/admitPatientController';
import type { PatientData } from '@/types/domain/patient';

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
