import type {
  ClinicalDocumentAuditActor,
  ClinicalDocumentRecord,
} from '@/domain/clinical-documents/entities';
import { createClinicalDocumentHash } from '@/domain/clinical-documents/rendering';
import {
  formatClinicalDocumentContractIssues,
  parseClinicalDocumentRecord,
  safeParseClinicalDocumentRecord,
} from '@/domain/clinical-documents/runtimeContracts';
import {
  buildClinicalDocumentLinkHtml,
  validateLinkConfig,
} from '@/features/clinical-documents/components/ClinicalDocumentLinkDialog';
import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';
import {
  buildClinicalDocumentsReadOnlyMessage,
  canMutateClinicalDocumentsEpisode,
  resolveClinicalDocumentPersistReason,
  resolveClinicalDocumentsEpisodeClosure,
} from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeStatusController';
import {
  calculateResizedWidth,
  IMAGE_MIN_WIDTH_PX,
  resolveImageAlignmentStyles,
  resolveImageToolbarPosition,
} from '@/features/clinical-documents/controllers/clinicalDocumentImageEditorController';
import {
  applyClinicalDocumentIndicationsAddItem,
  applyClinicalDocumentIndicationsCreateTab,
  applyClinicalDocumentIndicationsDeleteItem,
  applyClinicalDocumentIndicationsDeleteTab,
  applyClinicalDocumentIndicationsRenameTab,
  applyClinicalDocumentIndicationsUpdateItem,
  getDefaultClinicalDocumentIndicationsCatalog,
} from '@/features/clinical-documents/controllers/clinicalDocumentIndicationsCatalogController';
import { resolveClinicalDocumentIndicationSpecialty } from '@/features/clinical-documents/controllers/clinicalDocumentIndicationsController';
import { resolveClinicalDocumentKeyboardShortcut } from '@/features/clinical-documents/controllers/clinicalDocumentRichTextKeyboardController';
import {
  moveClinicalDocumentVisibleSection,
  reorderClinicalDocumentVisibleSections,
} from '@/features/clinical-documents/controllers/clinicalDocumentSectionOrderController';
import {
  createClinicalDocumentDraft,
  duplicateClinicalDocumentDraft,
} from '@/features/clinical-documents/domain/factories';
import {
  buildClinicalDocumentSignatureProfileFromDraft,
  createClinicalDocumentSignatureProfileService,
} from '@/features/clinical-documents/services/clinicalDocumentSignatureProfileService';
import {
  buildClinicalDocumentJsonExport,
  buildClinicalDocumentJsonFileName,
  CLINICAL_DOCUMENT_JSON_EXPORT_SCHEMA,
  prepareClinicalDocumentJsonImportDraft,
} from '@/features/clinical-documents/use-cases/clinicalDocumentJsonUseCases';
import {
  canDeleteClinicalDocuments,
  canEditClinicalDocuments,
  canReadClinicalDocuments,
} from '@/shared/access/clinicalDocumentAccessPolicy';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const TEST_ACTOR: ClinicalDocumentAuditActor = {
  uid: 'u1',
  email: 'doctor@test.com',
  displayName: 'Doctor Test',
  role: 'doctor_urgency',
};

const DEFAULT_PATIENT_FIELDS = {
  nombre: 'Paciente Test',
  rut: '11.111.111-1',
  edad: '40a',
  fecnac: '1986-01-01',
  fing: '2026-03-06',
  finf: '2026-03-06',
  hinf: '10:30',
};

const buildEpicrisisDraft = (options?: {
  specialty?: string;
  episodeKey?: string;
  admissionDate?: string;
  patientFieldValues?: Record<string, string>;
}) => {
  const specialty = options?.specialty ?? 'Medicina';
  const admissionDate = options?.admissionDate ?? '2026-03-06';
  return createClinicalDocumentDraft({
    templateId: 'epicrisis',
    hospitalId: 'hhr',
    actor: TEST_ACTOR,
    episode: {
      patientRut: '11.111.111-1',
      patientName: 'Paciente Test',
      episodeKey: options?.episodeKey ?? '11.111.111-1__2026-03-06',
      admissionDate,
      sourceDailyRecordDate: admissionDate,
      sourceBedId: 'R1',
      specialty,
    },
    patientFieldValues: options?.patientFieldValues ?? DEFAULT_PATIENT_FIELDS,
    medico: 'Doctor Test',
    especialidad: specialty,
  });
};

describe('clinicalDocumentEpisodeStatusController', () => {
  const buildPatient = (
    patch: Partial<ClinicalDocumentsWorkspacePatientContract> = {}
  ): ClinicalDocumentsWorkspacePatientContract => ({
    patientName: 'Paciente Test',
    rut: '11.111.111-1',
    admissionDate: '2026-03-06',
    ...patch,
  });

  it('detects episode closure from transfer metadata', () => {
    expect(
      resolveClinicalDocumentsEpisodeClosure(
        buildPatient({
          transferDate: '2026-03-08',
        })
      )
    ).toEqual({
      isClosed: true,
      closureKind: 'transfer',
      closureDate: '2026-03-08',
    });
  });

  it('blocks non-admin mutations on closed episodes', () => {
    const patient = buildPatient({
      dischargeDate: '2026-03-08',
    });

    expect(canMutateClinicalDocumentsEpisode(patient, 'doctor_specialist')).toBe(false);
    expect(canMutateClinicalDocumentsEpisode(patient, 'admin')).toBe(true);
  });

  it('builds a specific read-only message for closed episodes', () => {
    const patient = buildPatient({
      episodeClosureKind: 'transfer',
      episodeClosureDate: '2026-03-08',
    });

    expect(buildClinicalDocumentsReadOnlyMessage(patient, 'doctor_urgency', true)).toBe(
      'Episodio cerrado por traslado: solo ADMIN puede crear, editar o eliminar documentos.'
    );
  });

  it('marks admin edits on closed episodes as admin_fix', () => {
    const patient = buildPatient({
      dischargeDate: '2026-03-08',
    });

    expect(resolveClinicalDocumentPersistReason(patient, 'admin')).toBe('admin_fix');
    expect(resolveClinicalDocumentPersistReason(patient, 'doctor_urgency')).toBe('autosave');
  });
});

describe('clinicalDocumentFactories', () => {
  const buildFactoryDraft = () =>
    buildEpicrisisDraft({
      episodeKey: 'episode-1',
      admissionDate: '2026-04-25',
      patientFieldValues: {},
    });

  it('stores section snapshots on the initial version of a new draft', () => {
    const draft = buildFactoryDraft();
    const initialVersion = draft.versionHistory[0];

    expect(initialVersion?.changedSectionIds).toEqual(draft.sections.map(section => section.id));
    expect(initialVersion?.sectionSnapshots).toEqual(
      draft.sections
        .slice()
        .sort((left, right) => left.order - right.order)
        .map(section =>
          expect.objectContaining({
            sectionId: section.id,
            title: section.title,
            content: section.content,
          })
        )
    );
  });

  it('stores section snapshots on the initial version of a duplicated draft', () => {
    const duplicated = duplicateClinicalDocumentDraft(buildFactoryDraft(), TEST_ACTOR);
    const initialVersion = duplicated.versionHistory[0];

    expect(initialVersion?.changedSectionIds).toEqual(
      duplicated.sections.map(section => section.id)
    );
    expect(initialVersion?.sectionSnapshots).toHaveLength(duplicated.sections.length);
  });
});

describe('clinicalDocumentHash', () => {
  describe('persisted clinical document hash compatibility', () => {
    it.each([
      ['', 'h0'],
      ['Paciente: José\nDiagnóstico: dolor', 'h1723870766'],
      ['🩺\r\nControl', 'h1401179780'],
      ['a'.repeat(1000), 'h904019584'],
    ])('preserves the stored hash for %j', (text, expected) => {
      expect(createClinicalDocumentHash(text)).toBe(expected);
    });
  });
});

describe('clinicalDocumentImageEditorController', () => {
  describe('resolveImageAlignmentStyles', () => {
    it('returns left-aligned styles', () => {
      const styles = resolveImageAlignmentStyles('left');
      expect(styles.marginLeft).toBe('0');
      expect(styles.marginRight).toBe('auto');
      expect(styles.display).toBe('block');
    });

    it('returns center-aligned styles', () => {
      const styles = resolveImageAlignmentStyles('center');
      expect(styles.marginLeft).toBe('auto');
      expect(styles.marginRight).toBe('auto');
    });

    it('returns right-aligned styles', () => {
      const styles = resolveImageAlignmentStyles('right');
      expect(styles.marginLeft).toBe('auto');
      expect(styles.marginRight).toBe('0');
    });

    it('returns full-width styles with explicit width', () => {
      const styles = resolveImageAlignmentStyles('full');
      expect(styles.width).toBe('100%');
      expect(styles.height).toBe('auto');
      expect(styles.marginLeft).toBe('0');
      expect(styles.marginRight).toBe('0');
    });

    it('clears float on all alignments', () => {
      expect(resolveImageAlignmentStyles('left').float).toBe('');
      expect(resolveImageAlignmentStyles('center').float).toBe('');
      expect(resolveImageAlignmentStyles('right').float).toBe('');
      expect(resolveImageAlignmentStyles('full').float).toBe('');
    });
  });

  const makeDOMRect = (x: number, y: number, width: number, height: number): DOMRect => ({
    x,
    y,
    top: y,
    left: x,
    bottom: y + height,
    right: x + width,
    width,
    height,
    toJSON: () => '',
  });

  describe('resolveImageToolbarPosition', () => {
    it('places the toolbar above the image when there is enough space', () => {
      const imageRect = makeDOMRect(100, 200, 300, 150);
      const pos = resolveImageToolbarPosition(imageRect);

      expect(pos.isBelow).toBe(false);
      expect(pos.top).toBeLessThan(imageRect.top);
      expect(pos.left).toBe(imageRect.left + imageRect.width / 2);
    });

    it('places the toolbar below the image when near the top of the viewport', () => {
      const imageRect = makeDOMRect(100, 10, 300, 150);
      const pos = resolveImageToolbarPosition(imageRect);

      expect(pos.isBelow).toBe(true);
      expect(pos.top).toBeGreaterThan(imageRect.bottom);
    });

    it('centers the toolbar horizontally on the image', () => {
      const imageRect = makeDOMRect(50, 200, 400, 200);
      const pos = resolveImageToolbarPosition(imageRect);

      expect(pos.left).toBe(250);
    });
  });

  describe('calculateResizedWidth', () => {
    it('adds deltaX to start width', () => {
      expect(calculateResizedWidth(200, 50)).toBe(250);
    });

    it('subtracts negative deltaX', () => {
      expect(calculateResizedWidth(200, -50)).toBe(150);
    });

    it('clamps to minimum width', () => {
      expect(calculateResizedWidth(200, -300)).toBe(IMAGE_MIN_WIDTH_PX);
    });

    it('returns minimum for zero start width and negative delta', () => {
      expect(calculateResizedWidth(0, -10)).toBe(IMAGE_MIN_WIDTH_PX);
    });
  });
});

describe('clinicalDocumentIndicationsCatalogController', () => {
  it('documents the personal indications action flow without persistence concerns', () => {
    const started = getDefaultClinicalDocumentIndicationsCatalog('2026-05-08T10:00:00.000Z', {
      uid: 'specialist-uid',
      email: 'especialista@hospital.cl',
    });

    const withPostopTab = applyClinicalDocumentIndicationsCreateTab(started, '  Post operatorio  ');
    expect(withPostopTab.activeTabId).toBe('post-operatorio');
    expect(withPostopTab.items).toEqual([]);

    const withItem = applyClinicalDocumentIndicationsAddItem(withPostopTab, {
      tabId: 'post-operatorio',
      text: '  Control en policlínico  ',
      now: '2026-05-08T10:01:00.000Z',
      idSuffix: 'abc123',
    });
    expect(withItem.items).toEqual([
      expect.objectContaining({
        id: 'custom-control-en-policlinico-abc123',
        text: 'Control en policlínico',
        source: 'custom',
        createdAt: '2026-05-08T10:01:00.000Z',
      }),
    ]);

    const duplicateIgnored = applyClinicalDocumentIndicationsAddItem(withItem, {
      tabId: 'post-operatorio',
      text: 'Control   en policlínico',
      now: '2026-05-08T10:02:00.000Z',
      idSuffix: 'def456',
    });
    expect(duplicateIgnored.tabs).toEqual(withItem.tabs);

    const renamed = applyClinicalDocumentIndicationsRenameTab(
      duplicateIgnored,
      'post-operatorio',
      'Post alta'
    );
    expect(renamed.tabs.find(tab => tab.id === 'post-operatorio')?.label).toBe('Post alta');

    const updated = applyClinicalDocumentIndicationsUpdateItem(renamed, {
      tabId: 'post-operatorio',
      itemId: 'custom-control-en-policlinico-abc123',
      text: 'Control por medicina interna',
    });
    expect(updated.items).toEqual([
      expect.objectContaining({ text: 'Control por medicina interna' }),
    ]);

    const itemDeleted = applyClinicalDocumentIndicationsDeleteItem(updated, {
      tabId: 'post-operatorio',
      itemId: 'custom-control-en-policlinico-abc123',
    });
    expect(itemDeleted.items).toEqual([]);

    const tabDeleted = applyClinicalDocumentIndicationsDeleteTab(itemDeleted, 'post-operatorio');
    expect(tabDeleted.activeTabId).toBe('general');
    expect(tabDeleted.tabs.map(tab => tab.id)).toEqual(['general']);
    expect(tabDeleted.items).toEqual([]);
  });
});

describe('clinicalDocumentIndicationsController', () => {
  it('resolves the specialty tab from the document specialty label', () => {
    expect(resolveClinicalDocumentIndicationSpecialty('Cirugía')).toBe('cirugia');
    expect(resolveClinicalDocumentIndicationSpecialty('TMT')).toBe('tmt');
    expect(resolveClinicalDocumentIndicationSpecialty('Medicina Interna')).toBe('medicina_interna');
    expect(resolveClinicalDocumentIndicationSpecialty('Psiquiatría')).toBe('psiquiatria');
    expect(resolveClinicalDocumentIndicationSpecialty('GyO')).toBe('ginecobstetricia');
    expect(resolveClinicalDocumentIndicationSpecialty('Pediatría')).toBe('pediatria');
  });
});

describe('clinicalDocumentJsonUseCases', () => {
  it('exports a selected clinical document with an explicit schema contract', () => {
    const document = buildEpicrisisDraft();

    const result = buildClinicalDocumentJsonExport(document, '2026-04-24T10:00:00.000Z');

    expect(result.schema).toBe(CLINICAL_DOCUMENT_JSON_EXPORT_SCHEMA);
    expect(result.exportedAt).toBe('2026-04-24T10:00:00.000Z');
    expect(result.document).toEqual(document);
  });

  it('builds a readable json filename without unsafe path characters', () => {
    const document = {
      ...buildEpicrisisDraft(),
      patientName: 'Paciente / Test',
      title: 'Epicrisis: ingreso',
    };

    expect(buildClinicalDocumentJsonFileName(document)).toBe(
      'documento-clinico-2026-03-06-paciente-test-epicrisis-ingreso.json'
    );
  });

  it('imports a json export as a new draft copy instead of reusing the source id', () => {
    const source = {
      ...buildEpicrisisDraft(),
      status: 'signed' as const,
      isLocked: true,
      pdf: { exportStatus: 'exported' as const, fileId: 'drive-file-id' },
    };
    const payload = JSON.stringify(buildClinicalDocumentJsonExport(source));

    const result = prepareClinicalDocumentJsonImportDraft(payload, TEST_ACTOR);

    expect(result.status).toBe('success');
    expect(result.data).toEqual(
      expect.objectContaining({
        hospitalId: 'hhr',
        patientRut: source.patientRut,
        status: 'draft',
        isLocked: false,
        currentVersion: 1,
        pdf: undefined,
      })
    );
    expect(result.data?.id).not.toBe(source.id);
    expect(result.data?.title).toMatch(/\(importado\)$/i);
    expect(result.data?.versionHistory).toHaveLength(1);
    expect(result.data?.versionHistory[0]?.reason).toBe('manual');
  });

  it('rejects invalid json payloads before persistence', () => {
    const result = prepareClinicalDocumentJsonImportDraft(
      JSON.stringify({ schema: 'wrong.schema', document: buildEpicrisisDraft() }),
      TEST_ACTOR
    );

    expect(result.status).toBe('failed');
    expect(result.issues[0]?.kind).toBe('validation');
  });

  it('rejects schema-compatible payloads that do not contain a valid clinical document', () => {
    const result = prepareClinicalDocumentJsonImportDraft(
      JSON.stringify({
        schema: CLINICAL_DOCUMENT_JSON_EXPORT_SCHEMA,
        document: { id: 'broken' },
      }),
      TEST_ACTOR
    );

    expect(result.status).toBe('failed');
    expect(result.issues[0]?.kind).toBe('validation');
  });
});

describe('clinicalDocumentLinkController', () => {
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

describe('clinicalDocumentRuntimeContracts', () => {
  const buildRecord = () => buildEpicrisisDraft({ specialty: 'Cirugía' });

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
    ).toEqual(['root: General error', 'sections.0.title: Required', 'Symbol(field): Invalid key']);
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
    expect(moveClinicalDocumentVisibleSection([...sections], 'missing', 'down')).toEqual(sections);

    const movedDown = moveClinicalDocumentVisibleSection([...sections], 'intro', 'down');
    expect(movedDown.map(section => section.id)).toEqual(['plan', 'intro', 'summary', 'hidden']);

    const movedUp = moveClinicalDocumentVisibleSection([...sections], 'summary', 'up');
    expect(movedUp.map(section => section.id)).toEqual(['intro', 'summary', 'plan', 'hidden']);
  });
});

describe('clinicalDocumentSignatureProfileService', () => {
  const repository = {
    getDoc: vi.fn(),
    setDoc: vi.fn(),
  };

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
