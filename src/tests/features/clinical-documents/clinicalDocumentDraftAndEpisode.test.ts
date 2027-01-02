import { hydrateClinicalDocumentRecord } from '@/domain/clinical-documents/compatibility';
import { CLINICAL_DOCUMENT_DEFINITION_REGISTRY } from '@/domain/clinical-documents/definitions';
import type {
  ClinicalDocumentSection,
  ClinicalDocumentType,
} from '@/domain/clinical-documents/entities';
import { resolveAutosaveIndicatorState } from '@/features/clinical-documents/components/ClinicalDocumentStatusBar';
import { resolveClinicalDocumentInsertTarget } from '@/features/clinical-documents/components/ClinicalDocumentsWorkspace';
import {
  parseClinicalAttachmentRecord,
  safeParseClinicalAttachmentRecord,
} from '@/features/clinical-documents/contracts/clinicalAttachmentRuntimeContracts';
import {
  parseClinicalDocumentAiImportJson as parseContractAiImportJson,
  sanitizeClinicalDocumentAiImportSourceText as sanitizeContractAiImportSourceText,
  validateClinicalDocumentAiImportSourceText as validateContractAiImportSourceText,
} from '@/features/clinical-documents/contracts/clinicalDocumentAiImportContract';
import {
  CLINICAL_ATTACHMENT_COMPRESSIBLE_IMAGE_MAX_BYTES,
  CLINICAL_ATTACHMENT_DIRECT_IMAGE_MAX_BYTES,
  CLINICAL_ATTACHMENT_DOCUMENT_MAX_BYTES,
  CLINICAL_ATTACHMENT_INLINE_IMAGE_MAX_BYTES,
  resolveClinicalAttachmentFilePolicy,
} from '@/features/clinical-documents/controllers/clinicalAttachmentFilePolicy';
import {
  buildClinicalAttachmentStoragePath,
  normalizeClinicalAttachmentRutKey,
  sanitizeClinicalAttachmentFileName,
} from '@/features/clinical-documents/controllers/clinicalAttachmentPathController';
import {
  buildClinicalDocumentAiImportedRecord,
  buildClinicalDocumentAiImportSections,
  parseClinicalDocumentAiImportJson,
  sanitizeClinicalDocumentAiImportSourceText,
  validateClinicalDocumentAiImportFile,
  validateClinicalDocumentAiImportSourceText,
} from '@/features/clinical-documents/controllers/clinicalDocumentAiImportController';
import {
  resolveClinicalDocumentDraftLoadAction,
  shouldApplyClinicalDocumentPendingRemoteUpdate,
} from '@/features/clinical-documents/controllers/clinicalDocumentDraftRemoteSyncController';
import {
  resolveClinicalDocumentEmptySectionTemplate,
  resolveClinicalDocumentMandatoryListType,
} from '@/features/clinical-documents/controllers/clinicalDocumentEmptySectionTemplateController';
import {
  buildClinicalDocumentEpisodeContext,
  buildClinicalDocumentPatientFieldValues,
} from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeController';
import { serializeClinicalDocument } from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import {
  createClinicalUpdateSection,
  type ClinicalDocumentDraftBaseState,
} from '@/features/clinical-documents/hooks/clinicalDocumentDraftReducer';
import { resolveClinicalDocumentDraftLoad } from '@/features/clinical-documents/use-cases/clinicalDocumentEditorUseCases';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it, vi } from 'vitest';

const buildEpicrisisDraft = (specialty = 'Cirugía') =>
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
      specialty,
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
    especialidad: specialty,
  });

describe('clinicalAttachmentFilePolicy', () => {
  const buildFile = (size: number, type: string, name = 'archivo.bin'): File =>
    new File([new Uint8Array(size)], name, { type });

  describe('resolveClinicalAttachmentFilePolicy', () => {
    it('keeps small pasted images inline', () => {
      const file = buildFile(CLINICAL_ATTACHMENT_INLINE_IMAGE_MAX_BYTES, 'image/png', 'mini.png');

      expect(resolveClinicalAttachmentFilePolicy(file, { source: 'pasted-image' })).toMatchObject({
        action: 'inline_image',
        fileKind: 'image',
      });
    });

    it('routes medium images to Storage without compression', () => {
      const file = buildFile(
        CLINICAL_ATTACHMENT_INLINE_IMAGE_MAX_BYTES + 1,
        'image/jpeg',
        'foto.jpg'
      );

      expect(resolveClinicalAttachmentFilePolicy(file, { source: 'pasted-image' })).toMatchObject({
        action: 'storage_image',
        fileKind: 'image',
      });
    });

    it('routes small picker images to Storage instead of embedding them inline', () => {
      const file = buildFile(64 * 1024, 'image/png', 'adjunto.png');

      expect(resolveClinicalAttachmentFilePolicy(file, { source: 'file-picker' })).toMatchObject({
        action: 'storage_image',
        fileKind: 'image',
      });
    });

    it('routes large images to compression before Storage upload', () => {
      const file = buildFile(
        CLINICAL_ATTACHMENT_DIRECT_IMAGE_MAX_BYTES + 1,
        'image/jpeg',
        'foto-grande.jpg'
      );

      expect(resolveClinicalAttachmentFilePolicy(file, { source: 'file-picker' })).toMatchObject({
        action: 'compress_image',
        fileKind: 'image',
      });
    });

    it('rejects images that are too large for browser-side compression', () => {
      const file = buildFile(
        CLINICAL_ATTACHMENT_COMPRESSIBLE_IMAGE_MAX_BYTES + 1,
        'image/jpeg',
        'enorme.jpg'
      );

      const result = resolveClinicalAttachmentFilePolicy(file, { source: 'file-picker' });

      expect(result.action).toBe('rejected');
      expect(result.message).toContain('demasiado grande');
    });

    it('accepts PDF and DOCX documents up to the document limit', () => {
      const pdf = buildFile(
        CLINICAL_ATTACHMENT_DOCUMENT_MAX_BYTES,
        'application/pdf',
        'informe.pdf'
      );
      const docx = buildFile(
        CLINICAL_ATTACHMENT_DOCUMENT_MAX_BYTES,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'traslado.docx'
      );

      expect(resolveClinicalAttachmentFilePolicy(pdf, { source: 'file-picker' })).toMatchObject({
        action: 'storage_file',
        fileKind: 'pdf',
      });
      expect(resolveClinicalAttachmentFilePolicy(docx, { source: 'file-picker' })).toMatchObject({
        action: 'storage_file',
        fileKind: 'docx',
      });
    });

    it('rejects unsupported files and oversized documents', () => {
      const zip = buildFile(1024, 'application/zip', 'paquete.zip');
      const pdf = buildFile(
        CLINICAL_ATTACHMENT_DOCUMENT_MAX_BYTES + 1,
        'application/pdf',
        'big.pdf'
      );

      expect(resolveClinicalAttachmentFilePolicy(zip, { source: 'file-picker' })).toMatchObject({
        action: 'rejected',
        code: 'unsupported_type',
      });
      expect(resolveClinicalAttachmentFilePolicy(pdf, { source: 'file-picker' })).toMatchObject({
        action: 'rejected',
        code: 'file_too_large',
      });
    });
  });
});

describe('clinicalAttachmentPathController', () => {
  it('normalizes RUTs for stable Storage paths', () => {
    expect(normalizeClinicalAttachmentRutKey('10.000.117-9')).toBe('10000117-9');
    expect(normalizeClinicalAttachmentRutKey('  9.876.543-K ')).toBe('9876543-k');
  });

  it('preserves full alphanumeric passport keys instead of stripping letters to digits', () => {
    expect(normalizeClinicalAttachmentRutKey('C6XXXVHG5')).toBe('c6xxxvhg5');
    expect(normalizeClinicalAttachmentRutKey('  AB-12345  ')).toBe('ab-12345');
    expect(normalizeClinicalAttachmentRutKey('ABCDEF')).toBe('abcdef');
  });

  it('sanitizes filenames while preserving useful extensions', () => {
    expect(sanitizeClinicalAttachmentFileName(' Eco abdomen final (1).PDF ')).toBe(
      'Eco-abdomen-final-1.PDF'
    );
    expect(sanitizeClinicalAttachmentFileName('***')).toBe('archivo');
  });

  it('builds a patient and hospitalization scoped Storage path', () => {
    expect(
      buildClinicalAttachmentStoragePath({
        hospitalId: 'hhr',
        patientRut: '10.000.117-9',
        episodeKey: '10.000.117-9__2026-04-15',
        attachmentId: 'att_123',
        fileName: 'Informe externo.pdf',
      })
    ).toBe(
      'clinical-attachments/hhr/10000117-9/10000117-9__2026-04-15/att_123/Informe-externo.pdf'
    );
  });
});

describe('clinicalAttachmentRuntimeContracts', () => {
  const buildAttachmentRecord = () => ({
    id: 'att_1',
    hospitalId: 'hhr',
    patientRut: '10.000.117-9',
    patientRutKey: '10000117-9',
    patientName: 'Paciente Test',
    episodeKey: '10.000.117-9__2026-04-15',
    documentId: 'doc_1',
    documentType: 'epicrisis',
    sectionId: 'annexes',
    storagePath: 'clinical-attachments/hhr/10000117-9/episode/att_1/informe.pdf',
    downloadUrl: 'https://storage.test/informe.pdf',
    originalFileName: 'informe.pdf',
    displayName: 'Informe PDF',
    contentType: 'application/pdf',
    fileKind: 'pdf',
    sizeBytes: 1024,
    status: 'active',
    createdAt: '2026-05-21T10:00:00.000Z',
    createdBy: {
      uid: 'u1',
      email: 'doctor@example.com',
      displayName: 'Doctor',
      role: 'doctor_urgency',
    },
    updatedAt: '2026-05-21T10:00:00.000Z',
    updatedBy: {
      uid: 'u1',
      email: 'doctor@example.com',
      displayName: 'Doctor',
      role: 'doctor_urgency',
    },
  });

  it('parses a valid clinical attachment record', () => {
    expect(parseClinicalAttachmentRecord(buildAttachmentRecord())).toMatchObject({
      id: 'att_1',
      patientRutKey: '10000117-9',
      fileKind: 'pdf',
      status: 'active',
    });
  });

  it.each([
    { field: 'fileKind', value: 'zip' },
    { field: 'sizeBytes', value: -1 },
  ])('rejects an independently invalid $field', ({ field, value }) => {
    const result = safeParseClinicalAttachmentRecord({
      ...buildAttachmentRecord(),
      [field]: value,
    });

    expect(result.success).toBe(false);
  });
});

describe('clinicalDocumentAiImportContract', () => {
  it('is portable and sanitizes administrative identifiers before AI use', () => {
    const sanitized = sanitizeContractAiImportSourceText(`
      Nombre completo: Juan Perez Hanga
      Paciente: Maria Rapa Nui
      RUT: 12.345.678-9
      Ficha: 445566
      Traslado por neumonia adquirida en la comunidad.
      Tratamiento con ceftriaxona 1 g cada 24 horas.
    `);

    expect(sanitized).not.toContain('Juan Perez Hanga');
    expect(sanitized).not.toContain('Maria Rapa Nui');
    expect(sanitized).not.toContain('12.345.678-9');
    expect(sanitized).not.toContain('445566');
    expect(sanitized).toContain('Traslado por neumonia adquirida en la comunidad.');
    expect(sanitized).toContain('Tratamiento con ceftriaxona 1 g cada 24 horas.');
  });

  it('parses AI JSON without depending on app-only document factories', () => {
    const parsed = parseContractAiImportJson(
      JSON.stringify({
        antecedentes: 'Nombre completo: Juan Perez\nHTA.',
        historiaEvolucionClinica: 'Traslado por neumonia.',
        examenesComplementarios: '',
        diagnosticosEgreso: 'Neumonia.',
        planEgreso: '',
      })
    );

    expect(parsed).toMatchObject({
      status: 'success',
      data: {
        antecedentes: 'HTA.',
        historiaEvolucionClinica: 'Traslado por neumonia.',
      },
    });
  });

  it('validates that source text still has useful clinical content after sanitization', () => {
    const sanitized = sanitizeContractAiImportSourceText(`
      Nombre completo: Juan Perez Hanga
      RUT: 12.345.678-9
    `);

    expect(validateContractAiImportSourceText(sanitized)).toMatchObject({
      ok: false,
      message: 'No se pudo extraer texto util del archivo.',
    });
  });
});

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
        historiaEvolucionClinica: 'Paciente: Maria Rapa Nui.\nEvoluciona estable durante traslado.',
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

describe('clinicalDocumentCompatibility', () => {
  it('hydrates legacy defaults and epicrisis section labels', () => {
    const document = buildEpicrisisDraft();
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
    expect(hydrated.sections.some(section => section.title === 'Indicaciones al alta')).toBe(true);
  });

  it('hydrates empty section titles with a safe fallback title', () => {
    const document = buildEpicrisisDraft();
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
    const document = buildEpicrisisDraft();
    document.annexContent = '<p>Anexo</p>';
    delete document.annexIncludedInPrint;

    const hydrated = hydrateClinicalDocumentRecord(document);

    expect(hydrated.annexIncludedInPrint).toBe(true);
  });

  it('defaults legacy patient signature inclusion to true', () => {
    const document = buildEpicrisisDraft();
    delete document.includePatientSignature;

    const hydrated = hydrateClinicalDocumentRecord(document);

    expect(hydrated.includePatientSignature).toBe(true);
  });

  it('preserves episode-close locks while clearing retired bare locks', () => {
    const closedEpisodeDocument = {
      ...buildEpicrisisDraft(),
      isLocked: true,
      lockedReason: 'episode_closed' as const,
      lockedAt: '2026-03-06T12:00:00.000Z',
    };
    const retiredSignatureLockDocument = {
      ...buildEpicrisisDraft(),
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
      ...buildEpicrisisDraft(),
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
    } as unknown as ReturnType<typeof buildEpicrisisDraft>;

    const hydrated = hydrateClinicalDocumentRecord(document);

    expect(hydrated.audit.createdBy).toEqual(incompleteActor);
    expect(hydrated.audit.updatedBy).toEqual(incompleteActor);
    expect(hydrated.audit.signatureRevocations?.[0]?.revokedBy).toEqual(incompleteActor);
    expect(hydrated.versionHistory[0]?.savedBy).toEqual(incompleteActor);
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

describe('clinicalDocumentDraftHelpers', () => {
  describe('resolveAutosaveIndicatorState', () => {
    it('returns "saving" phase when isSaving is true', () => {
      const state = resolveAutosaveIndicatorState(true, false, '2026-04-11T19:00:00Z');

      expect(state.phase).toBe('saving');
      expect(state.savedAtLabel).toBeNull();
    });

    it('returns "saving" phase even if isDirty is true', () => {
      const state = resolveAutosaveIndicatorState(true, true, undefined);

      expect(state.phase).toBe('saving');
    });

    it('returns "dirty" phase when isDirty is true and not saving', () => {
      const state = resolveAutosaveIndicatorState(false, true, '2026-04-11T19:00:00Z');

      expect(state.phase).toBe('dirty');
      expect(state.savedAtLabel).toBeNull();
    });

    it('returns "saved" phase with formatted time when save completed', () => {
      const state = resolveAutosaveIndicatorState(false, false, '2026-04-11T19:17:00Z');

      expect(state.phase).toBe('saved');
      expect(state.savedAtLabel).toMatch(/^\d{2}:\d{2}$/);
    });

    it('returns "idle" phase when no activity', () => {
      const state = resolveAutosaveIndicatorState(false, false, undefined);

      expect(state.phase).toBe('idle');
      expect(state.savedAtLabel).toBeNull();
    });

    it('returns "saved" with empty label for malformed timestamp', () => {
      const state = resolveAutosaveIndicatorState(false, false, 'not-a-date');

      expect(state.phase).toBe('saved');
      expect(state.savedAtLabel).toBe('');
    });

    it('returns "idle" phase for empty string timestamp', () => {
      const state = resolveAutosaveIndicatorState(false, false, '');

      expect(state.phase).toBe('idle');
    });

    it('prioritizes saving over dirty', () => {
      const state = resolveAutosaveIndicatorState(true, true, '2026-04-11T10:00:00Z');

      expect(state.phase).toBe('saving');
    });

    it('prioritizes dirty over saved', () => {
      const state = resolveAutosaveIndicatorState(false, true, '2026-04-11T10:00:00Z');

      expect(state.phase).toBe('dirty');
    });
  });

  describe('resolveClinicalDocumentInsertTarget', () => {
    it('inserts external clinical text into the active visible editor section', () => {
      const document = buildEpicrisisDraft('Medicina');
      document.sections = document.sections.map(section => ({
        ...section,
        content: section.id === 'antecedentes' ? 'Texto previo' : '',
      }));

      expect(
        resolveClinicalDocumentInsertTarget({
          document,
          activeEditorSectionId: 'antecedentes',
          text: '<p>Laboratorio resumido</p>',
        })
      ).toEqual({
        sectionId: 'antecedentes',
        content: 'Texto previo<br><p>Laboratorio resumido</p>',
      });
    });

    it('falls back to the first visible section when no active editor can receive the text', () => {
      const document = buildEpicrisisDraft('Medicina');
      document.sections = document.sections.map((section, index) => ({
        ...section,
        visible: index === 0 ? false : true,
        content: '',
      }));

      expect(
        resolveClinicalDocumentInsertTarget({
          document,
          activeEditorSectionId: 'annexes',
          text: '<p>Laboratorio resumido</p>',
        })
      ).toEqual({
        sectionId: document.sections[1].id,
        content: '<p>Laboratorio resumido</p>',
      });
    });
  });

  describe('createClinicalUpdateSection', () => {
    const existingSections: ClinicalDocumentSection[] = [
      { id: 'antecedentes', title: 'Antecedentes', content: '', order: 1, visible: true },
      { id: 'historia', title: 'Historia', content: '', order: 2, visible: true },
    ];

    it('creates a section with kind clinical-update', () => {
      const section = createClinicalUpdateSection(existingSections);
      expect(section.kind).toBe('clinical-update');
    });

    it('sets order higher than all existing sections', () => {
      const section = createClinicalUpdateSection(existingSections);
      expect(section.order).toBeGreaterThan(2);
    });

    it('auto-populates updateDate in YYYY-MM-DD format', () => {
      const section = createClinicalUpdateSection(existingSections);
      expect(section.updateDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it('auto-populates updateTime in HH:MM format', () => {
      const section = createClinicalUpdateSection(existingSections);
      expect(section.updateTime).toMatch(/^\d{2}:\d{2}$/);
    });

    it('generates unique IDs for multiple updates', () => {
      const first = createClinicalUpdateSection(existingSections);
      const withFirst = [...existingSections, first];
      const second = createClinicalUpdateSection(withFirst);
      expect(first.id).not.toBe(second.id);
    });

    it('starts with empty content', () => {
      const section = createClinicalUpdateSection(existingSections);
      expect(section.content).toBe('');
    });

    it('is visible and not required', () => {
      const section = createClinicalUpdateSection(existingSections);
      expect(section.visible).toBe(true);
      expect(section.required).toBe(false);
    });

    it('handles empty existing sections', () => {
      const section = createClinicalUpdateSection([]);
      expect(section.order).toBe(1);
    });
  });
});

describe('clinicalDocumentDraftRemoteSyncController', () => {
  const buildEvolucionDocument = () =>
    createClinicalDocumentDraft({
      templateId: 'evolucion',
      hospitalId: 'hhr',
      actor: {
        uid: 'u1',
        email: 'doctor@test.com',
        displayName: 'Doctor Test',
        role: 'medico',
      },
      episode: {
        patientRut: '11.111.111-1',
        patientName: 'Paciente Test',
        episodeKey: 'episodio-1',
        admissionDate: '2026-04-15',
        sourceDailyRecordDate: '2026-04-15',
        sourceBedId: 'R1',
        specialty: 'Medicina',
      },
      patientFieldValues: {},
      medico: 'Doctor Test',
      especialidad: 'Medicina',
    });

  const buildPendingSnapshot = (document = buildEvolucionDocument()) => ({
    document,
    snapshot: serializeClinicalDocument(document),
  });

  it('maps preserve to noop', () => {
    expect(resolveClinicalDocumentDraftLoadAction({ kind: 'preserve' })).toEqual({
      kind: 'noop',
    });
  });

  it('maps clear to a load-document reset action', () => {
    expect(resolveClinicalDocumentDraftLoadAction({ kind: 'clear' })).toEqual({
      kind: 'dispatch',
      action: { type: 'LOAD_DOCUMENT', document: null, snapshot: '' },
    });
  });

  it('maps stage_remote to REMOTE_UPDATE_RECEIVED', () => {
    const document = buildEvolucionDocument();
    const snapshot = serializeClinicalDocument(document);

    expect(
      resolveClinicalDocumentDraftLoadAction({
        kind: 'stage_remote',
        document,
        snapshot,
      })
    ).toEqual({
      kind: 'dispatch',
      action: { type: 'REMOTE_UPDATE_RECEIVED', document, snapshot },
    });
  });

  it('applies pending remote updates only when the staged snapshot is complete and the draft is clean', () => {
    expect(
      shouldApplyClinicalDocumentPendingRemoteUpdate({
        hasPendingRemoteUpdate: true,
        hasLocalDraftChanges: false,
        pendingRemoteState: buildPendingSnapshot(),
      })
    ).toBe(true);

    expect(
      shouldApplyClinicalDocumentPendingRemoteUpdate({
        hasPendingRemoteUpdate: true,
        hasLocalDraftChanges: true,
        pendingRemoteState: buildPendingSnapshot(),
      })
    ).toBe(false);

    expect(
      shouldApplyClinicalDocumentPendingRemoteUpdate({
        hasPendingRemoteUpdate: false,
        hasLocalDraftChanges: false,
        pendingRemoteState: buildPendingSnapshot(),
      })
    ).toBe(false);

    expect(
      shouldApplyClinicalDocumentPendingRemoteUpdate({
        hasPendingRemoteUpdate: true,
        hasLocalDraftChanges: false,
        pendingRemoteState: {
          document: null,
          snapshot: '',
        },
      })
    ).toBe(false);
  });
});

describe('clinicalDocumentEditorUseCases', () => {
  const emptyBaseState: ClinicalDocumentDraftBaseState = {
    snapshot: '',
    updatedAt: '',
  };

  it('stages a remote version when a dirty draft receives a newer update', () => {
    const current = buildEpicrisisDraft();
    const remote = {
      ...buildEpicrisisDraft(),
      id: current.id,
      audit: {
        ...current.audit,
        updatedAt: '2026-03-06T14:00:00.000Z',
      },
    };

    const resolution = resolveClinicalDocumentDraftLoad({
      documents: [remote],
      selectedDocumentId: current.id,
      currentDraft: current,
      baseState: {
        snapshot: JSON.stringify(current),
        updatedAt: current.audit.updatedAt,
      },
      hasLocalDraftChanges: true,
    });

    expect(resolution.kind).toBe('stage_remote');
  });

  it('preserves the open editor when the subscription repeats the same saved document', () => {
    const current = buildEpicrisisDraft();
    const input = {
      documents: [structuredClone(current)],
      selectedDocumentId: current.id,
      currentDraft: current,
      baseState: { snapshot: JSON.stringify(current), updatedAt: current.audit.updatedAt },
      hasLocalDraftChanges: false,
    };
    expect(resolveClinicalDocumentDraftLoad(input).kind).toBe('preserve');
    expect(
      resolveClinicalDocumentDraftLoad({
        ...input,
        documents: [{ ...current, title: 'Nuevo título' }],
      }).kind
    ).toBe('load');
  });

  it('loads the selected document when there are no local conflicts', () => {
    const current = buildEpicrisisDraft();

    const resolution = resolveClinicalDocumentDraftLoad({
      documents: [current],
      selectedDocumentId: current.id,
      currentDraft: null,
      baseState: emptyBaseState,
      hasLocalDraftChanges: false,
    });

    expect(resolution.kind).toBe('load');
  });

  it('preserves the current draft when the selected remote document disappears transiently', () => {
    const current = buildEpicrisisDraft();

    const resolution = resolveClinicalDocumentDraftLoad({
      documents: [],
      selectedDocumentId: current.id,
      currentDraft: current,
      baseState: {
        snapshot: JSON.stringify(current),
        updatedAt: current.audit.updatedAt,
      },
      hasLocalDraftChanges: true,
    });

    expect(resolution.kind).toBe('preserve');
  });

  it('preserves local draft changes when the selected remote document is unchanged', () => {
    const current = buildEpicrisisDraft();
    const remote = {
      ...buildEpicrisisDraft(),
      id: current.id,
      audit: {
        ...current.audit,
        updatedAt: current.audit.updatedAt,
      },
    };

    const resolution = resolveClinicalDocumentDraftLoad({
      documents: [remote],
      selectedDocumentId: current.id,
      currentDraft: {
        ...current,
        sections: current.sections.map(section =>
          section.id === 'historia_actual'
            ? { ...section, content: 'Cambio local pendiente' }
            : section
        ),
      },
      baseState: {
        snapshot: JSON.stringify(current),
        updatedAt: current.audit.updatedAt,
      },
      hasLocalDraftChanges: true,
    });

    expect(resolution.kind).toBe('preserve');
  });
});

describe('clinicalDocumentEmptySectionTemplateController', () => {
  describe('resolveClinicalDocumentEmptySectionTemplate', () => {
    it('returns a numbered list scaffold for the diagnostics section', () => {
      expect(resolveClinicalDocumentEmptySectionTemplate('diagnosticos')).toBe(
        '<ol><li><br></li></ol>'
      );
    });

    it('returns a bulleted list scaffold for the unified plan section', () => {
      expect(resolveClinicalDocumentEmptySectionTemplate('plan')).toBe('<ul><li><br></li></ul>');
    });

    it('returns a bulleted list scaffold for each plan subsection editor', () => {
      expect(resolveClinicalDocumentEmptySectionTemplate('plan:generales')).toBe(
        '<ul><li><br></li></ul>'
      );
      expect(resolveClinicalDocumentEmptySectionTemplate('plan:farmacologicas')).toBe(
        '<ul><li><br></li></ul>'
      );
      expect(resolveClinicalDocumentEmptySectionTemplate('plan:control_clinico')).toBe(
        '<ul><li><br></li></ul>'
      );
    });

    it('returns null for sections without a list-default behavior', () => {
      expect(resolveClinicalDocumentEmptySectionTemplate('antecedentes')).toBeNull();
      expect(resolveClinicalDocumentEmptySectionTemplate('historia-evolucion')).toBeNull();
      expect(resolveClinicalDocumentEmptySectionTemplate('contenido')).toBeNull();
    });
  });

  describe('resolveClinicalDocumentMandatoryListType', () => {
    it('returns "ol" for the diagnostics section', () => {
      expect(resolveClinicalDocumentMandatoryListType('diagnosticos')).toBe('ol');
    });

    it('returns "ul" for the unified plan section and its subsections', () => {
      expect(resolveClinicalDocumentMandatoryListType('plan')).toBe('ul');
      expect(resolveClinicalDocumentMandatoryListType('plan:generales')).toBe('ul');
      expect(resolveClinicalDocumentMandatoryListType('plan:farmacologicas')).toBe('ul');
      expect(resolveClinicalDocumentMandatoryListType('plan:control_clinico')).toBe('ul');
    });

    it('returns null for sections without a mandatory list shape', () => {
      expect(resolveClinicalDocumentMandatoryListType('antecedentes')).toBeNull();
      expect(resolveClinicalDocumentMandatoryListType('historia-evolucion')).toBeNull();
    });
  });
});

describe('clinicalDocumentEpisodeController', () => {
  it('builds a patient episode context using the canonical clinicalEpisodeId', () => {
    const patient = DataFactory.createMockPatient('R1', {
      clinicalEpisodeId: 'ep_canonical_1',
      admissionDate: '2026-03-06',
      firstSeenDate: '2026-03-04',
    });
    const context = buildClinicalDocumentEpisodeContext(patient, '2026-03-04', 'R1');

    expect(context.patientRut).toBe(patient.rut);
    expect(context.patientName).toBe(patient.patientName);
    expect(context.sourceDailyRecordDate).toBe('2026-03-04');
    expect(context.sourceBedId).toBe('R1');
    expect(context.episodeKey).toBe('ep_canonical_1');
    expect(context.admissionDate).toBe('2026-03-04');
  });

  it('falls back deterministically when an isolated patient fixture omits clinicalEpisodeId', () => {
    const patient = DataFactory.createMockPatient('R1', {
      clinicalEpisodeId: undefined,
      admissionDate: '2026-03-06',
      firstSeenDate: '2026-03-04',
    });
    const context = buildClinicalDocumentEpisodeContext(patient, '2026-03-04', 'R1');

    expect(context.episodeKey).toContain(patient.rut);
    expect(context.admissionDate).toBe('2026-03-04');
  });

  it('prefills clinical document patient fields from the patient record', () => {
    const patient = DataFactory.createMockPatient('R1', {
      admissionDate: '2026-03-06',
      firstSeenDate: '2026-03-04',
    });
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-03-04T13:45:00.000Z'));

    const values = buildClinicalDocumentPatientFieldValues(patient);

    expect(values.nombre).toBe(patient.patientName);
    expect(values.rut).toBe(patient.rut);
    expect(values.fing).toBe('2026-03-04');
    expect(values.finf).toBe('2026-03-04');
    expect(values.hinf).toBe('08:45');
    vi.useRealTimers();
  });

  it('prefers the configured discharge date as Fecha de alta when the episode is closed', () => {
    const patient = {
      ...DataFactory.createMockPatient('R1', {
        admissionDate: '2026-04-01',
      }),
      dischargeDate: '2026-04-11',
    };

    const values = buildClinicalDocumentPatientFieldValues(patient);

    expect(values.finf).toBe('2026-04-11');
  });

  it('uses episodeClosureDate as Fecha de alta before falling back to today', () => {
    const patient = {
      ...DataFactory.createMockPatient('R1', {
        admissionDate: '2026-04-01',
      }),
      episodeClosureDate: '2026-04-12',
      dischargeDate: '2026-04-11',
    };

    const values = buildClinicalDocumentPatientFieldValues(patient);

    expect(values.finf).toBe('2026-04-12');
  });
});
