import { hydrateClinicalDocumentRecord } from '@/domain/clinical-documents/compatibility';
import { CLINICAL_DOCUMENT_DEFINITION_REGISTRY } from '@/domain/clinical-documents/definitions';
import type { ClinicalDocumentType } from '@/domain/clinical-documents/entities';
import {
  buildClinicalDocumentAiImportedRecord,
  buildClinicalDocumentAiImportSections,
  parseClinicalDocumentAiImportJson,
  sanitizeClinicalDocumentAiImportSourceText,
  validateClinicalDocumentAiImportFile,
  validateClinicalDocumentAiImportSourceText,
} from '@/features/clinical-documents/controllers/clinicalDocumentAiImportController';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import { describe, expect, it } from 'vitest';

describe('clinicalDocumentAiImportController', () => {
  describe('clinicalDocumentAiImportController', () => {
    it('parses simplified AI JSON and rejects missing clinical sections', () => {
      const parsed = parseClinicalDocumentAiImportJson(
        JSON.stringify({
          antecedentes: 'HTA.',
          historiaEvolucionClinica: 'Traslado por neumonia.',
          examenesComplementarios: '',
          diagnosticosEgreso: 'Neumonia adquirida en la comunidad.',
          planEgreso: 'Continuar manejo antibiotico en hospital receptor.',
        })
      );

      expect(parsed.status).toBe('success');
      expect(parsed.data?.planEgreso).toBe('Continuar manejo antibiotico en hospital receptor.');

      const invalid = parseClinicalDocumentAiImportJson('{"antecedentes":"HTA"}');

      expect(invalid.status).toBe('failed');
      if (invalid.status === 'failed') {
        expect(invalid.error).toContain('respuesta IA');
      }
    });

    it('removes administrative patient identifiers from parsed import sections', () => {
      const parsed = parseClinicalDocumentAiImportJson(
        JSON.stringify({
          antecedentes:
            'Nombre completo: Juan Perez Hanga.\nRUT: 12.345.678-9\nHTA. Diabetes mellitus tipo 2.',
          historiaEvolucionClinica:
            'Paciente: Maria Rapa Nui.\nEvoluciona estable durante traslado.',
          examenesComplementarios: 'RUN: 9.876.543-K\nRadiografia de torax compatible.',
          diagnosticosEgreso: 'Neumonia.',
          planEgreso: 'Continuar manejo antibiotico en centro receptor.',
        })
      );

      expect(parsed.status).toBe('success');
      expect(parsed.data?.antecedentes).toBe('HTA. Diabetes mellitus tipo 2.');
      expect(parsed.data?.historiaEvolucionClinica).toBe('Evoluciona estable durante traslado.');
      expect(parsed.data?.examenesComplementarios).toBe('Radiografia de torax compatible.');
    });

    it('sanitizes administrative patient identifiers before sending source text to AI', () => {
      const sanitized = sanitizeClinicalDocumentAiImportSourceText(`
      Nombre completo: Juan Perez Hanga
      Paciente: Maria Rapa Nui
      RUT: 12.345.678-9
      RUN 9.876.543-K
      Ficha: 445566
      Identificacion: ABC-123
      Traslado por neumonia adquirida en la comunidad.
      Tratamiento con ceftriaxona 1 g cada 24 horas.
    `);

      expect(sanitized).not.toContain('Juan Perez');
      expect(sanitized).not.toContain('Maria Rapa Nui');
      expect(sanitized).not.toContain('12.345.678-9');
      expect(sanitized).not.toContain('9.876.543-K');
      expect(sanitized).not.toContain('445566');
      expect(sanitized).not.toContain('ABC-123');
      expect(sanitized).toContain('Traslado por neumonia adquirida en la comunidad.');
      expect(sanitized).toContain('Tratamiento con ceftriaxona 1 g cada 24 horas.');
    });

    it('maps simplified import JSON to epicrisis traslado sections with safe HTML', () => {
      const sections = buildClinicalDocumentAiImportSections({
        antecedentes: 'HTA <controlada>',
        historiaEvolucionClinica: 'Dia 1: estable.\nDia 2: traslado.',
        examenesComplementarios: '',
        diagnosticosEgreso: 'Neumonia',
        planEgreso: 'Continuar tratamiento en centro receptor.',
      });

      expect(sections).toEqual([
        {
          id: 'antecedentes',
          title: 'Antecedentes',
          content: '<p>HTA &lt;controlada&gt;</p>',
          order: 0,
          required: true,
          visible: true,
        },
        {
          id: 'historia-evolucion',
          title: 'Historia y evolución clínica',
          content: '<p>Dia 1: estable.<br>Dia 2: traslado.</p>',
          order: 1,
          required: true,
          visible: true,
        },
        {
          id: 'examenes-complementarios',
          title: 'Exámenes complementarios',
          content: '',
          order: 2,
          required: false,
          visible: true,
        },
        {
          id: 'diagnosticos',
          title: 'Diagnósticos de egreso',
          content: '<p>Neumonia</p>',
          order: 3,
          required: false,
          visible: true,
        },
        {
          id: 'plan',
          title: 'Plan de egreso',
          content: '<p>Continuar tratamiento en centro receptor.</p>',
          order: 4,
          required: true,
          visible: true,
        },
      ]);
    });

    it('keeps non-explicit clinical fields empty instead of inferring content', () => {
      const sections = buildClinicalDocumentAiImportSections({
        antecedentes: '',
        historiaEvolucionClinica: 'Traslado por insuficiencia cardiaca.',
        examenesComplementarios: '',
        diagnosticosEgreso: '',
        planEgreso: '',
      });

      expect(sections.find(section => section.id === 'antecedentes')?.content).toBe('');
      expect(sections.find(section => section.id === 'examenes-complementarios')?.content).toBe('');
      expect(sections.find(section => section.id === 'diagnosticos')?.content).toBe('');
      expect(sections.find(section => section.id === 'plan')?.content).toBe('');
    });

    it('builds an editable AI-imported epicrisis traslado record with traceable version metadata', () => {
      const record = buildClinicalDocumentAiImportedRecord({
        payload: {
          antecedentes: 'HTA.',
          historiaEvolucionClinica: 'Traslado por neumonia.',
          examenesComplementarios: '',
          diagnosticosEgreso: 'Neumonia.',
          planEgreso: '',
        },
        hospitalId: 'hhr',
        actor: {
          uid: 'u1',
          email: 'doctor@test.cl',
          displayName: 'Doctor Test',
          role: 'doctor_urgency',
        },
        episode: {
          patientRut: '11.111.111-1',
          patientName: 'Paciente Test',
          episodeKey: '11.111.111-1__2026-03-06',
          admissionDate: '2026-03-06',
          sourceDailyRecordDate: '2026-03-06',
          sourceBedId: 'R1',
          specialty: 'Medicina',
        },
        patientFieldValues: {
          nombre: 'Paciente Test',
          rut: '11.111.111-1',
          edad: '40a',
          fecnac: '1986-01-01',
          fing: '2026-03-06',
          finf: '2026-03-06',
          hinf: '10:30',
        },
        medico: 'Doctor Test',
        especialidad: 'Medicina',
      });

      expect(record).toMatchObject({
        documentType: 'epicrisis_traslado',
        templateId: 'epicrisis_traslado',
        title: 'Epicrisis traslado',
        status: 'draft',
        isLocked: false,
        versionHistory: [
          expect.objectContaining({
            version: 1,
            reason: 'ai_import',
            changedSectionIds: [
              'antecedentes',
              'historia-evolucion',
              'examenes-complementarios',
              'diagnosticos',
              'plan',
            ],
          }),
        ],
      });
      expect(record.sections.find(section => section.id === 'plan')?.content).toBe('');
      expect(record.renderedText).toContain('Historia y evolución clínica');
      expect(record.integrityHash).toMatch(/^h/);
    });

    it('validates supported source files before extraction', () => {
      expect(
        validateClinicalDocumentAiImportFile({
          name: 'traslado.pdf',
          type: 'application/pdf',
          size: 1024,
        })
      ).toEqual({ ok: true });

      expect(
        validateClinicalDocumentAiImportFile({
          name: 'imagen.png',
          type: 'image/png',
          size: 1024,
        })
      ).toMatchObject({
        ok: false,
        message: 'Solo se aceptan archivos PDF o DOCX para importar con IA.',
      });

      expect(
        validateClinicalDocumentAiImportFile({
          name: 'traslado.pdf',
          type: 'application/pdf',
          size: 9 * 1024 * 1024,
        })
      ).toMatchObject({
        ok: false,
        message: 'El archivo supera el máximo permitido de 8 MB.',
      });
    });

    it('validates extracted source text before calling AI', () => {
      expect(validateClinicalDocumentAiImportSourceText('Traslado'.repeat(20))).toEqual({
        ok: true,
      });

      expect(validateClinicalDocumentAiImportSourceText('   ')).toMatchObject({
        ok: false,
        message: 'No se pudo extraer texto util del archivo.',
      });
    });
  });
});

describe('clinicalDocumentCompatibility', () => {
  const buildDocument = () =>
    createClinicalDocumentDraft({
      templateId: 'epicrisis',
      hospitalId: 'hhr',
      actor: {
        uid: 'u1',
        email: 'doctor@test.com',
        displayName: 'Doctor Test',
        role: 'doctor_urgency',
      },
      episode: {
        patientRut: '11.111.111-1',
        patientName: 'Paciente Test',
        episodeKey: '11.111.111-1__2026-03-06',
        admissionDate: '2026-03-06',
        sourceDailyRecordDate: '2026-03-06',
        sourceBedId: 'R1',
        specialty: 'Cirugía',
      },
      patientFieldValues: {
        nombre: 'Paciente Test',
        rut: '11.111.111-1',
        edad: '40a',
        fecnac: '1986-01-01',
        fing: '2026-03-06',
        finf: '2026-03-06',
        hinf: '10:30',
      },
      medico: 'Doctor Test',
      especialidad: 'Cirugía',
    });

  describe('clinical document compatibility', () => {
    it('hydrates legacy defaults and epicrisis section labels', () => {
      const document = buildDocument();
      document.patientInfoTitle = '';
      document.footerMedicoLabel = '';
      document.footerEspecialidadLabel = '';

      const hydrated = hydrateClinicalDocumentRecord(document);

      expect(hydrated.patientInfoTitle).toBe('Información del Paciente');
      expect(hydrated.footerMedicoLabel).toBe('Médico');
      expect(hydrated.footerEspecialidadLabel).toBe('Especialidad');
      expect(hydrated.sections.some(section => section.title === 'Diagnósticos de egreso')).toBe(
        true
      );
      expect(hydrated.sections.some(section => section.title === 'Indicaciones al alta')).toBe(
        true
      );
    });

    it('hydrates empty section titles with a safe fallback title', () => {
      const document = buildDocument();
      document.sections = document.sections.map((section, index) =>
        index === 0 ? { ...section, title: '   ' } : section
      );

      const hydrated = hydrateClinicalDocumentRecord(document);

      expect(hydrated.sections[0]?.title).toBe('Sección 1');
    });

    it('hydrates evolucion documents with diagnosticos actuales after historia y evolución clínica', () => {
      const document = createClinicalDocumentDraft({
        templateId: 'evolucion',
        hospitalId: 'hhr',
        actor: {
          uid: 'u1',
          email: 'doctor@test.com',
          displayName: 'Doctor Test',
          role: 'doctor_urgency',
        },
        episode: {
          patientRut: '11.111.111-1',
          patientName: 'Paciente Test',
          episodeKey: '11.111.111-1__2026-03-06',
          admissionDate: '2026-03-06',
          sourceDailyRecordDate: '2026-03-06',
          sourceBedId: 'R1',
          specialty: 'Cirugía',
        },
        patientFieldValues: {
          nombre: 'Paciente Test',
          rut: '11.111.111-1',
          edad: '40a',
          fecnac: '1986-01-01',
          fing: '2026-03-06',
          finf: '2026-03-06',
          hinf: '10:30',
        },
        medico: 'Doctor Test',
        especialidad: 'Cirugía',
      });
      document.sections = document.sections.filter(section => section.id !== 'diagnosticos');

      const hydrated = hydrateClinicalDocumentRecord(document);

      expect(hydrated.sections.map(section => section.id)).toEqual([
        'antecedentes',
        'historia-evolucion',
        'diagnosticos',
        'plan',
      ]);
      expect(hydrated.sections[2]?.title).toBe('Diagnósticos actuales');
    });

    it('defaults legacy annex print inclusion to true', () => {
      const document = buildDocument();
      document.annexContent = '<p>Anexo</p>';
      delete document.annexIncludedInPrint;

      const hydrated = hydrateClinicalDocumentRecord(document);

      expect(hydrated.annexIncludedInPrint).toBe(true);
    });

    it('defaults legacy patient signature inclusion to true', () => {
      const document = buildDocument();
      delete document.includePatientSignature;

      const hydrated = hydrateClinicalDocumentRecord(document);

      expect(hydrated.includePatientSignature).toBe(true);
    });

    it('preserves episode-close locks while clearing retired bare locks', () => {
      const closedEpisodeDocument = {
        ...buildDocument(),
        isLocked: true,
        lockedReason: 'episode_closed' as const,
        lockedAt: '2026-03-06T12:00:00.000Z',
      };
      const retiredSignatureLockDocument = {
        ...buildDocument(),
        isLocked: true,
      };

      expect(hydrateClinicalDocumentRecord(closedEpisodeDocument)).toMatchObject({
        isLocked: true,
        lockedReason: 'episode_closed',
        lockedAt: '2026-03-06T12:00:00.000Z',
      });
      expect(hydrateClinicalDocumentRecord(retiredSignatureLockDocument).isLocked).toBe(false);
    });

    it('preserves audit actors as stored without fabricating legacy placeholders', () => {
      const incompleteActor = {
        uid: 'legacy-user',
        email: 'legacy@hospital.cl',
      };
      const document = {
        ...buildDocument(),
        audit: {
          createdAt: '2026-03-06T10:00:00.000Z',
          createdBy: incompleteActor,
          updatedAt: '2026-03-06T11:00:00.000Z',
          updatedBy: incompleteActor,
          signatureRevocations: [
            {
              revokedAt: '2026-03-06T12:00:00.000Z',
              revokedBy: incompleteActor,
              reason: 'Corrección',
            },
          ],
        },
        versionHistory: [
          {
            version: 1,
            savedAt: '2026-03-06T10:30:00.000Z',
            savedBy: incompleteActor,
            reason: 'manual' as const,
          },
        ],
      } as unknown as ReturnType<typeof buildDocument>;

      const hydrated = hydrateClinicalDocumentRecord(document);

      expect(hydrated.audit.createdBy).toEqual(incompleteActor);
      expect(hydrated.audit.updatedBy).toEqual(incompleteActor);
      expect(hydrated.audit.signatureRevocations?.[0]?.revokedBy).toEqual(incompleteActor);
      expect(hydrated.versionHistory[0]?.savedBy).toEqual(incompleteActor);
    });
  });
});

describe('clinicalDocumentDefinitionRegistry', () => {
  const SUPPORTED_TYPES: ClinicalDocumentType[] = [
    'epicrisis',
    'evolucion',
    'informe_medico',
    'epicrisis_traslado',
    'otro',
  ];

  describe('clinicalDocumentDefinitionRegistry', () => {
    it.each(SUPPORTED_TYPES)('has a valid printable definition for %s', type => {
      const definition = CLINICAL_DOCUMENT_DEFINITION_REGISTRY[type];

      expect(definition).toBeDefined();
      expect(Number.isFinite(definition.schemaVersion)).toBe(true);
      expect(definition.printOptions).toMatchObject({
        pageSize: 'letter',
        mode: 'inline_browser_print',
      });
    });
  });
});
