import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type TransferPaperworkDocument,
  type TransferPaperworkField,
  transferPaperworkPacks,
} from '@/features/census/services/transfer-paperwork/catalog';
import {
  getTransferPaperworkConfiguredFieldValue,
  getTransferPaperworkDocumentConfiguration,
  getTransferPaperworkFieldModes,
  resolveTransferPaperworkFieldRule,
  type TransferPaperworkConfiguration,
} from '@/features/census/services/transfer-paperwork/configuration';
import { isTransferPaperworkEnabled } from '@/features/census/services/transfer-paperwork/pilotFlag';
import { DEFAULT_ACTIVE_FEATURES_POLICY } from '@/shared/access/activeFeaturesPolicy';
import { resetActiveFeaturesPolicyStoreForTests } from '@/services/storage/activeFeaturesStore';

afterEach(() => {
  vi.unstubAllEnvs();
  resetActiveFeaturesPolicyStoreForTests(DEFAULT_ACTIVE_FEATURES_POLICY);
});

const [salvador] = transferPaperworkPacks;
const [iaas, covid, ambulance] = salvador.documents;

function field(document: TransferPaperworkDocument, key: string): TransferPaperworkField {
  const match = document.fields.find(candidate => candidate.key === key);
  if (!match) throw new Error('Campo de prueba desconocido: ' + key);
  return match;
}

describe('Configuración de campos de traslado', () => {
  it('requiere el interruptor y un dominio autorizado de HHR', () => {
    vi.stubEnv('VITE_TRANSFER_PAPERWORK_PILOT', 'false');
    expect(isTransferPaperworkEnabled('hhr-entorno-prueba.netlify.app')).toBe(false);
    expect(isTransferPaperworkEnabled('hhr-hospitalizados.app')).toBe(false);

    vi.stubEnv('VITE_TRANSFER_PAPERWORK_PILOT', 'true');
    expect(isTransferPaperworkEnabled('hhr-entorno-prueba.netlify.app')).toBe(true);
    expect(isTransferPaperworkEnabled('127.0.0.1')).toBe(true);
    expect(isTransferPaperworkEnabled('hhr-hospitalizados.app')).toBe(true);
    expect(isTransferPaperworkEnabled('testinghhr.netlify.app')).toBe(true);
    expect(isTransferPaperworkEnabled('deploy-preview-2343--testinghhr.netlify.app')).toBe(false);

    resetActiveFeaturesPolicyStoreForTests({
      ...DEFAULT_ACTIVE_FEATURES_POLICY,
      features: { ...DEFAULT_ACTIVE_FEATURES_POLICY.features, transferPaperwork: 'admin' },
    });
    expect(isTransferPaperworkEnabled('hhr-hospitalizados.app', 'admin')).toBe(true);
    expect(isTransferPaperworkEnabled('hhr-hospitalizados.app', 'nurse_hospital')).toBe(false);
    expect(isTransferPaperworkEnabled('hhr-hospitalizados.app')).toBe(false);
  });

  it('protege la identidad, los datos del episodio y los campos necesarios para emitir', () => {
    const protectedFields = [
      field(iaas, 'admissionDate'),
      field(covid, 'patientName'),
      field(covid, 'rut'),
      field(ambulance, 'diagnosis'),
      field(ambulance, 'ambulanceDiagnosisSummary'),
      field(ambulance, 'hospitalOrigin'),
      field(ambulance, 'escort'),
    ];
    for (const protectedField of protectedFields) {
      expect(getTransferPaperworkFieldModes(protectedField)).toEqual(['visible']);
      expect(resolveTransferPaperworkFieldRule(protectedField, { mode: 'hidden' })).toBeUndefined();
      expect(
        resolveTransferPaperworkFieldRule(protectedField, {
          mode: 'fixed',
          value: 'Valor de prueba',
        })
      ).toBeUndefined();
    }
  });

  it('permite fijar solo contactos institucionales o el cargo de la persona responsable', () => {
    const fixedFields = salvador.documents
      .flatMap(document => document.fields)
      .filter(candidate => getTransferPaperworkFieldModes(candidate).includes('fixed'))
      .map(candidate => candidate.key)
      .sort();
    expect(fixedFields).toEqual([
      'bedRequestUnit',
      'covidPreparedRole',
      'formPreparedRole',
      'iaasInfectionControlEmail',
      'iaasInfectionControlName',
      'iaasInfectionControlPhone',
      'iaasMicrobiologyEmail',
      'iaasMicrobiologyName',
      'iaasMicrobiologyPhone',
      'iaasUgcEmail',
      'iaasUgcName',
      'iaasUgcPhone',
      'originEmail',
      'originPhone',
      'sourceService',
    ]);
    for (const manual of [
      field(iaas, 'iaasTreatingTeamPhone'),
      field(covid, 'covidPreparedBy'),
      field(covid, 'covidFever'),
      field(ambulance, 'ambulancePhysician'),
      field(ambulance, 'ambulanceOxygen'),
    ]) {
      expect(getTransferPaperworkFieldModes(manual)).toEqual(['visible', 'hidden']);
      expect(
        resolveTransferPaperworkFieldRule(manual, { mode: 'fixed', value: 'Sí' })
      ).toBeUndefined();
    }
    const clinicalChoice = {
      ...field(covid, 'covidFever'),
      configuration: 'institutional',
    } as const;
    expect(
      resolveTransferPaperworkFieldRule(clinicalChoice, { mode: 'fixed', value: 'Sí' })
    ).toBeUndefined();
  });

  it('aísla las reglas por destino y formulario y oculta valores manuales y compartidos', () => {
    const configuration: TransferPaperworkConfiguration = {
      [salvador.id]: {
        [covid.id]: { covidPreparedBy: { mode: 'hidden' }, covidFever: { mode: 'hidden' } },
      },
    };
    const values = {
      covidPreparedBy: 'Valor anterior',
      preparedBy: 'Responsable',
      covidFever: 'Sí',
    };
    const rules = getTransferPaperworkDocumentConfiguration(configuration, salvador.id, covid);
    expect(
      getTransferPaperworkConfiguredFieldValue(field(covid, 'covidPreparedBy'), values, rules)
    ).toBe('');
    expect(
      getTransferPaperworkConfiguredFieldValue(
        field(covid, 'covidPreparedBy'),
        { preparedBy: 'Responsable' },
        rules
      )
    ).toBe('');
    expect(
      getTransferPaperworkConfiguredFieldValue(field(covid, 'covidFever'), values, rules)
    ).toBe('');
    expect(getTransferPaperworkDocumentConfiguration(configuration, 'otro-centro', covid)).toEqual(
      {}
    );
    expect(
      getTransferPaperworkDocumentConfiguration(configuration, salvador.id, ambulance)
    ).toEqual({});
    expect(
      getTransferPaperworkConfiguredFieldValue(field(ambulance, 'ambulancePreparedBy'), values)
    ).toBe('Responsable');
  });

  it('normaliza y valida los valores fijos, sin reutilizar respuestas antiguas si la regla es inválida', () => {
    const role = field(covid, 'covidPreparedRole');
    const values = { [role.key]: 'Cargo anterior' };
    const fixed = { mode: 'fixed', value: '  Enfermería   de turno  ' } as const;
    const invalid = { mode: 'fixed', value: 'x'.repeat(31) } as const;
    expect(resolveTransferPaperworkFieldRule(role, fixed)).toEqual({
      mode: 'fixed',
      value: 'Enfermería de turno',
    });
    expect(getTransferPaperworkConfiguredFieldValue(role, values, { [role.key]: fixed })).toBe(
      'Enfermería de turno'
    );
    for (const candidate of [
      invalid,
      { mode: 'fixed', value: ' ' },
      {
        mode: 'fixed',
        value: 'Dos\nlíneas',
      },
      { mode: 'fixed', value: 'Control\u0001inválido' },
    ]) {
      expect(resolveTransferPaperworkFieldRule(role, candidate)).toBeUndefined();
    }
    expect(getTransferPaperworkConfiguredFieldValue(role, values, { [role.key]: invalid })).toBe(
      ''
    );
    expect(getTransferPaperworkConfiguredFieldValue(role, values)).toBe('Cargo anterior');
    expect(
      getTransferPaperworkConfiguredFieldValue(
        field(covid, 'patientName'),
        { patientName: 'Paciente de prueba' },
        { patientName: { mode: 'hidden' } }
      )
    ).toBe('Paciente de prueba');
  });
});
