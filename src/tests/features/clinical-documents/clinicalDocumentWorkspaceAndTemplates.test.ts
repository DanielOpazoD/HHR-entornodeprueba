import { queryClient, queryKeys } from '@/config/queryClient';
import type {
  ClinicalDocumentRecord,
  ClinicalDocumentVersionMeta,
} from '@/domain/clinical-documents/entities';
import {
  buildClinicalDocumentVersionSectionSnapshots,
  resolveClinicalDocumentVersionChangedSectionIds,
  withCurrentClinicalDocumentVersionSnapshotFallback,
} from '@/domain/clinical-documents/versionHistory';
import {
  buildClinicalDocumentTableHtml,
  TABLE_MAX_COLS,
  TABLE_MAX_ROWS,
  TABLE_MIN_COLS,
  TABLE_MIN_ROWS,
  validateTableConfig,
} from '@/features/clinical-documents/components/ClinicalDocumentTableDialog';
import {
  detectSlashCommand,
  removeSlashCommandFromHtml,
} from '@/features/clinical-documents/controllers/clinicalDocumentSlashCommandController';
import {
  getClinicalDocumentTypeLabel,
  listActiveClinicalDocumentTemplates,
} from '@/features/clinical-documents/controllers/clinicalDocumentTemplateController';
import {
  formatClinicalDocumentAuthorName,
  getClinicalDocumentPatientFieldLabel,
} from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import {
  resolveClinicalDocumentExceptionMessage,
  resolveClinicalDocumentOutcomeError,
  shouldClearSelectedClinicalDocument,
} from '@/features/clinical-documents/hooks/clinicalDocumentWorkspaceActionSupport';
import {
  buildRestoreClinicalDocumentTemplateConfirmOptions,
  canApplyClinicalDocumentTemplateSelection,
  canDeleteClinicalDocumentFromWorkspace,
  mergeDraftIntoClinicalDocumentsSidebar,
  resolveClinicalDocumentsWorkspaceAccessState,
} from '@/features/clinical-documents/hooks/clinicalDocumentsWorkspaceModelSupport';
import {
  filterClinicalDocumentsForCurrentEpisode,
  resolveNextSelectedClinicalDocumentId,
  resolveSelectedClinicalTemplateId,
} from '@/features/clinical-documents/hooks/useClinicalDocumentWorkspaceBootstrap';
import {
  executeCreateClinicalDocumentDraft,
  executeDeleteClinicalDocument,
  executePersistClinicalDocumentDraft,
  subscribeClinicalDocumentsByEpisodeKeys,
  type ClinicalDocumentPort,
} from '@/features/clinical-documents/services/clinicalDocumentUseCases';
import { setFirestoreEnabled } from '@/services/repositories/repositoryConfig';
import { QueryObserver } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

const buildWorkspaceDocument = (id: string, isLocked = false) => ({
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

describe('clinicalDocumentSlashCommandController', () => {
  describe('detectSlashCommand', () => {
    it('detects /lab followed by a space at end of text', () => {
      expect(detectSlashCommand('some text /lab ')).toBe('lab');
    });

    it('detects /lab followed by newline at end of text', () => {
      expect(detectSlashCommand('some text /lab\n')).toBe('lab');
    });

    it('detects /lab followed by multiple spaces', () => {
      expect(detectSlashCommand('/lab  ')).toBe('lab');
    });

    it('detects /lab as the only content', () => {
      expect(detectSlashCommand('/lab ')).toBe('lab');
    });

    it('returns null when /lab has no trailing whitespace', () => {
      expect(detectSlashCommand('/lab')).toBeNull();
    });

    it('returns null when /lab is in the middle of text', () => {
      expect(detectSlashCommand('/lab more text after')).toBeNull();
    });

    it('returns null for empty string', () => {
      expect(detectSlashCommand('')).toBeNull();
    });

    it('returns null for unrelated slash commands', () => {
      expect(detectSlashCommand('/test ')).toBeNull();
    });

    it('returns null for partial match', () => {
      expect(detectSlashCommand('/la ')).toBeNull();
    });
  });

  describe('removeSlashCommandFromHtml', () => {
    it('removes /lab and trailing space from plain text', () => {
      expect(removeSlashCommandFromHtml('Hello /lab ')).toBe('Hello ');
    });

    it('removes /lab without trailing space', () => {
      expect(removeSlashCommandFromHtml('Hello /lab')).toBe('Hello ');
    });

    it('removes /lab from HTML context', () => {
      expect(removeSlashCommandFromHtml('<p>Notes /lab </p>')).toBe('<p>Notes </p>');
    });

    it('removes the trailing command occurrence (the one the user just typed)', () => {
      expect(removeSlashCommandFromHtml('/lab /lab ')).toBe('/lab ');
    });

    it('returns unchanged HTML when no command present', () => {
      expect(removeSlashCommandFromHtml('<p>Regular text</p>')).toBe('<p>Regular text</p>');
    });

    it('handles empty string', () => {
      expect(removeSlashCommandFromHtml('')).toBe('');
    });

    it('does not corrupt an image src that contains "/lab"', () => {
      expect(removeSlashCommandFromHtml('<img src="https://host/lab/result.png">Notas /lab ')).toBe(
        '<img src="https://host/lab/result.png">Notas '
      );
    });

    it('does not corrupt a link href that contains "/lab"', () => {
      expect(removeSlashCommandFromHtml('<a href="https://host/labs">ver</a> resumen /lab ')).toBe(
        '<a href="https://host/labs">ver</a> resumen '
      );
    });

    it('removes the trailing command even when followed by closing tags', () => {
      expect(removeSlashCommandFromHtml('<div><span>Texto /lab </span></div>')).toBe(
        '<div><span>Texto </span></div>'
      );
    });

    it('removes the trailing command even when a <br> follows it', () => {
      expect(removeSlashCommandFromHtml('<div>Texto /lab <br></div>')).toBe(
        '<div>Texto <br></div>'
      );
    });
  });
});

describe('clinicalDocumentTableController', () => {
  describe('buildClinicalDocumentTableHtml', () => {
    it('generates a table with correct number of rows and columns', () => {
      const html = buildClinicalDocumentTableHtml({ cols: 3, rows: 4, hasHeader: false });

      const trMatches = html.match(/<tr>/g);
      const tdMatches = html.match(/<td /g);

      expect(trMatches).toHaveLength(4);
      expect(tdMatches).toHaveLength(12);
    });

    it('uses <th> tags and header styling for the first row when hasHeader is true', () => {
      const html = buildClinicalDocumentTableHtml({ cols: 2, rows: 3, hasHeader: true });

      const thMatches = html.match(/<th /g);
      const tdMatches = html.match(/<td /g);

      expect(thMatches).toHaveLength(2);
      expect(tdMatches).toHaveLength(4);
      expect(html).toContain('font-weight:600');
      expect(html).toContain('Col 1');
      expect(html).toContain('Col 2');
    });

    it('uses only <td> tags when hasHeader is false', () => {
      const html = buildClinicalDocumentTableHtml({ cols: 2, rows: 2, hasHeader: false });

      expect(html).not.toContain('<th');
      expect(html.match(/<td /g)).toHaveLength(4);
    });

    it('includes border-collapse and width:100% styles on the table', () => {
      const html = buildClinicalDocumentTableHtml({ cols: 1, rows: 2, hasHeader: false });

      expect(html).toContain('border-collapse:collapse');
      expect(html).toContain('width:100%');
    });

    it('appends a trailing paragraph for cursor placement', () => {
      const html = buildClinicalDocumentTableHtml({ cols: 1, rows: 2, hasHeader: false });

      expect(html).toContain('</table>');
      expect(html).toContain('<p><br></p>');
    });

    it('clamps columns to allowed range', () => {
      const tooFew = buildClinicalDocumentTableHtml({ cols: 0, rows: 2, hasHeader: false });
      const tooMany = buildClinicalDocumentTableHtml({ cols: 99, rows: 2, hasHeader: false });

      expect(tooFew.match(/<td /g)).toHaveLength(TABLE_MIN_COLS * 2);
      expect(tooMany.match(/<td /g)).toHaveLength(TABLE_MAX_COLS * 2);
    });

    it('clamps rows to allowed range', () => {
      const tooFew = buildClinicalDocumentTableHtml({ cols: 1, rows: 0, hasHeader: false });
      const tooMany = buildClinicalDocumentTableHtml({ cols: 1, rows: 99, hasHeader: false });

      expect(tooFew.match(/<tr>/g)).toHaveLength(TABLE_MIN_ROWS);
      expect(tooMany.match(/<tr>/g)).toHaveLength(TABLE_MAX_ROWS);
    });
  });

  describe('validateTableConfig', () => {
    it('returns null for a valid config', () => {
      expect(validateTableConfig({ cols: 3, rows: 5, hasHeader: true })).toBeNull();
    });

    it('returns error for columns out of range', () => {
      expect(validateTableConfig({ cols: 0, rows: 3, hasHeader: false })).toContain('Columnas');
      expect(validateTableConfig({ cols: 11, rows: 3, hasHeader: false })).toContain('Columnas');
    });

    it('returns error for rows out of range', () => {
      expect(validateTableConfig({ cols: 3, rows: 1, hasHeader: false })).toContain('Filas');
      expect(validateTableConfig({ cols: 3, rows: 21, hasHeader: false })).toContain('Filas');
    });
  });
});

describe('clinicalDocumentTemplateController', () => {
  it('lists the active templates required by the Diario-aligned clinical editor', () => {
    const templates = listActiveClinicalDocumentTemplates();
    expect(templates.map(template => template.id)).toEqual(
      expect.arrayContaining(['epicrisis', 'evolucion', 'informe_medico', 'otro'])
    );
    expect(templates.map(template => template.id)).toContain('epicrisis_traslado');
  });

  it('maps document types to compact labels', () => {
    expect(getClinicalDocumentTypeLabel('epicrisis')).toBe('Epicrisis');
    expect(getClinicalDocumentTypeLabel('epicrisis_traslado')).toBe('Epicrisis traslado');
    expect(getClinicalDocumentTypeLabel('otro')).toBe('Otro');
  });
});

describe('clinicalDocumentUseCases', () => {
  const actor = {
    uid: 'u1',
    email: 'doc@test.cl',
    displayName: 'Doctor Test',
    role: 'doctor_urgency',
  };

  const buildDraft = () => {
    const draft = createClinicalDocumentDraft({
      templateId: 'epicrisis',
      hospitalId: 'hhr',
      actor,
      episode: {
        patientRut: '11.111.111-1',
        patientName: 'Paciente Test',
        episodeKey: 'episode-1',
        admissionDate: '2026-04-24',
        sourceDailyRecordDate: '2026-04-24',
        sourceBedId: 'R1',
        specialty: 'Medicina',
      },
      patientFieldValues: {},
      medico: 'Doctor Test',
      especialidad: 'Medicina',
    });

    return {
      ...draft,
      currentVersion: 1,
      versionHistory: [
        {
          version: 1,
          savedAt: '2026-04-24T10:00:00.000Z',
          savedBy: actor,
          reason: 'manual' as const,
          sectionSnapshots: draft.sections.map(section => ({
            sectionId: section.id,
            title: section.title,
            content: section.content,
            order: section.order,
            kind: section.kind,
          })),
        },
      ],
      sections: draft.sections.map(section =>
        section.id === 'historia-evolucion'
          ? { ...section, content: 'Evolución actualizada.' }
          : section
      ),
    };
  };

  it('updates the observed count on confirmed writes even if the initial read completes late', async () => {
    const draft = buildDraft();
    let count = 0;
    let finishFirst!: (value: number) => void;
    const read = vi
      .fn(async () => count)
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            finishFirst = resolve;
          })
      );
    const observe = (episodeKey: string, queryFn: () => Promise<number>) =>
      new QueryObserver(queryClient, {
        queryKey: queryKeys.clinicalDocuments.presence('hhr', episodeKey),
        queryFn,
      });
    const target = observe(draft.episodeKey, read);
    const otherRead = vi.fn(async () => 2);
    const stopTarget = target.subscribe(() => {});
    const stopOther = observe('other-episode', otherRead).subscribe(() => {});
    const writeAuditEvent = vi.fn(async () => ({
      status: 'success' as const,
      data: null,
      issues: [],
    }));
    const clinicalDocumentPort = {
      createDraft: async () => {
        count++;
        return draft;
      },
      delete: async () => {
        count--;
      },
      saveDraft: async (record: ClinicalDocumentRecord) => {
        if (record.status === 'archived') count--;
        return record;
      },
    } as unknown as ClinicalDocumentPort;
    try {
      await executeCreateClinicalDocumentDraft(draft, 'hhr', { clinicalDocumentPort });
      await vi.waitFor(() => expect(target.getCurrentResult().data).toBe(1));
      finishFirst(0);
      await executePersistClinicalDocumentDraft(draft, 'hhr', actor, 'manual', {
        clinicalDocumentPort,
      });
      await executeDeleteClinicalDocument(
        draft.id,
        'hhr',
        { deletedBy: actor.email, episodeKey: draft.episodeKey },
        {
          clinicalDocumentPort,
          writeAuditEvent: async () => ({ status: 'failed', data: null, issues: [] }),
        }
      );
      expect(target.getCurrentResult().data).toBe(1);
      expect(read).toHaveBeenCalledTimes(2);
      await executeDeleteClinicalDocument(
        draft.id,
        'hhr',
        { deletedBy: actor.email, episodeKey: draft.episodeKey },
        { clinicalDocumentPort, writeAuditEvent }
      );
      await vi.waitFor(() => expect(target.getCurrentResult().data).toBe(0));
      await executeCreateClinicalDocumentDraft(draft, 'hhr', { clinicalDocumentPort });
      await vi.waitFor(() => expect(target.getCurrentResult().data).toBe(1));
      await executePersistClinicalDocumentDraft(
        { ...draft, status: 'archived' },
        'hhr',
        actor,
        'manual',
        { clinicalDocumentPort }
      );
      await vi.waitFor(() => expect(target.getCurrentResult().data).toBe(0));
      expect(otherRead).toHaveBeenCalledTimes(1);
    } finally {
      stopTarget();
      stopOther();
      queryClient.clear();
    }
  });

  it('persists version metadata with changed section ids and section snapshots', async () => {
    const saveDraft = vi.fn(async record => record);
    const port = {
      saveDraft,
    } as unknown as ClinicalDocumentPort;

    const result = await executePersistClinicalDocumentDraft(buildDraft(), 'hhr', actor, 'manual', {
      clinicalDocumentPort: port,
    });

    expect(result.status).toBe('success');
    const savedRecord = saveDraft.mock.calls[0]?.[0];
    const latestVersion = savedRecord.versionHistory.at(-1);
    expect(latestVersion).toMatchObject({
      version: 2,
      reason: 'manual',
      changedSectionIds: ['historia-evolucion'],
    });
    expect(latestVersion?.sectionSnapshots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sectionId: 'historia-evolucion',
          title: expect.any(String),
          content: 'Evolución actualizada.',
        }),
      ])
    );
  });

  it('coalesces rapid autosaves and caps versionHistory at 30 entries to prevent Firestore 1 MiB overflow', async () => {
    vi.useFakeTimers();
    try {
      const saveDraft = vi.fn(async record => record);
      const port = { saveDraft } as unknown as ClinicalDocumentPort;
      const largeBody = '<p>Evolución clínica detallada con antecedentes y plan.</p>'.repeat(180);
      let current: ClinicalDocumentRecord = buildDraft();
      current.sections = current.sections.map(section => ({ ...section, content: largeBody }));

      let now = new Date('2026-04-24T10:00:00.000Z').getTime();
      for (let i = 0; i < 100; i += 1) {
        now += i % 2 === 0 ? 15_000 : 10 * 60_000;
        vi.setSystemTime(now);
        current = {
          ...current,
          sections: current.sections.map((section, idx) =>
            idx === 0 ? { ...section, content: `${largeBody} #${i}` } : section
          ),
        };
        const result = await executePersistClinicalDocumentDraft(
          current,
          'hhr',
          actor,
          'autosave',
          {
            clinicalDocumentPort: port,
          }
        );
        expect(result.status).toBe('success');
        current = result.data!;
      }

      expect(current.versionHistory.length).toBeLessThanOrEqual(30);
      expect(current.versionHistory[0]?.sectionSnapshots).toBeUndefined();
      expect(current.versionHistory.at(-1)?.sectionSnapshots?.length).toBeGreaterThan(0);
      expect(JSON.stringify(current).length).toBeLessThan(650_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconciles cached census presence badges on confirmed viewer snapshots without altering unconfirmed reads', () => {
    const draft = buildDraft();
    const presenceQueryKey = queryKeys.clinicalDocuments.presence('hhr', draft.episodeKey);
    const otherHospital = queryKeys.clinicalDocuments.presence('other', draft.episodeKey);
    queryClient.setQueryData(presenceQueryKey, 1);
    queryClient.setQueryData(otherHospital, 3);

    let emitSnapshot: ((docs: ClinicalDocumentRecord[], confirmed?: boolean) => void) | undefined;
    const clinicalDocumentPort = {
      subscribeByEpisodeKeys: vi.fn((_keys, callback) => {
        emitSnapshot = callback;
        return () => {};
      }),
    } as unknown as ClinicalDocumentPort;
    const received = vi.fn();

    try {
      const unsubscribe = subscribeClinicalDocumentsByEpisodeKeys(
        [draft.episodeKey],
        received,
        'hhr',
        { clinicalDocumentPort }
      );

      emitSnapshot?.([], false);
      expect(queryClient.getQueryData(presenceQueryKey)).toEqual(1);

      emitSnapshot?.([], true);
      expect(queryClient.getQueryData(presenceQueryKey)).toEqual(0);

      expect(queryClient.getQueryData(otherHospital)).toEqual(3);

      emitSnapshot?.([draft], true);
      expect(queryClient.getQueryData(presenceQueryKey)).toEqual(1);

      unsubscribe();

      setFirestoreEnabled(false);
      const localUnsubscribe = subscribeClinicalDocumentsByEpisodeKeys(
        [draft.episodeKey],
        received,
        'hhr',
        { clinicalDocumentPort }
      );
      emitSnapshot?.([], true);
      expect(queryClient.getQueryData(presenceQueryKey)).toEqual(1);
      localUnsubscribe();
    } finally {
      setFirestoreEnabled(true);
      queryClient.clear();
    }
  });
});

describe('clinicalDocumentVersionHistoryController', () => {
  const actor = {
    uid: 'u1',
    email: 'doc@test.cl',
    displayName: 'Doctor Test',
    role: 'doctor_urgency',
  };

  const buildRecord = (contentBySection: Record<string, string>): ClinicalDocumentRecord =>
    ({
      id: 'doc-1',
      hospitalId: 'hhr',
      documentType: 'epicrisis',
      templateId: 'epicrisis',
      templateVersion: 1,
      title: 'Epicrisis',
      patientInfoTitle: 'Información del Paciente',
      footerMedicoLabel: 'Médico',
      footerEspecialidadLabel: 'Especialidad',
      patientRut: '11.111.111-1',
      patientName: 'Paciente Test',
      episodeKey: 'episode-1',
      patientFields: [],
      sections: [
        {
          id: 'evolucion',
          title: 'Evolución clínica',
          content: contentBySection.evolucion || '',
          order: 2,
        },
        {
          id: 'diagnosticos',
          title: 'Diagnósticos',
          content: contentBySection.diagnosticos || '',
          order: 1,
        },
      ],
      medico: 'Doctor Test',
      especialidad: 'Medicina',
      status: 'draft',
      isLocked: false,
      isActiveEpisodeDocument: true,
      currentVersion: 1,
      versionHistory: [],
      audit: {
        createdAt: '2026-04-24T10:00:00.000Z',
        createdBy: actor,
        updatedAt: '2026-04-24T10:00:00.000Z',
        updatedBy: actor,
      },
    }) as ClinicalDocumentRecord;

  it('builds ordered section snapshots for version history previews', () => {
    const snapshots = buildClinicalDocumentVersionSectionSnapshots(
      buildRecord({ evolucion: 'Evolución actual', diagnosticos: 'Dx actual' })
    );

    expect(snapshots).toEqual([
      {
        sectionId: 'diagnosticos',
        title: 'Diagnósticos',
        content: 'Dx actual',
        order: 1,
        kind: undefined,
      },
      {
        sectionId: 'evolucion',
        title: 'Evolución clínica',
        content: 'Evolución actual',
        order: 2,
        kind: undefined,
      },
    ]);
  });

  it('resolves changed sections against the previous version snapshot', () => {
    const previousVersion: ClinicalDocumentVersionMeta = {
      version: 1,
      savedAt: '2026-04-24T10:00:00.000Z',
      savedBy: actor,
      reason: 'manual',
      sectionSnapshots: buildClinicalDocumentVersionSectionSnapshots(
        buildRecord({ evolucion: 'Evolución previa', diagnosticos: 'Dx actual' })
      ),
    };

    const changed = resolveClinicalDocumentVersionChangedSectionIds(
      buildRecord({ evolucion: 'Evolución actualizada', diagnosticos: 'Dx actual' }),
      previousVersion
    );

    expect(changed).toEqual(['evolucion']);
  });

  it('does not mark every section as changed when the previous version has no comparable snapshot', () => {
    const previousVersion: ClinicalDocumentVersionMeta = {
      version: 1,
      savedAt: '2026-04-24T10:00:00.000Z',
      savedBy: actor,
      reason: 'autosave',
    };

    const changed = resolveClinicalDocumentVersionChangedSectionIds(
      buildRecord({ evolucion: 'Sin cambios reales', diagnosticos: 'Dx actual' }),
      previousVersion
    );

    expect(changed).toEqual([]);
  });

  it('fills the current version preview from the live document when persisted snapshots are missing', () => {
    const record = {
      ...buildRecord({ evolucion: 'Evolución visible', diagnosticos: 'Dx visible' }),
      currentVersion: 2,
      versionHistory: [
        {
          version: 2,
          savedAt: '2026-04-25T09:40:00.000Z',
          savedBy: actor,
          reason: 'autosave' as const,
        },
        {
          version: 1,
          savedAt: '2026-04-25T09:39:00.000Z',
          savedBy: actor,
          reason: 'manual' as const,
        },
      ],
    };

    const versions = withCurrentClinicalDocumentVersionSnapshotFallback(record);

    expect(versions[0]?.sectionSnapshots).toEqual(
      buildClinicalDocumentVersionSectionSnapshots(record)
    );
    expect(versions[0]?.changedSectionIds).toEqual([]);
    expect(versions[1]?.sectionSnapshots).toBeUndefined();
  });
});

describe('clinicalDocumentWorkspaceActionSupport', () => {
  it('resolves outcome error preferring user-safe messages', () => {
    expect(
      resolveClinicalDocumentOutcomeError(
        {
          status: 'failed',
          data: null,
          userSafeMessage: 'Mensaje seguro.',
          issues: [{ kind: 'unknown', message: 'raw failure' }],
        },
        'fallback'
      )
    ).toBe('Mensaje seguro.');
  });

  it('resolves thrown exception messages with fallback for unknown values', () => {
    expect(resolveClinicalDocumentExceptionMessage(new Error('boom'), 'fallback')).toBe('boom');
    expect(resolveClinicalDocumentExceptionMessage('raw', 'fallback')).toBe('fallback');
  });

  it('detects when deleting the active document should clear workspace selection', () => {
    expect(shouldClearSelectedClinicalDocument('doc-1', 'doc-1')).toBe(true);
    expect(shouldClearSelectedClinicalDocument('doc-1', 'doc-2')).toBe(false);
    expect(shouldClearSelectedClinicalDocument(null, 'doc-1')).toBe(false);
  });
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
    const primary = buildWorkspaceDocument('primary');
    const secondary = buildWorkspaceDocument('secondary');

    expect(resolveNextSelectedClinicalDocumentId([primary, secondary], null)).toBe('primary');
    expect(resolveNextSelectedClinicalDocumentId([primary, secondary], 'secondary')).toBe(
      'secondary'
    );
    expect(resolveNextSelectedClinicalDocumentId([primary], 'missing')).toBe('primary');
    expect(resolveNextSelectedClinicalDocumentId([], 'missing')).toBeNull();
  });

  it('rejects documents from another patient even when a stale episode key matches the bed', () => {
    const oldPatientDocument = {
      ...buildWorkspaceDocument('old-patient-doc'),
      episodeKey: 'ep_stale_bed_episode',
      patientRut: '10.000.102-0',
      patientName: 'Cuten Wenuli Ruso',
    };
    const currentPatientDocument = {
      ...buildWorkspaceDocument('current-patient-doc'),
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
      ...buildWorkspaceDocument('passport-doc'),
      episodeKey: 'ep_passport_r3',
      patientRut: 'c6-xxxvhg5',
    };
    const collidingPassportDoc = {
      ...buildWorkspaceDocument('colliding-passport-doc'),
      episodeKey: 'ep_passport_r3',
      patientRut: 'A6B5',
    };
    const collidingRutDoc = {
      ...buildWorkspaceDocument('colliding-rut-doc'),
      episodeKey: 'ep_passport_r3',
      patientRut: '6-5',
    };
    const archivedDoc = {
      ...buildWorkspaceDocument('archived-doc'),
      episodeKey: 'ep_passport_r3',
      patientRut: 'C6XXXVHG5',
      status: 'archived' as const,
    };
    const placeholderWithPassportFieldDoc = {
      ...buildWorkspaceDocument('placeholder-field-doc'),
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

describe('clinicalDocumentsWorkspaceModelSupport', () => {
  const patient = {
    patientName: 'Paciente Test',
    rut: '11.111.111-1',
    specialty: 'Medicina',
  };

  it('resolves access state consistently for viewer and admin on closed episodes', () => {
    expect(resolveClinicalDocumentsWorkspaceAccessState(patient as never, 'viewer')).toMatchObject({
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
    const primary = buildWorkspaceDocument('primary');
    const secondary = buildWorkspaceDocument('secondary');
    const merged = mergeDraftIntoClinicalDocumentsSidebar([primary, secondary], {
      ...secondary,
      title: 'Actualizado',
    });

    expect(merged[0].title).toBe(primary.title);
    expect(merged[1].title).toBe('Actualizado');
  });

  it('allows template actions only when the draft is editable and unlocked', () => {
    expect(
      canApplyClinicalDocumentTemplateSelection({
        draft: buildWorkspaceDocument('doc-1'),
        canEdit: true,
      })
    ).toBe(true);
    expect(
      canApplyClinicalDocumentTemplateSelection({
        draft: buildWorkspaceDocument('doc-2', true),
        canEdit: true,
      })
    ).toBe(false);
    expect(canApplyClinicalDocumentTemplateSelection({ draft: null, canEdit: true })).toBe(false);
  });

  it('allows the document author to delete their own active unlocked document', () => {
    const ownedDocument = {
      ...buildWorkspaceDocument('doc-owned'),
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
