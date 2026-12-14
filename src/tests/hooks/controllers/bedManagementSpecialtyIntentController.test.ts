import { describe, expect, it } from 'vitest';
import { resolveSpecialtyEdit } from '@/hooks/controllers/bedManagementSpecialtyIntentController';
import { asStoredDailyRecordShape } from '@/tests/factories/DataFactory';

const decision = {
  schemaVersion: 3,
  episodeId: 'mother',
  decisionId: 'confirmed',
  recordDate: '2026-09-23',
  source: 'manual',
  actorUid: 'synthetic-user',
  decidedAt: '2026-09-23T10:00:00.000Z',
};
const day = (specialtyAssignment?: typeof decision, specialty = '') =>
  asStoredDailyRecordShape({
    date: '2026-09-23',
    beds: {
      R1: {
        clinicalEpisodeId: 'mother',
        specialty,
        specialtyAssignment,
        clinicalCrib: { clinicalEpisodeId: 'newborn', specialty: '' },
      },
    },
  });
const action = {
  type: 'UPDATE_PATIENT',
  bedId: 'R1',
  field: 'specialty',
  value: 'Cirugía',
} as const;

describe('especialidad por episodio', () => {
  it.each([
    ['UPDATE_PATIENT', 'bed', 'mother', 'beds.R1.specialty'],
    ['UPDATE_CLINICAL_CRIB', 'clinicalCrib', 'newborn', 'beds.R1.clinicalCrib.specialty'],
  ] as const)('conserva el destino y la elección vacía en %s', (type, target, episodeId, path) => {
    expect(resolveSpecialtyEdit({ ...action, type, value: '' }, day(), {})).toEqual({
      patch: { [path]: '' },
      specialtyIntent: {
        kind: 'manual',
        bedId: 'R1',
        target,
        episodeId,
        value: '',
        expectedDecisionId: null,
      },
    });
  });

  it('no inventa un borrado sin cambio en el parche de una especialidad manual', () => {
    expect(
      resolveSpecialtyEdit({ ...action, value: '' }, day(decision, action.value), {})
    ).toBeNull();
  });

  it.each(['', 'Cirugía'])('no repite la decisión manual "%s"', value => {
    expect(resolveSpecialtyEdit({ ...action, value }, day(decision, value), {})).toEqual({
      patch: {},
      specialtyIntent: null,
    });
  });

  it.each([
    [undefined, null],
    [{ ...decision, episodeId: 'old' }, null],
    [{ ...decision, decisionId: '' }, null],
    [{ ...decision, source: 'rule' }, 'confirmed'],
  ] as const)(
    'permite confirmar un valor sin decisión manual vigente (%#)',
    (prior, expectedDecisionId) => {
      expect(resolveSpecialtyEdit(action, day(prior, action.value), {})).toMatchObject({
        patch: { 'beds.R1.specialty': action.value },
        specialtyIntent: { episodeId: 'mother', expectedDecisionId },
      });
    }
  );

  it('solo confirma la especialidad si es el único cambio del formulario y hay episodio', () => {
    const form = {
      type: 'UPDATE_PATIENT_MULTIPLE',
      bedId: 'R1',
      fields: { patientName: 'Cambio', specialty: action.value },
    } as const;
    const other = { 'beds.R1.patientName': 'Cambio' };
    const scalar = { 'beds.R1.specialty': action.value };
    expect(resolveSpecialtyEdit(form, day(), other)).toEqual({
      patch: other,
      specialtyIntent: null,
    });
    expect(resolveSpecialtyEdit(form, day(), scalar)?.specialtyIntent?.value).toBe(action.value);
    expect(resolveSpecialtyEdit(form, day(), { ...other, ...scalar })).toBeNull();
    expect(
      resolveSpecialtyEdit(form, day(), { ...scalar, 'beds.R1.clinicalEpisodeId': undefined })
    ).toBeNull();
    expect(resolveSpecialtyEdit(form, asStoredDailyRecordShape({ beds: {} }), scalar)).toBeNull();
  });
});
