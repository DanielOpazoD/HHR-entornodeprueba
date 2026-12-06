import { describe, expect, it } from 'vitest';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import {
  applyTransferPaperworkAction,
  buildTransferPaperworkDraft,
  getRecordedTransferAssessments,
  getSavedMovementPaperwork,
  getTransferPaperworkSubject,
  getTransferPaperworkDocumentStatus,
  getTransferPaperworkSourceValues,
  invalidateTransferPaperworkReview,
} from '@/features/census/controllers/transferPaperworkController';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { getTransferPaperworkDocumentConfiguration } from '@/features/census/services/transfer-paperwork/configuration';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import { DataFactory } from '@/tests/factories/DataFactory';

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
  it('recovers an imported departure preparation only for the same episode', () => {
    const packId = 'hospital-salvador';
    const draft: TransferPaperworkDraft = {
      version: 1,
      updatedAt: '2026-04-03T12:00:00.000Z',
      templateVersions: { 'salvador-covid': '1' },
      values: { preparedBy: 'Enfermería de prueba' },
    };
    const originalData = {
      ...patient,
      transferPaperwork: { [packId]: { subject: getTransferPaperworkSubject(patient), draft } },
    };
    const imported = DataFactory.createMockTransfer({
      ...transfer,
      patientName: 'Paciente de prueba corregido',
      originalData,
    });
    expect(getSavedMovementPaperwork(imported, packId)).toEqual(draft);
    expect(
      getSavedMovementPaperwork({ ...imported, clinicalEpisodeId: 'otro' }, packId)
    ).toBeUndefined();
  });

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
    expect(Object.keys(update.templateVersions)).toHaveLength(4);
  });
});

describe('Revisión y registro de envío de formularios', () => {
  const pack = resolveTransferPaperworkPack('Hospital del Salvador');
  if (!pack) throw new Error('No hay formularios del Salvador');
  const [iaas, covid, ambulance] = pack.documents;
  const recordedAt = '2026-04-03T10:00:00.000Z';
  const amendedAt = '2026-04-03T11:00:00.000Z';
  const sources = {
    patientName: 'Paciente de prueba',
    receivingCenter: 'Hospital del Salvador',
    diagnosis: 'Diagnóstico de prueba',
  };

  it('reabre solo formularios afectados por cambios efectivos de datos compartidos o clínicos', () => {
    const values = { preparedBy: 'Responsable uno', covidPreparedBy: 'Responsable COVID' };
    let draft: TransferPaperworkDraft | undefined;
    for (const document of pack.documents) {
      draft = applyTransferPaperworkAction(
        pack,
        { type: 'review', documentId: document.id },
        values,
        sources,
        draft,
        recordedAt
      );
      expect(getTransferPaperworkDocumentStatus(document, values, sources, draft).state).toBe(
        'reviewed'
      );
    }

    const changed = { ...values, preparedBy: 'Responsable dos', covidFever: 'Pendiente' };
    const saved = buildTransferPaperworkDraft(pack, changed, sources, draft, amendedAt);
    expect(saved.values.preparedBy).toBe('Responsable dos');
    expect(saved.documents?.[iaas.id]).toBeUndefined();
    expect(saved.documents?.[ambulance.id]).toBeUndefined();
    expect(getTransferPaperworkDocumentStatus(covid, changed, sources, saved).state).toBe(
      'reviewed'
    );
    expect(
      getTransferPaperworkDocumentStatus(covid, { ...changed, covidFever: 'No' }, sources, saved)
        .state
    ).toBe('pending-review');
    expect(
      getTransferPaperworkDocumentStatus(
        ambulance,
        values,
        { ...sources, diagnosis: 'Corregido' },
        draft
      ).state
    ).toBe('pending-review');
    expect(
      getTransferPaperworkDocumentStatus({ ...covid, version: '2' }, values, sources, draft).state
    ).toBe('pending-review');
  });

  it('reabre solo el documento cuyo valor fijo cambió sin sobrescribir el borrador', () => {
    const data = { iaasUgcEmail: 'borrador@example.invalid' };
    const configure = (mail: string) => ({
      [pack.id]: { [iaas.id]: { iaasUgcEmail: { mode: 'fixed' as const, value: mail } } },
    });
    const oldPolicy = configure('oficina-anterior@example.invalid');
    const newPolicy = configure('oficina-nueva@example.invalid');
    let draft: TransferPaperworkDraft | undefined;
    for (const document of pack.documents) {
      draft = applyTransferPaperworkAction(
        pack,
        { type: 'review', documentId: document.id },
        data,
        sources,
        draft,
        recordedAt,
        oldPolicy
      );
    }
    const changed = buildTransferPaperworkDraft(pack, data, sources, draft, amendedAt, newPolicy);
    expect(changed.documents?.[iaas.id]).toBeUndefined();
    expect(changed.documents?.[covid.id]?.review).toBeDefined();
    expect(changed.documents?.[ambulance.id]?.review).toBeDefined();
    expect(changed.values.iaasUgcEmail).toBeUndefined();
    expect(
      getTransferPaperworkDocumentStatus(
        iaas,
        data,
        sources,
        draft,
        getTransferPaperworkDocumentConfiguration(newPolicy, pack.id, iaas)
      ).state
    ).toBe('pending-review');
  });

  it('registra un envío manual solo para la revisión vigente y conserva el recibo al reabrir', () => {
    const values = { covidFever: 'No' };
    const send = { type: 'send', documentId: covid.id } as const;
    const review = { type: 'review', documentId: covid.id } as const;
    expect(
      applyTransferPaperworkAction(pack, send, values, sources, undefined, amendedAt)
    ).toBeUndefined();
    expect(
      applyTransferPaperworkAction(pack, review, values, {}, undefined, amendedAt)
    ).toBeUndefined();

    const draft = applyTransferPaperworkAction(
      pack,
      review,
      values,
      sources,
      undefined,
      recordedAt
    );
    expect(
      applyTransferPaperworkAction(pack, send, { covidFever: 'Sí' }, sources, draft, amendedAt)
    ).toBeUndefined();
    const sent = applyTransferPaperworkAction(pack, send, values, sources, draft, amendedAt);
    if (!sent) throw new Error('El envío manual de prueba debería poder registrarse');
    expect(sent?.documents?.[covid.id]?.sent).toEqual({
      ...draft?.documents?.[covid.id]?.review,
      sentAt: amendedAt,
    });
    expect(getTransferPaperworkDocumentStatus(covid, values, sources, sent)).toMatchObject({
      state: 'sent',
      reviewedAt: recordedAt,
      sentAt: amendedAt,
    });
    expect(
      applyTransferPaperworkAction(pack, send, values, sources, sent, amendedAt)
    ).toBeUndefined();

    const reopened = applyTransferPaperworkAction(
      pack,
      { type: 'reopen', documentId: covid.id },
      values,
      sources,
      sent,
      amendedAt
    );
    expect(getTransferPaperworkDocumentStatus(covid, values, sources, reopened)).toEqual({
      state: 'pending-review',
      lastSentAt: amendedAt,
    });
    expect(
      getTransferPaperworkDocumentStatus(
        covid,
        values,
        sources,
        invalidateTransferPaperworkReview(sent, amendedAt)
      )
    ).toEqual({ state: 'pending-review', lastSentAt: amendedAt });
    expect(
      applyTransferPaperworkAction(pack, review, values, sources, reopened, recordedAt)
    ).toBeUndefined();
    const nextReview = applyTransferPaperworkAction(
      pack,
      review,
      values,
      sources,
      reopened,
      amendedAt
    );
    const resentAt = '2026-04-03T12:00:00.000Z';
    const resent = applyTransferPaperworkAction(pack, send, values, sources, nextReview, resentAt);
    expect(resent?.documents?.[covid.id]?.sentHistory).toEqual([sent?.documents?.[covid.id]?.sent]);
    expect(resent?.documents?.[covid.id]?.sent?.reviewedAt).toBe(amendedAt);
  });

  it('reconoce alias del mismo destino e invalida la revisión si el paciente cambia de hospital', () => {
    const draft = applyTransferPaperworkAction(
      pack,
      { type: 'review', documentId: covid.id },
      {},
      sources,
      undefined,
      recordedAt
    );
    if (!draft) throw new Error('La revisión de prueba debería poder guardarse');
    expect(
      getTransferPaperworkDocumentStatus(covid, {}, { ...sources, receivingCenter: 'HDS' }, draft)
        .state
    ).toBe('reviewed');
    expect(
      getTransferPaperworkDocumentStatus(covid, {}, { ...sources, receivingCenter: 'Otro' }, draft)
        .state
    ).toBe('pending-review');
    const returned = invalidateTransferPaperworkReview(draft, amendedAt);
    expect(getTransferPaperworkDocumentStatus(covid, {}, sources, returned).state).toBe(
      'pending-review'
    );
  });
});
