import { describe, expect, it } from 'vitest';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import {
  buildTransferPaperworkDraft,
  getRecordedTransferAssessments,
  getTransferPaperworkSourceValues,
} from '@/features/census/controllers/transferPaperworkController';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';

const patient = {
  ...createEmptyPatient('R1'),
  clinicalEpisodeId: 'test-episode',
  patientName: 'Paciente de prueba',
  rut: '11.111.111-1',
  admissionDate: '2026-04-02',
  birthDate: '1970-01-01',
  documentType: 'RUT' as const,
};

const transfer = {
  patientName: patient.patientName,
  rut: patient.rut,
  clinicalEpisodeId: patient.clinicalEpisodeId,
  receivingCenter: 'Hospital Salvador',
  evacuationMethod: 'Avión comercial',
  time: '02:30',
  diagnosis: 'Texto sintético',
  originalData: patient,
};

describe('Datos del episodio para formularios de traslado', () => {
  it('respeta la fecha real del turno y evita copiar pasaportes como RUN', () => {
    const recordDate = '2026-04-03';
    expect(getTransferPaperworkSourceValues(transfer, recordDate)).toMatchObject({
      rut: '11.111.111-1',
      admissionDate: '02-04-2026',
      transferDate: '04-04-2026',
    });
    const passport = { ...patient, documentType: 'Pasaporte' as const };
    expect(
      getTransferPaperworkSourceValues({ ...transfer, originalData: passport }, recordDate).rut
    ).toBe('');
    expect(
      getTransferPaperworkSourceValues({ ...transfer, clinicalEpisodeId: 'otro' }, recordDate)
    ).not.toHaveProperty('birthDate');
  });

  it('muestra la evaluación original con puntaje cero y evita mostrar otra hospitalización', () => {
    const assessed = {
      ...transfer,
      originalData: {
        ...patient,
        evaluationScores: {
          downton: {
            code: 'DOWNTON' as const,
            name: 'Downton',
            encounterEventId: 1,
            total: 0,
            severity: 'Riesgo bajo',
            recordedDate: '2026-04-03',
            recordedAt: '03-04-2026 11:00',
          },
        },
      },
    };
    expect(getRecordedTransferAssessments(assessed)).toEqual([
      { label: 'Downton', value: '0 · Riesgo bajo · 03-04-2026' },
    ]);
    expect(getRecordedTransferAssessments({ ...assessed, clinicalEpisodeId: 'otro' })).toEqual([]);
  });

  it('persiste respuestas editables y conserva una nota anterior cuando no se modificó', () => {
    const pack = resolveTransferPaperworkPack('Hospital del Salvador');
    if (!pack) throw new Error('No hay formularios del Salvador');
    const timestamp = '2026-04-03T10:00:00.000Z';
    const previous = buildTransferPaperworkDraft(
      pack,
      { assessmentNote: 'Nota de prueba', covidCough: 'Sí' },
      {},
      undefined,
      timestamp
    );
    const update = buildTransferPaperworkDraft(
      pack,
      { covidCough: '', patientName: 'Nombre alterado', rut: 'Dato alterado' },
      { patientName: patient.patientName, rut: patient.rut },
      previous,
      timestamp
    );

    expect(update.values).toEqual({ assessmentNote: 'Nota de prueba' });
    expect(Object.keys(update.templateVersions)).toHaveLength(3);
  });
});
