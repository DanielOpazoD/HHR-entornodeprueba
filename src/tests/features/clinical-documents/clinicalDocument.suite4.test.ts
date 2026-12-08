import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import {
  formatClinicalDocumentContractIssues,
  parseClinicalDocumentRecord,
  safeParseClinicalDocumentRecord,
} from '@/domain/clinical-documents/runtimeContracts';
import {
  buildClinicalDocumentLinkHtml,
  validateLinkConfig,
} from '@/features/clinical-documents/controllers/clinicalDocumentLinkController';
import { resolveClinicalDocumentKeyboardShortcut } from '@/features/clinical-documents/controllers/clinicalDocumentRichTextKeyboardController';
import {
  moveClinicalDocumentVisibleSection,
  reorderClinicalDocumentVisibleSections,
} from '@/features/clinical-documents/controllers/clinicalDocumentSectionOrderController';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import {
  buildClinicalDocumentSignatureProfileFromDraft,
  createClinicalDocumentSignatureProfileService,
} from '@/features/clinical-documents/services/clinicalDocumentSignatureProfileService';
import {
  canDeleteClinicalDocuments,
  canEditClinicalDocuments,
  canReadClinicalDocuments,
} from '@/shared/access/clinicalDocumentAccessPolicy';
import { beforeEach, describe, expect, it, vi } from 'vitest';

describe('clinicalDocumentLinkController', () => {
  // ---------------------------------------------------------------------------
  // validateLinkConfig
  // ---------------------------------------------------------------------------

  describe('validateLinkConfig', () => {
    it('returns null for a valid https URL', () => {
      expect(validateLinkConfig({ url: 'https://example.com', text: 'Example' })).toBeNull();
    });

    it('returns null for a valid http URL', () => {
      expect(validateLinkConfig({ url: 'http://example.com', text: '' })).toBeNull();
    });

    it('returns error for empty URL', () => {
      expect(validateLinkConfig({ url: '', text: 'test' })).toContain('requerida');
    });

    it('returns error for URL without protocol', () => {
      expect(validateLinkConfig({ url: 'example.com', text: '' })).toContain('http');
    });

    it('returns error for non-http protocol', () => {
      expect(validateLinkConfig({ url: 'ftp://files.com', text: '' })).toContain('http');
    });

    it('trims whitespace from URL before validating', () => {
      expect(validateLinkConfig({ url: '  https://x.com  ', text: '' })).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // buildClinicalDocumentLinkHtml
  // ---------------------------------------------------------------------------

  describe('buildClinicalDocumentLinkHtml', () => {
    it('generates an anchor tag with the given URL and text', () => {
      const html = buildClinicalDocumentLinkHtml({
        url: 'https://example.com',
        text: 'Click here',
      });

      expect(html).toContain('href="https://example.com"');
      expect(html).toContain('>Click here</a>');
    });

    it('uses the URL as text when text is empty', () => {
      const html = buildClinicalDocumentLinkHtml({ url: 'https://example.com', text: '' });

      expect(html).toContain('>https://example.com</a>');
    });

    it('adds target="_blank" and rel="noopener noreferrer"', () => {
      const html = buildClinicalDocumentLinkHtml({ url: 'https://x.com', text: 'X' });

      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
    });

    it('applies link styling with color and underline', () => {
      const html = buildClinicalDocumentLinkHtml({ url: 'https://x.com', text: 'X' });

      expect(html).toContain('text-decoration:underline');
      expect(html).toContain('color:#0369a1');
    });

    it('escapes HTML special characters in display text', () => {
      const html = buildClinicalDocumentLinkHtml({
        url: 'https://x.com',
        text: '<script>alert("xss")</script>',
      });

      expect(html).not.toContain('<script>');
      expect(html).toContain('&lt;script&gt;');
    });

    it('escapes quotes in URL', () => {
      const html = buildClinicalDocumentLinkHtml({
        url: 'https://x.com/path?a="b"',
        text: 'test',
      });

      expect(html).toContain('&quot;');
      expect(html).not.toContain('href="https://x.com/path?a="b""');
    });

    it('trims whitespace from URL and text', () => {
      const html = buildClinicalDocumentLinkHtml({
        url: '  https://x.com  ',
        text: '  My link  ',
      });

      expect(html).toContain('href="https://x.com"');
      expect(html).toContain('>My link</a>');
    });
  });
});

describe('clinicalDocumentPermissionController', () => {
  describe('clinicalDocumentPermissionController', () => {
    it('allows read access for admin, doctor and nurse hospital', () => {
      expect(canReadClinicalDocuments('admin')).toBe(true);
      expect(canReadClinicalDocuments('doctor_urgency')).toBe(true);
      expect(canReadClinicalDocuments('doctor_specialist')).toBe(true);
      expect(canReadClinicalDocuments('nurse_hospital')).toBe(true);
      expect(canReadClinicalDocuments('editor')).toBe(true);
      expect(canReadClinicalDocuments('viewer')).toBe(false);
    });

    it('allows specialists to edit drafts while keeping nurses in read-only mode', () => {
      expect(canEditClinicalDocuments('admin')).toBe(true);
      expect(canEditClinicalDocuments('doctor_urgency')).toBe(true);
      expect(canEditClinicalDocuments('doctor_specialist')).toBe(true);
      expect(canEditClinicalDocuments('nurse_hospital')).toBe(false);
    });

    it('keeps document delete globally restricted to admin', () => {
      expect(canDeleteClinicalDocuments('admin')).toBe(true);
      expect(canDeleteClinicalDocuments('doctor_urgency')).toBe(false);
      expect(canDeleteClinicalDocuments('doctor_specialist')).toBe(false);
      expect(canDeleteClinicalDocuments('nurse_hospital')).toBe(false);
      expect(canDeleteClinicalDocuments('editor')).toBe(false);
      expect(canDeleteClinicalDocuments('viewer')).toBe(false);
      expect(canDeleteClinicalDocuments(undefined)).toBe(false);
    });
  });
});

describe('clinicalDocumentRichTextKeyboardController', () => {
  describe('clinicalDocumentRichTextKeyboardController', () => {
    it('maps primary shortcuts to formatting and history commands', () => {
      expect(
        resolveClinicalDocumentKeyboardShortcut({
          key: 'b',
          ctrlKey: true,
          metaKey: false,
          shiftKey: false,
        })
      ).toBe('bold');

      expect(
        resolveClinicalDocumentKeyboardShortcut({
          key: 'z',
          ctrlKey: true,
          metaKey: false,
          shiftKey: true,
        })
      ).toBe('redo');
    });

    it('maps tab shortcuts to indentation commands', () => {
      expect(
        resolveClinicalDocumentKeyboardShortcut({
          key: 'Tab',
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
        })
      ).toBe('indent');

      expect(
        resolveClinicalDocumentKeyboardShortcut({
          key: 'Tab',
          ctrlKey: false,
          metaKey: false,
          shiftKey: true,
        })
      ).toBe('outdent');
    });

    it('returns null when no supported shortcut matches', () => {
      expect(
        resolveClinicalDocumentKeyboardShortcut({
          key: 'x',
          ctrlKey: false,
          metaKey: false,
          shiftKey: false,
        })
      ).toBeNull();
    });
  });
});

describe('clinicalDocumentRuntimeContracts', () => {
  const buildRecord = () =>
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

  describe('clinicalDocumentRuntimeContracts', () => {
    it('accepts a normalized clinical document record', () => {
      const record = buildRecord();

      expect(parseClinicalDocumentRecord(record).id).toBe(record.id);
    });

    it('rejects a record without required identifiers', () => {
      const record: Partial<ClinicalDocumentRecord> = { ...buildRecord() };
      delete record.id;

      expect(() => parseClinicalDocumentRecord(record as ClinicalDocumentRecord)).toThrow();
    });

    it('keeps new-write audit actor parsing strict', () => {
      const record = buildRecord();
      const createdBy = {
        uid: record.audit.createdBy.uid,
        email: record.audit.createdBy.email,
      };

      expect(
        safeParseClinicalDocumentRecord({
          ...record,
          audit: {
            ...record.audit,
            createdBy,
          },
        }).success
      ).toBe(false);
    });

    it('preserves IEEH-only doctor override fields', () => {
      const record = parseClinicalDocumentRecord({
        ...buildRecord(),
        ieehDraft: {
          cie10Code: 'A00',
          cie10Description: 'Cólera',
          diagnosticoPrincipal: 'Cólera',
          condicionEgreso: '1',
          intervencionQuirurgica: '2',
          procedimiento: '2',
          tratanteNombreCompleto: 'Pérez Soto Ana María',
          tratanteEspecialidad: 'Cirugía Adulto',
          tratanteRut: '12.345.678-9',
        },
      });

      expect(record.ieehDraft?.tratanteNombreCompleto).toBe('Pérez Soto Ana María');
      expect(record.ieehDraft?.tratanteEspecialidad).toBe('Cirugía Adulto');
      expect(record.medico).toBe('Doctor Test');
      expect(record.especialidad).toBe('Cirugía');
    });

    it('keeps print and IEEH choices through the repository contract', () => {
      // ClinicalDocumentRepository parses with the domain contract on save and on read.
      const record = parseClinicalDocumentRecord({
        ...buildRecord(),
        includePatientSignature: false,
        annexIncludedInPrint: true,
        ieehDraft: {
          cie10Code: 'A00',
          cie10Description: 'Cólera',
          diagnosticoPrincipal: 'Cólera',
          condicionEgreso: '1',
          intervencionQuirurgica: '2',
          procedimiento: '2',
          tratanteNombreCompleto: 'Pérez Soto Ana María',
          tratanteEspecialidad: 'Cirugía Adulto',
        },
      });

      expect(record.includePatientSignature).toBe(false);
      expect(record.annexIncludedInPrint).toBe(true);
      expect(record.ieehDraft?.tratanteNombreCompleto).toBe('Pérez Soto Ana María');
      expect(record.ieehDraft?.tratanteEspecialidad).toBe('Cirugía Adulto');
    });

    it('safe parses invalid runtime records', () => {
      const invalidRecord = safeParseClinicalDocumentRecord({
        ...buildRecord(),
        patientName: 123,
      });

      expect(invalidRecord.success).toBe(false);
    });

    it('formats contract issues using root, nested and symbol paths', () => {
      expect(
        formatClinicalDocumentContractIssues([
          { path: [], message: 'General error' },
          { path: ['sections', 0, 'title'], message: 'Required' },
          { path: [Symbol('field')], message: 'Invalid key' },
        ])
      ).toEqual([
        'root: General error',
        'sections.0.title: Required',
        'Symbol(field): Invalid key',
      ]);
    });
  });

  describe('section persistence contract', () => {
    it.each(['structured', 'unified'])('preserves %s layout through record parsing', layout => {
      const sections = [
        {
          id: 'standard-section',
          title: 'Section title',
          content: '<p>Section content</p>',
          kind: 'standard',
          layout,
          updateDate: '2026-03-06',
          updateTime: '10:30',
          order: 0,
          required: false,
          visible: false,
        },
        {
          id: 'clinical-update-section',
          title: 'Update title',
          content: '',
          kind: 'clinical-update',
          layout,
          order: 1,
          required: true,
          visible: true,
        },
        { id: 'legacy-kind-section', title: 'Legacy title', content: '', layout, order: 2 },
      ];
      const parsed = parseClinicalDocumentRecord({ ...buildRecord(), sections });

      expect(
        parseClinicalDocumentRecord(JSON.parse(JSON.stringify(parsed))).sections
      ).toStrictEqual(sections);
    });

    it('accepts legacy sections without adding a layout default', () => {
      const sections = [{ id: 'legacy-section', title: 'Legacy title', content: '', order: 0 }];

      expect(parseClinicalDocumentRecord({ ...buildRecord(), sections }).sections).toStrictEqual(
        sections
      );
    });

    it('rejects an invalid layout at the section boundary', () => {
      const result = safeParseClinicalDocumentRecord({
        ...buildRecord(),
        sections: [{ id: 'section', title: 'Title', content: '', order: 0, layout: 'compact' }],
      });

      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues).toEqual([
          expect.objectContaining({ path: ['sections', 0, 'layout'] }),
        ]);
      }
    });
  });
});

describe('clinicalDocumentSectionOrderController', () => {
  const sections = [
    { id: 'intro', title: 'Intro', content: '', order: 0, visible: true },
    { id: 'hidden', title: 'Hidden', content: '', order: 1, visible: false },
    { id: 'plan', title: 'Plan', content: '', order: 2, visible: true },
    { id: 'summary', title: 'Summary', content: '', order: 3, visible: true },
  ] as const;

  describe('clinicalDocumentSectionOrderController', () => {
    it('returns the same array when source and target are equal or missing', () => {
      expect(reorderClinicalDocumentVisibleSections([...sections], 'intro', 'intro')).toEqual(
        sections
      );
      expect(reorderClinicalDocumentVisibleSections([...sections], 'missing', 'summary')).toEqual(
        sections
      );
    });

    it('reorders only visible sections and preserves hidden sections at the end', () => {
      const reordered = reorderClinicalDocumentVisibleSections([...sections], 'summary', 'intro');

      expect(reordered.map(section => [section.id, section.order])).toEqual([
        ['summary', 0],
        ['intro', 1],
        ['plan', 2],
        ['hidden', 3],
      ]);
    });

    it('moves visible sections up and down while keeping boundary no-ops', () => {
      expect(moveClinicalDocumentVisibleSection([...sections], 'intro', 'up')).toEqual(sections);
      expect(moveClinicalDocumentVisibleSection([...sections], 'missing', 'down')).toEqual(
        sections
      );

      const movedDown = moveClinicalDocumentVisibleSection([...sections], 'intro', 'down');
      expect(movedDown.map(section => section.id)).toEqual(['plan', 'intro', 'summary', 'hidden']);

      const movedUp = moveClinicalDocumentVisibleSection([...sections], 'summary', 'up');
      expect(movedUp.map(section => section.id)).toEqual(['intro', 'summary', 'plan', 'hidden']);
    });
  });
});

describe('clinicalDocumentSignatureProfileService', () => {
  const repository = {
    getDoc: vi.fn(),
    setDoc: vi.fn(),
  };

  describe('clinicalDocumentSignatureProfileService', () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it('stores the specialist signature profile under the current user settings document', async () => {
      const service = createClinicalDocumentSignatureProfileService(repository);

      await service.saveProfile({
        uid: 'specialist-uid',
        email: 'especialista@hospital.cl',
        displayName: '  Dra. Firma Personal  ',
        specialty: '  Medicina Interna  ',
      });

      expect(repository.setDoc).toHaveBeenCalledWith(
        'userSettings',
        'specialist-uid',
        {
          clinicalSignatureProfile: {
            uid: 'specialist-uid',
            email: 'especialista@hospital.cl',
            displayName: 'Dra. Firma Personal',
            specialty: 'Medicina Interna',
            updatedAt: expect.any(String),
          },
        },
        { merge: true }
      );
    });

    it('loads only the clinical signature profile from the current user settings document', async () => {
      repository.getDoc.mockResolvedValueOnce({
        theme: 'dark',
        clinicalSignatureProfile: {
          uid: 'specialist-uid',
          email: 'especialista@hospital.cl',
          displayName: 'Dra. Firma Personal',
          specialty: 'Medicina Interna',
          updatedAt: '2026-05-07T12:00:00.000Z',
        },
      });
      const service = createClinicalDocumentSignatureProfileService(repository);

      await expect(service.getProfile('specialist-uid')).resolves.toEqual({
        uid: 'specialist-uid',
        email: 'especialista@hospital.cl',
        displayName: 'Dra. Firma Personal',
        specialty: 'Medicina Interna',
        updatedAt: '2026-05-07T12:00:00.000Z',
      });
    });

    it('builds a save payload from the current document footer fields', () => {
      expect(
        buildClinicalDocumentSignatureProfileFromDraft(
          {
            uid: 'u1',
            email: 'doctor@test.com',
            displayName: 'Cuenta Google',
          },
          {
            medico: 'Dra. Documento',
            especialidad: 'Cardiologia',
          }
        )
      ).toEqual({
        uid: 'u1',
        email: 'doctor@test.com',
        displayName: 'Dra. Documento',
        specialty: 'Cardiologia',
      });
    });
  });
});
