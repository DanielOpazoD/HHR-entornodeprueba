import {
  parseClinicalAttachmentRecord,
  safeParseClinicalAttachmentRecord,
} from '@/features/clinical-documents/contracts/clinicalAttachmentRuntimeContracts';
import {
  parseClinicalDocumentAiImportJson,
  sanitizeClinicalDocumentAiImportSourceText,
  validateClinicalDocumentAiImportSourceText,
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
import { describe, expect, it } from 'vitest';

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
});

describe('clinicalAttachmentRuntimeContracts', () => {
  const buildRecord = () => ({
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

  describe('clinicalAttachmentRuntimeContracts', () => {
    it('parses a valid clinical attachment record', () => {
      expect(parseClinicalAttachmentRecord(buildRecord())).toMatchObject({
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
        ...buildRecord(),
        [field]: value,
      });

      expect(result.success).toBe(false);
    });
  });
});

describe('clinicalDocumentAiImportContract', () => {
  describe('clinicalDocumentAiImportContract', () => {
    it('is portable and sanitizes administrative identifiers before AI use', () => {
      const sanitized = sanitizeClinicalDocumentAiImportSourceText(`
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
      const parsed = parseClinicalDocumentAiImportJson(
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
      const sanitized = sanitizeClinicalDocumentAiImportSourceText(`
      Nombre completo: Juan Perez Hanga
      RUT: 12.345.678-9
    `);

      expect(validateClinicalDocumentAiImportSourceText(sanitized)).toMatchObject({
        ok: false,
        message: 'No se pudo extraer texto util del archivo.',
      });
    });
  });
});
