// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

import { serializeClinicalDocument } from '@/features/clinical-documents/controllers/clinicalDocumentWorkspaceController';
import { createClinicalDocumentDraft } from '@/features/clinical-documents/domain/factories';
import { useClinicalDocumentDraftAutosave } from '@/features/clinical-documents/hooks/useClinicalDocumentDraftAutosave';
import * as criticalClinicalActionRecorder from '@/services/observability/criticalClinicalActionRecorder';
import type { ClinicalDocumentRecord } from '@/domain/clinical-documents/entities';
import { createAuditRenderHook, createTestAuditValue } from '@/tests/support/auditTestContext';

const executePersistClinicalDocumentEditorDraft = vi.fn();
const auditContextMocks = vi.hoisted(() => ({
  logClinicalDocumentEdited: vi.fn(),
  recordCriticalClinicalAction: vi.fn(),
}));

vi.mock('@/features/clinical-documents/use-cases/clinicalDocumentEditorUseCases', () => ({
  executePersistClinicalDocumentEditorDraft: (...args: unknown[]) =>
    executePersistClinicalDocumentEditorDraft(...args),
}));

vi.unmock('@/context/AuditContext');
const renderHook = createAuditRenderHook(
  createTestAuditValue({ logClinicalDocumentEdited: auditContextMocks.logClinicalDocumentEdited })
);

const buildDraft = (content: string): ClinicalDocumentRecord => {
  const draft = createClinicalDocumentDraft({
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

  draft.sections = draft.sections.map(section =>
    section.id === 'antecedentes' ? { ...section, content } : section
  );

  return draft;
};

const createDeferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('useClinicalDocumentDraftAutosave', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    vi.spyOn(criticalClinicalActionRecorder, 'recordCriticalClinicalAction').mockImplementation(
      auditContextMocks.recordCriticalClinicalAction
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ignores stale autosave responses when a newer save is already in flight', async () => {
    const firstDeferred = createDeferred<{
      status: 'success';
      data: ClinicalDocumentRecord;
      issues: [];
    }>();
    const secondDeferred = createDeferred<{
      status: 'success';
      data: ClinicalDocumentRecord;
      issues: [];
    }>();

    const firstDraft = buildDraft('<p>Primera versión</p>');
    const secondDraft = buildDraft('<p>Segunda versión</p>');
    const dispatch = vi.fn();
    const draftRef = { current: firstDraft };
    const lastPersistedSnapshotRef = { current: '' };

    executePersistClinicalDocumentEditorDraft
      .mockReturnValueOnce(firstDeferred.promise)
      .mockReturnValueOnce(secondDeferred.promise);

    const { rerender } = renderHook(
      ({ draft }) =>
        useClinicalDocumentDraftAutosave({
          draft,
          pendingSnapshot: serializeClinicalDocument(draft),
          canEdit: true,
          isActive: true,
          hospitalId: 'hhr',
          role: 'doctor_urgency',
          persistReason: 'autosave',
          user: {
            uid: 'u1',
            email: 'doctor@test.com',
            displayName: 'Doctor Test',
          },
          dispatch,
          draftRef,
          lastPersistedSnapshotRef,
        }),
      { initialProps: { draft: firstDraft } }
    );

    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    draftRef.current = secondDraft;
    rerender({ draft: secondDraft });

    await act(async () => {
      vi.advanceTimersByTime(900);
    });

    await act(async () => {
      secondDeferred.resolve({
        status: 'success',
        data: secondDraft,
        issues: [],
      });
      await secondDeferred.promise;
    });

    await act(async () => {
      firstDeferred.resolve({
        status: 'success',
        data: firstDraft,
        issues: [],
      });
      await firstDeferred.promise;
    });

    expect(dispatch).toHaveBeenCalledWith({ type: 'AUTOSAVE_REQUESTED' });
    expect(dispatch).toHaveBeenCalledWith({
      type: 'AUTOSAVE_COMMIT_BASE',
      document: secondDraft,
      requestedSnapshot: expect.any(String),
      savedSnapshot: expect.any(String),
    });

    expect(dispatch).not.toHaveBeenCalledWith({
      type: 'AUTOSAVE_COMMIT_BASE',
      document: firstDraft,
      requestedSnapshot: expect.any(String),
      savedSnapshot: expect.any(String),
    });
  });

  it.each(['inactive', 'hidden', 'pagehide', 'unmount'])(
    'flushes a scheduled draft once on %s',
    async exit => {
      const draft = buildDraft('<p style="margin-left: 24px;">Texto con sangría</p>');
      const dispatch = vi.fn();
      const draftRef = { current: draft };
      const lastPersistedSnapshotRef = { current: '' };

      executePersistClinicalDocumentEditorDraft.mockResolvedValue({
        status: 'success',
        data: draft,
        issues: [],
      });

      const { rerender, unmount } = renderHook(
        ({ isActive }) =>
          useClinicalDocumentDraftAutosave({
            draft,
            pendingSnapshot: serializeClinicalDocument(draft),
            canEdit: true,
            isActive,
            hospitalId: 'hhr',
            role: 'doctor_urgency',
            persistReason: 'autosave',
            user: {
              uid: 'u1',
              email: 'doctor@test.com',
              displayName: 'Doctor Test',
            },
            dispatch,
            draftRef,
            lastPersistedSnapshotRef,
          }),
        { initialProps: { isActive: true } }
      );

      expect(executePersistClinicalDocumentEditorDraft).not.toHaveBeenCalled();

      const blocksUnload = () =>
        !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
      expect(blocksUnload()).toBe(true);
      if (exit === 'inactive') rerender({ isActive: false });
      await act(async () => {
        if (exit === 'pagehide') window.dispatchEvent(new Event('pagehide'));
        if (exit === 'hidden') {
          const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
          hidden.mockRestore();
        }
        if (exit !== 'unmount')
          expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledOnce();
        unmount();
        await vi.advanceTimersByTimeAsync(1200);
      });

      expect(blocksUnload()).toBe(false);
      expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledTimes(1);
      expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledWith(
        expect.objectContaining({
          record: draft,
          reason: 'autosave',
        })
      );
    }
  );

  it('logs successful autosaves through the audit context when the save is not an admin fix', async () => {
    const draft = buildDraft('<p>Texto clínico actualizado</p>');
    const dispatch = vi.fn();
    const draftRef = { current: draft };
    const lastPersistedSnapshotRef = { current: '' };

    executePersistClinicalDocumentEditorDraft.mockResolvedValue({
      status: 'success',
      data: draft,
      issues: [],
    });

    renderHook(() =>
      useClinicalDocumentDraftAutosave({
        draft,
        pendingSnapshot: serializeClinicalDocument(draft),
        canEdit: true,
        isActive: true,
        hospitalId: 'hhr',
        role: 'doctor_urgency',
        persistReason: 'autosave',
        user: {
          uid: 'u1',
          email: 'doctor@test.com',
          displayName: 'Doctor Test',
        },
        dispatch,
        draftRef,
        lastPersistedSnapshotRef,
      })
    );

    await act(async () => {
      vi.advanceTimersByTime(900);
      await Promise.resolve();
    });

    expect(auditContextMocks.logClinicalDocumentEdited).toHaveBeenCalledWith(
      draft.id,
      draft.templateId,
      draft.title,
      draft.patientRut,
      draft.sourceDailyRecordDate
    );
    expect(auditContextMocks.recordCriticalClinicalAction).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'clinical_document',
        action: 'clinical_document_saved',
        outcome: 'success',
        clinicalDate: draft.sourceDailyRecordDate,
        documentId: draft.id,
        documentType: draft.templateId,
        patientRut: '11.111.111-1',
        userId: 'u1',
        userRole: 'doctor_urgency',
      })
    );
  });

  it('does not flush on deactivation when the draft already matches the last persisted snapshot', async () => {
    const draft = buildDraft('<p>Sin cambios pendientes</p>');
    const dispatch = vi.fn();
    const draftRef = { current: draft };
    const lastPersistedSnapshotRef = { current: serializeClinicalDocument(draft) };

    renderHook(() =>
      useClinicalDocumentDraftAutosave({
        draft,
        pendingSnapshot: serializeClinicalDocument(draft),
        canEdit: true,
        isActive: false,
        hospitalId: 'hhr',
        role: 'doctor_urgency',
        persistReason: 'autosave',
        user: {
          uid: 'u1',
          email: 'doctor@test.com',
          displayName: 'Doctor Test',
        },
        dispatch,
        draftRef,
        lastPersistedSnapshotRef,
      })
    );

    expect(executePersistClinicalDocumentEditorDraft).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith({ type: 'AUTOSAVE_REQUESTED' });
  });

  it('flushes a pending autosave when switching to another document before the debounce fires', async () => {
    const firstDraft = buildDraft('<p style="margin-left: 24px;">Primer documento</p>');
    const secondDraft = {
      ...buildDraft('<p>Segundo documento</p>'),
      id: 'doc-2',
    };
    const dispatch = vi.fn();
    const draftRef = { current: firstDraft };
    const lastPersistedSnapshotRef = { current: '' };

    executePersistClinicalDocumentEditorDraft.mockResolvedValue({
      status: 'success',
      data: firstDraft,
      issues: [],
    });

    const { rerender } = renderHook(
      ({ draft }) =>
        useClinicalDocumentDraftAutosave({
          draft,
          pendingSnapshot: serializeClinicalDocument(draft),
          canEdit: true,
          isActive: true,
          hospitalId: 'hhr',
          role: 'doctor_urgency',
          persistReason: 'autosave',
          user: {
            uid: 'u1',
            email: 'doctor@test.com',
            displayName: 'Doctor Test',
          },
          dispatch,
          draftRef,
          lastPersistedSnapshotRef,
        }),
      { initialProps: { draft: firstDraft } }
    );

    draftRef.current = secondDraft;

    await act(async () => {
      rerender({ draft: secondDraft });
      await Promise.resolve();
    });

    expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledTimes(1);
    expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        record: firstDraft,
      })
    );
  });

  it.each(['remote', 'locked', 'readonly', 'late-failure'])(
    'does not flush a stale draft on close after %s',
    async reason => {
      const draft = buildDraft('<p>Cambio local</p>');
      const failed = createDeferred<never>();
      const props = {
        draft,
        pendingSnapshot: serializeClinicalDocument(draft),
        canEdit: true,
        isActive: true,
        hasPendingRemoteUpdate: false,
        hospitalId: 'hhr',
        role: 'doctor_urgency',
        persistReason: 'autosave' as const,
        user: { uid: 'u1' },
        dispatch: vi.fn(),
        draftRef: { current: draft },
        lastPersistedSnapshotRef: { current: '' },
      };
      const view = renderHook(useClinicalDocumentDraftAutosave, { initialProps: props });
      const inFlight = reason === 'late-failure';
      if (inFlight) {
        executePersistClinicalDocumentEditorDraft.mockReturnValueOnce(failed.promise);
        await act(() => vi.advanceTimersByTimeAsync(900));
        expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledOnce();
      }
      view.rerender({
        ...props,
        canEdit: reason !== 'readonly',
        hasPendingRemoteUpdate: reason === 'remote' || inFlight,
        draft: reason === 'locked' ? { ...draft, isLocked: true } : draft,
      });
      if (inFlight)
        await act(async () => {
          failed.reject(new Error('network_down'));
        });
      window.dispatchEvent(new Event('pagehide'));
      view.unmount();
      expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledTimes(inFlight ? 1 : 0);
    }
  );

  it('retains a failed draft for manual or online retry and pauses autosave on pending remote update', async () => {
    const draft = buildDraft('<p>Borrador offline</p>');
    const dispatch = vi.fn();
    const draftRef = { current: draft };
    const lastPersistedSnapshotRef = { current: '' };

    executePersistClinicalDocumentEditorDraft
      .mockRejectedValueOnce(new Error('network_down'))
      .mockResolvedValueOnce({ status: 'success', data: draft, issues: [] });

    const { rerender } = renderHook(
      ({ hasPendingRemoteUpdate }) =>
        useClinicalDocumentDraftAutosave({
          draft,
          pendingSnapshot: serializeClinicalDocument(draft),
          hasPendingRemoteUpdate,
          canEdit: true,
          isActive: true,
          hospitalId: 'hhr',
          role: 'doctor_urgency',
          persistReason: 'autosave',
          user: { uid: 'u1', email: 'doctor@test.com', displayName: 'Doctor Test' },
          dispatch,
          draftRef,
          lastPersistedSnapshotRef,
        }),
      { initialProps: { hasPendingRemoteUpdate: true } }
    );

    // Remote conflict pauses automatic overwrite.
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(executePersistClinicalDocumentEditorDraft).not.toHaveBeenCalled();

    // Once resolved, autosave attempts, fails, and retries automatically on window online.
    rerender({ hasPendingRemoteUpdate: false });
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: 'AUTOSAVE_FAILED',
      message: 'network_down',
    });

    window.dispatchEvent(new Event('pagehide'));
    expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledTimes(2);
  });

  it('tracks autosave requests per document so switching documents never swallows a prior failure or leaks it onto the new document', async () => {
    const docA = { ...buildDraft('<p>Borrador A</p>'), id: 'doc-A', title: 'Epicrisis A' };
    const docB = { ...buildDraft('<p>Borrador B</p>'), id: 'doc-B', title: 'Evolución B' };
    const deferredA = createDeferred<{
      status: 'failed';
      data: null;
      issues: { kind: string; message: string }[];
    }>();
    const deferredB = createDeferred<{
      status: 'success';
      data: ClinicalDocumentRecord;
      issues: [];
    }>();
    executePersistClinicalDocumentEditorDraft
      .mockReturnValueOnce(deferredA.promise)
      .mockReturnValueOnce(deferredB.promise);

    const dispatch = vi.fn();
    const onBackgroundAutosaveError = vi.fn();
    const draftRef: { current: ClinicalDocumentRecord | null } = { current: docA };
    const lastPersistedSnapshotRef = { current: '' };

    const { rerender } = renderHook(
      ({ draft }) =>
        useClinicalDocumentDraftAutosave({
          draft,
          pendingSnapshot: serializeClinicalDocument(draft),
          canEdit: true,
          isActive: true,
          hospitalId: 'hhr',
          role: 'doctor_urgency',
          persistReason: 'autosave',
          user: { uid: 'u1', email: 'doctor@test.com', displayName: 'Doctor Test' },
          dispatch,
          draftRef,
          lastPersistedSnapshotRef,
          onBackgroundAutosaveError,
        }),
      { initialProps: { draft: docA } }
    );

    // Switch to docB within the 900 ms debounce: flushes docA immediately.
    draftRef.current = docB;
    rerender({ draft: docB });
    expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledTimes(1);

    // Trigger docB autosave while docA is still in flight.
    await act(() => vi.advanceTimersByTimeAsync(900));
    expect(executePersistClinicalDocumentEditorDraft).toHaveBeenCalledTimes(2);

    // Resolve docB first, then reject docA: docA failure must be recorded without painting AUTOSAVE_FAILED onto docB.
    await act(async () => {
      deferredB.resolve({ status: 'success', data: docB, issues: [] });
      await Promise.resolve();
      deferredA.resolve({
        status: 'failed',
        data: null,
        issues: [{ kind: 'unknown', message: 'error_doc_a' }],
      });
      await Promise.resolve();
    });

    expect(auditContextMocks.recordCriticalClinicalAction).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: 'doc-A', outcome: 'failed', issues: ['error_doc_a'] })
    );
    expect(onBackgroundAutosaveError).toHaveBeenCalledWith(
      'No se guardó «Epicrisis A»',
      'error_doc_a'
    );
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'AUTOSAVE_FAILED' }));
  });
});
