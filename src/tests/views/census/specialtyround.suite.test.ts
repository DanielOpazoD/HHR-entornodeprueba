import {
  DEFAULT_TRANSFER_ESCORT,
  EVACUATION_METHOD_AEROCARDAL,
  EVACUATION_METHOD_COMMERCIAL,
  EVACUATION_METHOD_OTHER,
  RECEIVING_CENTER_OTHER,
} from '@/constants/clinicalMovementConstants';
import { createEmptyPatient } from '@/domain/patient/patientFactory';
import { resolveSpecialtyRoundRule } from '@/features/census/components/specialty-round/specialtyRoundModel';
import { upsertSpecialtyRule } from '@/features/census/components/specialty-round/specialtyRulesEditorModel';
import {
  historicalMonthRange,
  summarizeCurrentDiagnoses,
  summarizeHistoricalAssociations,
} from '@/features/census/components/specialty-round/specialtyRulesHistoryModel';
import {
  isValidHourMinute,
  resolveValidHourMinuteOrFallback,
} from '@/features/census/controllers/patientMovementCreationSharedController';
import {
  buildTransferValidationErrors,
  resolveTransferInitialTime,
  resolveTransferMethodChangeEffects,
} from '@/features/census/controllers/transferModalController';
import {
  applyTransferPaperworkAction,
  buildTransferPaperworkDraft,
  getRecordedTransferAssessments,
  getSavedMovementPaperwork,
  getTransferPaperworkDocumentStatus,
  getTransferPaperworkSourceValues,
  getTransferPaperworkSubject,
  invalidateTransferPaperworkReview,
} from '@/features/census/controllers/transferPaperworkController';
import type { SpecialtyCatalogRule } from '@/features/census/services/specialtyJevClient';
import { resolveTransferPaperworkPack } from '@/features/census/services/transfer-paperwork/catalog';
import { getTransferPaperworkDocumentConfiguration } from '@/features/census/services/transfer-paperwork/configuration';
import { buildTransferPaperworkDocument } from '@/features/census/services/transfer-paperwork/download';
import { DataFactory } from '@/tests/factories/DataFactory';
import type { DailyRecord } from '@/types/domain/dailyRecord';
import type { TransferPaperworkDraft } from '@/types/domain/movements';
import type { PatientData } from '@/types/domain/patient';
import PizZip from 'pizzip';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('specialtyRoundRuleMemory', () => {
  const assign = (id: string, specialty: string): SpecialtyCatalogRule => ({
    id,
    kind: 'assign',
    cie10Code: 'J18.9',
    specialty,
    scope: 'all',
    revision: 1,
  });
  describe('round preview matches server specialty precedence', () => {
    it('normalizes codes, uses active memory and preserves explicit manual-review decisions', () => {
      const explicit = [assign('base', 'Med Interna')];
      const memory = [assign('memory', 'Cirugía')];
      expect(resolveSpecialtyRoundRule(explicit, ' j18.9 ', memory)).toBe('Cirugía');
      expect(resolveSpecialtyRoundRule(explicit, 'J18.9')).toBe('Med Interna');
      expect(
        resolveSpecialtyRoundRule(
          [{ id: 'review', kind: 'review', cie10Code: 'J18.9', scope: 'all', revision: 1 }],
          'J18.9',
          memory
        )
      ).toBeNull();
      expect(
        resolveSpecialtyRoundRule(explicit, 'J18.9', [
          assign('a', 'Cirugía'),
          assign('b', 'Psiquiatría'),
        ])
      ).toBeNull();
    });
  });
});

describe('specialtyRulesEditorModel', () => {
  describe('diagnosis rule staging', () => {
    it('uses one normalized code across repeated clicks and increments only changed decisions', () => {
      const first = upsertSpecialtyRule([], ' j18.9 ', 'Med Interna');
      const repeated = upsertSpecialtyRule(first, 'J18.9', 'Med Interna');
      expect(repeated).toEqual(first);
      const changed = upsertSpecialtyRule(repeated, 'J18.9', 'Cirugía');
      expect(changed).toHaveLength(1);
      expect(changed[0]).toMatchObject({ cie10Code: 'J18.9', specialty: 'Cirugía', revision: 2 });
      expect(upsertSpecialtyRule(changed, 'J18.9', 'review')[0]).not.toHaveProperty('specialty');
    });
  });
});

describe('specialtyRulesHistoryModel', () => {
  const patient = (overrides: Partial<PatientData>): PatientData =>
    ({
      patientName: 'Paciente sintético',
      isBlocked: false,
      cie10Code: 'J18.9',
      cie10Description: 'Neumonía',
      specialty: 'Med Interna',
      ...overrides,
    }) as PatientData;
  const record = (date: string, beds: Record<string, PatientData>): DailyRecord =>
    ({ date, beds }) as DailyRecord;

  describe('specialty rule diagnosis sources', () => {
    it.each([undefined, '', 'Otro', 'Desconocida'])(
      'excludes unsupported specialty %s from associations and suggestions',
      specialty => {
        const beds = { R1: patient({ specialty }) };
        expect(summarizeHistoricalAssociations([record('2026-09-10', beds)])).toEqual([]);
        expect(summarizeCurrentDiagnoses(beds)[0].suggestedSpecialty).toBe('');
      }
    );

    it('retains a valid specialty after trimming historical source text', () => {
      const beds = { R1: patient({ specialty: ' Med Interna ' }) };
      expect(summarizeCurrentDiagnoses(beds)[0].suggestedSpecialty).toBe('Med Interna');
      expect(summarizeHistoricalAssociations([record('2026-09-10', beds)])).toEqual([
        { code: 'J18.9', specialty: 'Med Interna', observations: 1, lastDate: '2026-09-10' },
      ]);
    });

    it('groups current hospitalised mother and clinical crib diagnoses, excluding empty beds', () => {
      const result = summarizeCurrentDiagnoses({
        R1: patient({ clinicalCrib: patient({ cie10Code: 'F23', specialty: '' }) }),
        R2: patient({ patientName: '', cie10Code: 'A00' }),
        R3: patient({ cie10Code: 'j18.9', specialty: 'Pediatría' }),
      });
      expect(result).toEqual([
        expect.objectContaining({ code: 'F23', patients: 1, suggestedSpecialty: '' }),
        expect.objectContaining({ code: 'J18.9', patients: 2, suggestedSpecialty: '' }),
      ]);
    });

    it('keeps conflicting historical pairings separate without exposing patient identity', () => {
      const result = summarizeHistoricalAssociations([
        record('2026-09-10', { R1: patient({ specialty: 'Med Interna' }) }),
        record('2026-09-11', {
          R1: patient({ specialty: 'Pediatría' }),
          R2: patient({ specialty: 'Med Interna' }),
        }),
      ]);
      expect(result).toEqual([
        { code: 'J18.9', specialty: 'Med Interna', observations: 2, lastDate: '2026-09-11' },
        { code: 'J18.9', specialty: 'Pediatría', observations: 1, lastDate: '2026-09-11' },
      ]);
      expect(JSON.stringify(result)).not.toContain('Paciente sintético');
    });

    it('reads at most one completed month and excludes the current clinical day', () => {
      expect(historicalMonthRange('2026-09', '2026-09-24')).toEqual({
        start: '2026-09-01',
        end: '2026-09-23',
      });
      expect(historicalMonthRange('2026-08', '2026-09-24')).toEqual({
        start: '2026-08-01',
        end: '2026-08-31',
      });
      expect(historicalMonthRange('2026-09', '2026-09-01')).toBeNull();
      expect(historicalMonthRange('2026-10', '2026-09-24')).toBeNull();
    });
  });
});

describe('timeInputController', () => {
  describe('timeInputController', () => {
    it('validates canonical HH:mm values', () => {
      expect(isValidHourMinute('00:00')).toBe(true);
      expect(isValidHourMinute('23:59')).toBe(true);
      expect(isValidHourMinute(' 08:30 ')).toBe(true);
    });

    it('rejects malformed or out-of-range values', () => {
      expect(isValidHourMinute('24:00')).toBe(false);
      expect(isValidHourMinute('9:00')).toBe(false);
      expect(isValidHourMinute('10:60')).toBe(false);
      expect(isValidHourMinute(undefined)).toBe(false);
      expect(isValidHourMinute('')).toBe(false);
    });

    it('resolves valid time and falls back for invalid input', () => {
      expect(resolveValidHourMinuteOrFallback(' 10:15 ', '09:00')).toBe('10:15');
      expect(resolveValidHourMinuteOrFallback('25:10', '09:00')).toBe('09:00');
    });
  });
});

describe('transferModalController', () => {
  describe('transferModalController', () => {
    it('resolves transfer time preferring initial time', () => {
      expect(resolveTransferInitialTime('10:15', '12:00')).toBe('10:15');
      expect(resolveTransferInitialTime(' 10:15 ', '12:00')).toBe('10:15');
      expect(resolveTransferInitialTime('99:99', '12:00')).toBe('12:00');
      expect(resolveTransferInitialTime(undefined, '12:00')).toBe('12:00');
    });

    it('maps validation errors including escort error', () => {
      const errors = buildTransferValidationErrors({
        recordDate: '2024-12-11',
        movementDate: '2024-12-11',
        evacuationMethod: EVACUATION_METHOD_OTHER,
        evacuationMethodOther: '',
        receivingCenter: RECEIVING_CENTER_OTHER,
        receivingCenterOther: '',
        transferEscort: '',
        transferTime: '99:99',
      });

      expect(errors.time).toBeTypeOf('string');
      expect(errors.otherCenter).toBeTypeOf('string');
      expect(errors.otherEvacuation).toBeTypeOf('string');
      expect(errors.escort).toBeTypeOf('string');
    });

    it('does not return escort error for Aerocardal even with empty escort', () => {
      const errors = buildTransferValidationErrors({
        recordDate: '2024-12-11',
        movementDate: '2024-12-11',
        evacuationMethod: EVACUATION_METHOD_AEROCARDAL,
        evacuationMethodOther: '',
        receivingCenter: RECEIVING_CENTER_OTHER,
        receivingCenterOther: 'Centro externo',
        transferEscort: '',
        transferTime: '10:00',
      });

      expect(errors.escort).toBeUndefined();
    });

    it('returns transfer method side effects for commercial and non-other method', () => {
      const commercialEffects = resolveTransferMethodChangeEffects({
        nextMethod: EVACUATION_METHOD_COMMERCIAL,
      });
      const fachEffects = resolveTransferMethodChangeEffects({
        nextMethod: 'Avión FACH',
      });

      expect(commercialEffects).toEqual({
        nextTransferEscort: DEFAULT_TRANSFER_ESCORT,
        shouldClearEvacuationMethodOther: true,
      });
      expect(fachEffects).toEqual({
        nextTransferEscort: undefined,
        shouldClearEvacuationMethodOther: true,
      });
    });
  });
});

describe('transferPaperworkController', () => {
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
      expect(getRecordedTransferAssessments({ ...assessed, clinicalEpisodeId: 'otro' })).toEqual(
        []
      );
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
      const resent = applyTransferPaperworkAction(
        pack,
        send,
        values,
        sources,
        nextReview,
        resentAt
      );
      expect(resent?.documents?.[covid.id]?.sentHistory).toEqual([
        sent?.documents?.[covid.id]?.sent,
      ]);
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
        getTransferPaperworkDocumentStatus(
          covid,
          {},
          { ...sources, receivingCenter: 'Otro' },
          draft
        ).state
      ).toBe('pending-review');
      const returned = invalidateTransferPaperworkReview(draft, amendedAt);
      expect(getTransferPaperworkDocumentStatus(covid, {}, sources, returned).state).toBe(
        'pending-review'
      );
    });
  });
});

describe('transferPaperworkFoffice', () => {
  const foffice = process.env.FOFFICE_BIN || 'foffice';
  const hasFoffice = spawnSync(foffice, ['--version']).status === 0;
  const patientName = 'Ángela & Prueba';

  it.each(['salvador-ambulance', 'salvador-covid'])(
    'sustituye todos los campos en el XML DOCX de %s sin fugar marcadores (siempre en CI)',
    id => {
      const pack = resolveTransferPaperworkPack('Hospital Salvador');
      const document = pack?.documents.find(item => item.id === id);
      if (!document) throw new Error(`Falta la plantilla ${id} en el catálogo.`);

      const template = resolve('public/docs/transfer-paperwork', `${id}.v1.docx`);
      const bytes = buildTransferPaperworkDocument(document, readFileSync(template), {
        patientName,
        rut: '99.999.999-9',
        diagnosis: 'Diagnóstico de prueba',
        ambulancePreparedBy: 'Enfermera de Prueba',
        covidContact: 'Sí',
        covidFever: 'No',
        covidPreparedBy: 'Enfermera de Prueba',
      });
      const xml = new PizZip(bytes).file('word/document.xml')?.asText() ?? '';
      expect(xml).toContain('Ángela &amp; Prueba');
      expect(xml).toContain('Enfermera de Prueba');
      if (id === 'salvador-ambulance') {
        expect(xml).toContain('Diagnóstico de prueba');
      }
      expect(xml).not.toMatch(/\{\{[A-Za-z]+\}\}/);
    }
  );

  it.skipIf(!hasFoffice).each(['salvador-ambulance', 'salvador-covid'])(
    'conserva la paginación de %s y genera un PDF legible con F-Office',
    id => {
      const pack = resolveTransferPaperworkPack('Hospital Salvador');
      const document = pack?.documents.find(item => item.id === id);
      if (!document) throw new Error(`Falta la plantilla ${id} en el catálogo.`);

      const template = resolve('public/docs/transfer-paperwork', `${id}.v1.docx`);
      const output = mkdtempSync(join(tmpdir(), 'hhr-prueba-formulario-'));
      const docx = join(output, `${id}.docx`);
      const pdf = join(output, `${id}.pdf`);
      try {
        const bytes = buildTransferPaperworkDocument(document, readFileSync(template), {
          patientName,
          rut: '99.999.999-9',
          diagnosis: 'Diagnóstico de prueba',
          ambulancePreparedBy: 'Enfermera de Prueba',
          covidContact: 'Sí',
          covidFever: 'No',
          covidPreparedBy: 'Enfermera de Prueba',
        });
        writeFileSync(docx, bytes);
        const rendered = JSON.parse(
          execFileSync(
            process.execPath,
            ['scripts/preview-transfer-docx.mjs', docx, pdf, template],
            {
              encoding: 'utf8',
              stdio: 'pipe',
              timeout: 20_000,
            }
          )
        ) as { paginas: number };
        const { blocks } = JSON.parse(
          execFileSync(foffice, ['read', docx, '--format', 'json', '--no-system-fonts'], {
            encoding: 'utf8',
            stdio: 'pipe',
            timeout: 10_000,
          })
        ) as { blocks: { text?: string }[] };
        const text = blocks.map(block => block.text ?? '').join('\n');
        expect(text).toContain(patientName);
        expect(text).toContain('Enfermera de Prueba');
        if (id === 'salvador-ambulance') {
          expect(text).toContain('Diagnóstico de prueba');
        }
        expect(text).not.toMatch(/\{\{[A-Za-z]+\}\}/);
        expect(rendered.paginas).toBeGreaterThan(0);
        expect(readFileSync(pdf).subarray(0, 5).toString()).toBe('%PDF-');
      } finally {
        rmSync(output, { recursive: true, force: true });
      }
    }
  );
});
