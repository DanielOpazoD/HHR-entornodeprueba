import { useEffect, useMemo, useState } from 'react';
import { guardAuthoringSession } from '@/services/session/authoringSession';
import {
  catalogDocuments,
  EMPTY_DOCUMENTS,
  type LibraryDocuments,
  type UploadedDocument,
} from '../domain/libraryDocuments';
import {
  documentCache,
  readUploadedDocument,
  saveDocument,
  subscribeDocuments,
  type DocumentChange,
} from '../services/libraryDocumentsService';
import { canReadClinicalLibraryVisibility } from '../services/libraryVisibilityService';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { canPrintInline, printLibraryDocument } from '../services/libraryDocumentActions';
import type { UseLibraryVisibilityResult } from './useLibraryVisibility';

interface CatalogState {
  scope: string;
  data: LibraryDocuments;
  ready: boolean;
  error?: string;
}

export const useLibraryDocuments = (
  { actor, hospitalId, scopeKey, isOnline }: UseLibraryVisibilityResult,
  enabled: boolean
) => {
  const cached = useMemo(
    () =>
      enabled && canReadClinicalLibraryVisibility(actor)
        ? documentCache(hospitalId).getSnapshot()
        : EMPTY_DOCUMENTS,
    [actor, enabled, hospitalId]
  );
  const [state, setState] = useState<CatalogState>();
  const current = state?.scope === scopeKey ? state : undefined;
  const data = current?.data ?? cached;
  const entries = useMemo(() => catalogDocuments(data), [data]);
  const removedIds = useMemo(
    () => data.items.filter(item => 'removed' in item).map(item => item.id),
    [data]
  );
  const titles = useMemo(
    () =>
      new Map(
        data.items.flatMap(item =>
          'title' in item && !('group' in item) ? [[item.id, item.title] as const] : []
        )
      ),
    [data]
  );
  useEffect(() => {
    if (!enabled) return;
    const fail = () =>
      setState(previous => ({
        scope: scopeKey,
        data: previous?.scope === scopeKey ? previous.data : cached,
        ready: false,
        error: 'No se pudo actualizar el catálogo de documentos.',
      }));
    return subscribeDocuments(
      hospitalId,
      actor,
      (next, confirmed) => {
        setState(previous => {
          if (previous?.scope === scopeKey && previous.data.revision > next.revision)
            return previous;
          return { scope: scopeKey, data: next, ready: confirmed };
        });
      },
      fail
    );
  }, [actor, cached, enabled, hospitalId, scopeKey]);

  const save = async (revision: number, change: DocumentChange) => {
    const next = await saveDocument(hospitalId, actor, revision, change);
    setState(previous =>
      previous?.scope === scopeKey && previous.data.revision > next.revision
        ? previous
        : { scope: scopeKey, data: next, ready: true }
    );
  };

  const open = async (item: UploadedDocument) => {
    const session = guardAuthoringSession();
    let viewer: Window | null = null;
    try {
      if (item.format === 'pdf' && !canPrintInline(navigator)) {
        // Safari requires an active user gesture before the asynchronous file read.
        viewer = defaultBrowserWindowRuntime.open('about:blank', '_blank');
        if (!viewer) throw new Error('popup');
        viewer.opener = null;
        viewer.document.title = 'Preparando PDF…';
      }
      const file = await readUploadedDocument(hospitalId, actor, item);
      session.check();
      const url = URL.createObjectURL(file);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      if (viewer) {
        if (!viewer.closed) viewer.location.replace(url);
      } else if (item.format === 'pdf') {
        printLibraryDocument(url);
      } else {
        const link = document.createElement('a');
        link.href = url;
        link.download = item.title + '.docx';
        link.click();
      }
    } catch (cause) {
      viewer?.close();
      if (session.isCurrent()) {
        setState(previous =>
          previous?.scope === scopeKey
            ? {
                ...previous,
                error:
                  cause instanceof Error && cause.message === 'popup'
                    ? 'Permite las ventanas emergentes para abrir el PDF y vuelve a intentarlo.'
                    : 'No se pudo abrir el archivo. Verifica tu conexión y vuelve a intentarlo.',
              }
            : previous
        );
      }
    }
  };

  return {
    entries,
    removedIds,
    titles,
    revision: data.revision,
    ready: Boolean(current?.ready && isOnline),
    error: current?.error,
    save,
    open,
  };
};

export type LibraryDocumentCatalog = ReturnType<typeof useLibraryDocuments>;
