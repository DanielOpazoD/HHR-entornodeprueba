import type { ClinicalDocumentSection } from '@/domain/clinical-documents/entities';
import { resolveAutosaveIndicatorState } from '@/features/clinical-documents/components/ClinicalDocumentStatusBar';
import { resolveClinicalDocumentInsertTarget } from '@/features/clinical-documents/components/ClinicalDocumentsWorkspace';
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
  getCurrentDateValue,
  getCurrentTimeValue,
} from '@/features/clinical-documents/controllers/clinicalDocumentEpisodeController';
import { serializeClinicalDocument } from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import { createClinicalUpdateSection } from '@/features/clinical-documents/hooks/clinicalDocumentDraftReducer';
import type { ClinicalDocumentDraftBaseState } from '@/features/clinical-documents/hooks/clinicalDocumentDraftReducer';
import { resolveClinicalDocumentDraftLoad } from '@/features/clinical-documents/use-cases/clinicalDocumentEditorUseCases';
import { DataFactory } from '@/tests/factories/DataFactory';
import { describe, expect, it, vi } from 'vitest';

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

    it('inserts external clinical text into the active visible editor section', () => {
      const document = buildDocument();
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
      const document = buildDocument();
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
  const buildDocument = () =>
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

  const buildPendingSnapshot = (document = buildDocument()) => ({
    document,
    snapshot: serializeClinicalDocument(document),
  });

  describe('clinicalDocumentDraftRemoteSyncController', () => {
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
      const document = buildDocument();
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
});

describe('clinicalDocumentEditorUseCases', () => {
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

  const emptyBaseState: ClinicalDocumentDraftBaseState = {
    snapshot: '',
    updatedAt: '',
  };

  describe('clinicalDocumentEditorUseCases', () => {
    it('stages a remote version when a dirty draft receives a newer update', () => {
      const current = buildRecord();
      const remote = {
        ...buildRecord(),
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
      const current = buildRecord();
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
      const current = buildRecord();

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
      const current = buildRecord();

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
      const current = buildRecord();
      const remote = {
        ...buildRecord(),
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
      expect(values.finf).toBe(getCurrentDateValue());
      expect(values.hinf).toBe(getCurrentTimeValue());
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
});
