import {
  formatClinicalDocumentAuthorName,
  getClinicalDocumentPatientFieldLabel,
} from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import {
  filterClinicalDocumentsForCurrentEpisode,
  resolveNextSelectedClinicalDocumentId,
  resolveSelectedClinicalTemplateId,
} from '@/features/clinical-documents/hooks/clinicalDocumentWorkspaceBootstrapSupport';
import {
  buildRestoreClinicalDocumentTemplateConfirmOptions,
  canApplyClinicalDocumentTemplateSelection,
  canDeleteClinicalDocumentFromWorkspace,
  mergeDraftIntoClinicalDocumentsSidebar,
  resolveClinicalDocumentsWorkspaceAccessState,
} from '@/features/clinical-documents/hooks/clinicalDocumentsWorkspaceModelSupport';
import { describe, expect, it } from 'vitest';

describe('clinicalDocumentWorkspaceBootstrapSupport', () => {
  const buildDocument = (id: string) => ({
    ...createClinicalDocumentDraft({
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
    }),
    id,
  });

  describe('clinicalDocumentWorkspaceBootstrapSupport', () => {
    it('resolves selected template with safe fallback', () => {
      expect(
        resolveSelectedClinicalTemplateId(
          [
            {
              id: 'epicrisis',
              name: 'Epicrisis',
              title: 'Epicrisis',
              version: 1,
              patientFields: [],
              sections: [],
              allowCustomTitle: false,
              allowAddSection: false,
              allowClinicalUpdateSections: false,
              status: 'active',
              documentType: 'epicrisis',
              defaultPatientInfoTitle: 'Paciente',
              defaultFooterMedicoLabel: 'Médico',
              defaultFooterEspecialidadLabel: 'Especialidad',
            },
          ],
          'missing'
        )
      ).toBe('epicrisis');
    });

    it('keeps selection when still present and falls back to first document otherwise', () => {
      const primary = buildDocument('primary');
      const secondary = buildDocument('secondary');

      expect(resolveNextSelectedClinicalDocumentId([primary, secondary], null)).toBe('primary');
      expect(resolveNextSelectedClinicalDocumentId([primary, secondary], 'secondary')).toBe(
        'secondary'
      );
      expect(resolveNextSelectedClinicalDocumentId([primary], 'missing')).toBe('primary');
      expect(resolveNextSelectedClinicalDocumentId([], 'missing')).toBeNull();
    });

    it('rejects documents from another patient even when a stale episode key matches the bed', () => {
      const oldPatientDocument = {
        ...buildDocument('old-patient-doc'),
        episodeKey: 'ep_stale_bed_episode',
        patientRut: '10.000.102-0',
        patientName: 'Cuten Wenuli Ruso',
      };
      const currentPatientDocument = {
        ...buildDocument('current-patient-doc'),
        episodeKey: 'ep_stale_bed_episode',
        patientRut: '10.000.129-2',
        patientName: 'Ricicog Vugocofeta Nerolar',
      };

      expect(
        filterClinicalDocumentsForCurrentEpisode({
          documents: [oldPatientDocument, currentPatientDocument],
          currentEpisodeKey: 'ep_stale_bed_episode',
          currentPatientRut: '10.000.129-2',
        }).map(document => document.id)
      ).toEqual(['current-patient-doc']);
    });

    it('matches foreign passports by full alphanumeric identity and excludes archived or mismatched documents', () => {
      const passportDoc = {
        ...buildDocument('passport-doc'),
        episodeKey: 'ep_passport_r3',
        patientRut: 'c6-xxxvhg5',
      };
      const collidingPassportDoc = {
        ...buildDocument('colliding-passport-doc'),
        episodeKey: 'ep_passport_r3',
        patientRut: 'A6B5',
      };
      const collidingRutDoc = {
        ...buildDocument('colliding-rut-doc'),
        episodeKey: 'ep_passport_r3',
        patientRut: '6-5',
      };
      const archivedDoc = {
        ...buildDocument('archived-doc'),
        episodeKey: 'ep_passport_r3',
        patientRut: 'C6XXXVHG5',
        status: 'archived' as const,
      };
      const placeholderWithPassportFieldDoc = {
        ...buildDocument('placeholder-field-doc'),
        episodeKey: 'ep_passport_r3',
        patientRut: 'SIN RUT',
        patientFields: [{ id: 'rut', label: 'RUT', value: 'C6XXXVHG5', type: 'text' as const }],
      };

      expect(
        filterClinicalDocumentsForCurrentEpisode({
          documents: [
            passportDoc,
            collidingPassportDoc,
            collidingRutDoc,
            archivedDoc,
            placeholderWithPassportFieldDoc,
          ],
          currentEpisodeKey: 'ep_passport_r3',
          currentPatientRut: 'C6XXXVHG5',
        }).map(document => document.id)
      ).toEqual(['passport-doc', 'placeholder-field-doc']);
    });
  });
});

describe('clinicalDocumentWorkspaceController', () => {
  describe('clinicalDocumentWorkspaceController', () => {
    it('renames the epicrisis report date field to Fecha de alta', () => {
      const field = { id: 'finf', label: 'Fecha del informe', value: '', type: 'date' as const };
      expect(getClinicalDocumentPatientFieldLabel(field, 'epicrisis')).toBe('Fecha de alta');
    });

    it('formats author names as first name plus first surname', () => {
      expect(formatClinicalDocumentAuthorName('Juan Pablo Perez Soto')).toBe('Juan Perez');
      expect(formatClinicalDocumentAuthorName('Ana Perez')).toBe('Ana Perez');
    });
  });
});

describe('clinicalDocumentsWorkspaceModelSupport', () => {
  const patient = {
    patientName: 'Paciente Test',
    rut: '11.111.111-1',
    specialty: 'Medicina',
  };

  const buildDocument = (id: string, isLocked = false) => ({
    ...createClinicalDocumentDraft({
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
    }),
    id,
    isLocked,
  });

  describe('clinicalDocumentsWorkspaceModelSupport', () => {
    it('resolves access state consistently for viewer and admin on closed episodes', () => {
      expect(
        resolveClinicalDocumentsWorkspaceAccessState(patient as never, 'viewer')
      ).toMatchObject({
        canRead: false,
        canEdit: false,
        canDelete: false,
        persistReason: 'autosave',
      });

      expect(
        resolveClinicalDocumentsWorkspaceAccessState(
          { ...patient, transferDate: '2026-03-10' } as never,
          'admin'
        )
      ).toMatchObject({
        canRead: true,
        canEdit: true,
        canDelete: true,
        persistReason: 'admin_fix',
      });
    });

    it('lets specialists edit drafts while routing delete through the document guard', () => {
      expect(
        resolveClinicalDocumentsWorkspaceAccessState(patient as never, 'doctor_specialist')
      ).toMatchObject({
        canRead: true,
        canEdit: true,
        canDelete: false,
        canDeleteByRole: false,
        canMutateEpisode: true,
      });
    });

    it('keeps nurses in visualization mode for clinical documents', () => {
      expect(
        resolveClinicalDocumentsWorkspaceAccessState(patient as never, 'nurse_hospital')
      ).toMatchObject({
        canRead: true,
        canEdit: false,
        canDelete: false,
        canDeleteByRole: false,
        canMutateEpisode: true,
      });
    });

    it('merges the draft into sidebar documents without changing unrelated entries', () => {
      const primary = buildDocument('primary');
      const secondary = buildDocument('secondary');
      const merged = mergeDraftIntoClinicalDocumentsSidebar([primary, secondary], {
        ...secondary,
        title: 'Actualizado',
      });

      expect(merged[0].title).toBe(primary.title);
      expect(merged[1].title).toBe('Actualizado');
    });

    it('allows template actions only when the draft is editable and unlocked', () => {
      expect(
        canApplyClinicalDocumentTemplateSelection({ draft: buildDocument('doc-1'), canEdit: true })
      ).toBe(true);
      expect(
        canApplyClinicalDocumentTemplateSelection({
          draft: buildDocument('doc-2', true),
          canEdit: true,
        })
      ).toBe(false);
      expect(canApplyClinicalDocumentTemplateSelection({ draft: null, canEdit: true })).toBe(false);
    });

    it('allows the document author to delete their own active unlocked document', () => {
      const ownedDocument = {
        ...buildDocument('doc-owned'),
        isActiveEpisodeDocument: true,
        isLocked: false,
      };

      expect(
        canDeleteClinicalDocumentFromWorkspace({
          document: ownedDocument,
          canDeleteByRole: false,
          canMutateEpisode: true,
          role: 'doctor_urgency',
          user: { uid: 'u1', email: 'doctor@test.com' },
        })
      ).toBe(true);

      expect(
        canDeleteClinicalDocumentFromWorkspace({
          document: { ...ownedDocument, isLocked: true },
          canDeleteByRole: false,
          canMutateEpisode: true,
          role: 'doctor_urgency',
          user: { uid: 'u1', email: 'doctor@test.com' },
        })
      ).toBe(false);

      expect(
        canDeleteClinicalDocumentFromWorkspace({
          document: ownedDocument,
          canDeleteByRole: false,
          canMutateEpisode: true,
          role: 'doctor_urgency',
          user: { uid: 'other-user', email: 'other@test.com' },
        })
      ).toBe(false);

      expect(
        canDeleteClinicalDocumentFromWorkspace({
          document: ownedDocument,
          canDeleteByRole: false,
          canMutateEpisode: true,
          role: 'nurse_hospital',
          user: { uid: 'u1', email: 'doctor@test.com' },
        })
      ).toBe(false);
    });

    it('builds a stable restore-template confirmation payload', () => {
      expect(buildRestoreClinicalDocumentTemplateConfirmOptions()).toEqual({
        title: 'Reestablecer plantilla del documento',
        message:
          'Se restaurarán el título, las etiquetas y las secciones base de la plantilla. El contenido clínico editable actual se reemplazará por la estructura original del documento.',
        confirmText: 'Reestablecer',
        cancelText: 'Cancelar',
        variant: 'warning',
      });
    });
  });
});
