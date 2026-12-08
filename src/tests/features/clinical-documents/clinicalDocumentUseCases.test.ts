import { describe, expect, it, vi } from 'vitest';

import { QueryObserver } from '@tanstack/react-query';
import { queryClient, queryKeys } from '@/config/queryClient';
import {
  executeCreateClinicalDocumentDraft,
  executeDeleteClinicalDocument,
  executePersistClinicalDocumentDraft,
} from '@/application/clinical-documents/clinicalDocumentUseCases';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import type { ClinicalDocumentPort } from '@/application/ports/clinicalDocumentPort';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';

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

describe('clinicalDocumentUseCases', () => {
  it('updates the observed count on confirmed writes even if the initial read completes late', async () => {
    const draft = buildDraft();
    const date = draft.sourceDailyRecordDate;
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
        queryKey: [...queryKeys.clinicalDocuments.presence, date, episodeKey],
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
      saveDraft: async () => draft,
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
      // 100 autosaves: 50 rapid pauses within 5-min bursts + 50 across 10-min intervals.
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
});
