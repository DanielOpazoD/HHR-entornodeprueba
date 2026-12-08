import type { ClinicalDocumentAuditActor } from '@/domain/clinical-documents/entities';
import { createClinicalDocumentHash } from '@/domain/clinical-documents/hash';
import type { ClinicalDocumentsWorkspacePatientContract } from '@/features/clinical-documents/contracts/clinicalDocumentsPatientContract';
import {
  buildClinicalDocumentsReadOnlyMessage,
  canMutateClinicalDocumentsEpisode,
  resolveClinicalDocumentPersistReason,
  resolveClinicalDocumentsEpisodeClosure,
} from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeStatusController';
import {
  createEmptyIeehDraft,
  IEEH_DISCHARGE_CONDITIONS,
  isIeehDraftFilled,
  resolveClinicalDocumentIeehPanelState,
} from '@/features/clinical-documents/controllers/clinicalDocumentIeehController';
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
import {
  createClinicalDocumentDraft,
  duplicateClinicalDocumentDraft,
} from '@/features/clinical-documents/domain/factories';
import {
  buildClinicalDocumentJsonExport,
  buildClinicalDocumentJsonFileName,
  CLINICAL_DOCUMENT_JSON_EXPORT_SCHEMA,
  prepareClinicalDocumentJsonImportDraft,
} from '@/features/clinical-documents/use-cases/clinicalDocumentJsonUseCases';
import { describe, expect, it } from 'vitest';

describe('clinicalDocumentEpisodeStatusController', () => {
  const buildPatient = (
    patch: Partial<ClinicalDocumentsWorkspacePatientContract> = {}
  ): ClinicalDocumentsWorkspacePatientContract => ({
    patientName: 'Paciente Test',
    rut: '11.111.111-1',
    admissionDate: '2026-03-06',
    ...patch,
  });

  describe('clinicalDocumentEpisodeStatusController', () => {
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
});

describe('clinicalDocumentFactories', () => {
  const actor = {
    uid: 'u1',
    email: 'doctor@test.com',
    displayName: 'Doctor Test',
    role: 'doctor_urgency',
  };

  const buildDraft = () =>
    createClinicalDocumentDraft({
      templateId: 'epicrisis',
      hospitalId: 'hhr',
      actor,
      episode: {
        patientRut: '11.111.111-1',
        patientName: 'Paciente Test',
        episodeKey: 'episode-1',
        admissionDate: '2026-04-25',
        sourceDailyRecordDate: '2026-04-25',
        sourceBedId: 'R1',
        specialty: 'Medicina',
      },
      patientFieldValues: {},
      medico: 'Doctor Test',
      especialidad: 'Medicina',
    });

  describe('clinical document factories', () => {
    it('stores section snapshots on the initial version of a new draft', () => {
      const draft = buildDraft();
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
      const duplicated = duplicateClinicalDocumentDraft(buildDraft(), actor);
      const initialVersion = duplicated.versionHistory[0];

      expect(initialVersion?.changedSectionIds).toEqual(
        duplicated.sections.map(section => section.id)
      );
      expect(initialVersion?.sectionSnapshots).toHaveLength(duplicated.sections.length);
    });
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

describe('clinicalDocumentIeehController', () => {
  describe('createEmptyIeehDraft', () => {
    it('returns a draft with all required fields and sensible defaults', () => {
      const draft = createEmptyIeehDraft();

      expect(draft.cie10Code).toBe('');
      expect(draft.cie10Description).toBe('');
      expect(draft.diagnosticoPrincipal).toBe('');
      expect(draft.condicionEgreso).toBe('1'); // Domicilio
      expect(draft.intervencionQuirurgica).toBe('2'); // No
      expect(draft.procedimiento).toBe('2'); // No
      expect(draft.tratanteRut).toBe('');
    });
  });

  describe('isIeehDraftFilled', () => {
    it('returns false for undefined draft', () => {
      expect(isIeehDraftFilled(undefined)).toBe(false);
    });

    it('returns false when cie10Code is empty', () => {
      expect(isIeehDraftFilled(createEmptyIeehDraft())).toBe(false);
    });

    it('returns true when cie10Code is set', () => {
      const draft = { ...createEmptyIeehDraft(), cie10Code: 'E11.5' };
      expect(isIeehDraftFilled(draft)).toBe(true);
    });
  });

  describe('IEEH_DISCHARGE_CONDITIONS', () => {
    it('has 7 MINSAL discharge condition options', () => {
      expect(IEEH_DISCHARGE_CONDITIONS).toHaveLength(7);
    });

    it('values are sequential string codes from 1 to 7', () => {
      IEEH_DISCHARGE_CONDITIONS.forEach((opt, idx) => {
        expect(opt.value).toBe(String(idx + 1));
      });
    });

    it('first option is Domicilio', () => {
      expect(IEEH_DISCHARGE_CONDITIONS[0].label).toBe('Domicilio');
    });
  });

  describe('resolveClinicalDocumentIeehPanelState', () => {
    it('allows printing a blank IEEH while keeping diagnosis-driven display state empty', () => {
      expect(
        resolveClinicalDocumentIeehPanelState({
          draft: createEmptyIeehDraft(),
          searchQuery: 'neo',
          searchResultsCount: 2,
          showResults: true,
          isAiSearching: false,
          isPrinting: false,
        })
      ).toEqual({
        hasSelectedDiagnosis: false,
        shouldShowDiagnosisResults: true,
        canRunAiSearch: true,
        shouldShowInterventionSelector: false,
        shouldShowProcedureSelector: false,
        canPrintIeeh: true,
        printButtonTitle: 'Imprimir IEEH',
      });
    });

    it('reflects filled draft selectors and disables printing while busy', () => {
      expect(
        resolveClinicalDocumentIeehPanelState({
          draft: {
            ...createEmptyIeehDraft(),
            cie10Code: 'E11.5',
            intervencionQuirurgica: '1',
            procedimiento: '1',
          },
          searchQuery: 'n',
          searchResultsCount: 0,
          showResults: true,
          isAiSearching: true,
          isPrinting: true,
        })
      ).toEqual({
        hasSelectedDiagnosis: true,
        shouldShowDiagnosisResults: false,
        canRunAiSearch: false,
        shouldShowInterventionSelector: true,
        shouldShowProcedureSelector: true,
        canPrintIeeh: false,
        printButtonTitle: 'Imprimir IEEH',
      });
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

  // ---------------------------------------------------------------------------
  // Toolbar positioning
  // ---------------------------------------------------------------------------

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

      expect(pos.left).toBe(250); // 50 + 400/2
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
  describe('clinicalDocumentIndicationsCatalogController', () => {
    it('documents the personal indications action flow without persistence concerns', () => {
      const started = getDefaultClinicalDocumentIndicationsCatalog('2026-05-08T10:00:00.000Z', {
        uid: 'specialist-uid',
        email: 'especialista@hospital.cl',
      });

      const withPostopTab = applyClinicalDocumentIndicationsCreateTab(
        started,
        '  Post operatorio  '
      );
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
});

describe('clinicalDocumentIndicationsController', () => {
  describe('clinicalDocumentIndicationsController', () => {
    it('resolves the specialty tab from the document specialty label', () => {
      expect(resolveClinicalDocumentIndicationSpecialty('Cirugía')).toBe('cirugia');
      expect(resolveClinicalDocumentIndicationSpecialty('TMT')).toBe('tmt');
      expect(resolveClinicalDocumentIndicationSpecialty('Medicina Interna')).toBe(
        'medicina_interna'
      );
      expect(resolveClinicalDocumentIndicationSpecialty('Psiquiatría')).toBe('psiquiatria');
      expect(resolveClinicalDocumentIndicationSpecialty('GyO')).toBe('ginecobstetricia');
      expect(resolveClinicalDocumentIndicationSpecialty('Pediatría')).toBe('pediatria');
    });
  });
});

describe('clinicalDocumentJsonUseCases', () => {
  const actor: ClinicalDocumentAuditActor = {
    uid: 'u1',
    email: 'doctor@test.com',
    displayName: 'Doctor Test',
    role: 'doctor_urgency',
  };

  const buildDocument = () =>
    createClinicalDocumentDraft({
      templateId: 'epicrisis',
      hospitalId: 'hhr',
      actor,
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

  describe('clinicalDocumentJsonUseCases', () => {
    it('exports a selected clinical document with an explicit schema contract', () => {
      const document = buildDocument();

      const result = buildClinicalDocumentJsonExport(document, '2026-04-24T10:00:00.000Z');

      expect(result.schema).toBe(CLINICAL_DOCUMENT_JSON_EXPORT_SCHEMA);
      expect(result.exportedAt).toBe('2026-04-24T10:00:00.000Z');
      expect(result.document).toEqual(document);
    });

    it('builds a readable json filename without unsafe path characters', () => {
      const document = {
        ...buildDocument(),
        patientName: 'Paciente / Test',
        title: 'Epicrisis: ingreso',
      };

      expect(buildClinicalDocumentJsonFileName(document)).toBe(
        'documento-clinico-2026-03-06-paciente-test-epicrisis-ingreso.json'
      );
    });

    it('imports a json export as a new draft copy instead of reusing the source id', () => {
      const source = {
        ...buildDocument(),
        status: 'signed' as const,
        isLocked: true,
        pdf: { exportStatus: 'exported' as const, fileId: 'drive-file-id' },
      };
      const payload = JSON.stringify(buildClinicalDocumentJsonExport(source));

      const result = prepareClinicalDocumentJsonImportDraft(payload, actor);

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
        JSON.stringify({ schema: 'wrong.schema', document: buildDocument() }),
        actor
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
        actor
      );

      expect(result.status).toBe('failed');
      expect(result.issues[0]?.kind).toBe('validation');
    });
  });
});
