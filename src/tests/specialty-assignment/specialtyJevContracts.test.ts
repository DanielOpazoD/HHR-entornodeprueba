import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import pilot from '../../../config/specialty-jev-pilot.hhr-pruebas.json';

const require = createRequire(import.meta.url);
const { validatePolicy } = require('../../../functions/lib/specialty/specialtyRules.js');
const { buildJevEvidence } = require('../../../functions/lib/specialty/specialtyJevEvidence.js');
const { OPTIONS } = require('../../../functions/lib/specialty/specialtyJevAdapter.js');

const policy = {
  revision: 4,
  aiRubrics: Object.fromEntries(
    OPTIONS.map((key: string) => [key, `Criterio de prueba sintético para ${key}.`])
  ),
};

const base = {
  date: '2026-09-23',
  bedId: 'R1',
  target: 'bed',
  patient: {
    clinicalEpisodeId: 'synthetic-episode',
    cie10Code: 'J18.9',
    patientName: 'NO DEBE SALIR',
    rut: 'NO DEBE SALIR',
  },
  policy,
};

describe('hhr-pruebas Jev pilot catalog', () => {
  it('validates the hhr-pruebas consultative Jev pilot policy defaults', () => {
    expect(validatePolicy(pilot)).toBe(true);
    expect(pilot.autoEnabled).toBe(false);
    expect(pilot.memoryEnabled).toBe(false);
    expect(pilot.aiMode).toBe('consultative');
  });
});

describe('Jev evidence scoping', () => {
  it('sends no patient identifiers and invalidates a stale episode or policy', () => {
    const evidence = buildJevEvidence(base);
    expect(JSON.stringify(evidence.request)).not.toMatch(/NO DEBE SALIR|synthetic-episode|R1/);
    expect(
      buildJevEvidence({ ...base, patient: { ...base.patient, clinicalEpisodeId: 'new-episode' } })
        .digest
    ).not.toBe(evidence.digest);
    expect(buildJevEvidence({ ...base, policy: { ...policy, revision: 5 } }).digest).not.toBe(
      evidence.digest
    );
  });

  it('sends only canonical CIE-10 code labels and never recorded patient text', () => {
    expect(buildJevEvidence(base).request.state.diagnosis.label).toBe('CIE-10 J18.9');
    const unknown = buildJevEvidence({
      ...base,
      patient: {
        ...base.patient,
        cie10Code: 'F23',
        cie10Description: 'Nombre y dato privado NO DEBE SALIR',
      },
    });
    expect(unknown.request.state.diagnosis).toEqual({ code: 'F23', label: 'CIE-10 F23' });
    expect(JSON.stringify(unknown.request)).not.toContain('NO DEBE SALIR');
    expect(
      buildJevEvidence({ ...base, patient: { ...base.patient, cie10Code: 'J18.9999' } }).request
        .state.diagnosis.label
    ).toBe('CIE-10 J18.9999');
    expect(
      buildJevEvidence({ ...base, patient: { ...base.patient, cie10Code: 'not-a-code' } })
    ).toBeNull();
  });
});
