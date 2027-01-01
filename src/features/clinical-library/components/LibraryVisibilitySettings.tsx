/**
 * Panel compacto de administración para mostrar u ocultar cualquier documento,
 * herramienta documental, calculadora UCI o score clínico para todo el hospital.
 *
 * - Marcado = visible; desmarcado = oculto globalmente.
 * - Un solo guardado transaccional con detección de conflicto concurrente que
 *   conserva la selección local del administrador.
 */

import React, { useMemo, useState } from 'react';
import { Pencil, Plus, ChevronLeft, RotateCcw, Settings, X } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import {
  PANEL_HEADER_CLASS,
  PANEL_ICON_CLASS,
  PANEL_TITLE_CLASS,
} from '@/components/ui/base/panelStyles';
import type { LibraryDocumentEntry } from '../domain/libraryCatalogTypes';
import type { LibraryDocumentCatalog } from '../hooks/useLibraryDocuments';
import { LibraryDocumentEditor, type DismissEditor } from './LibraryDocumentEditor';
import { CLINICAL_LIBRARY_ENTRIES, isIcuEntry } from '../domain/libraryCatalog';
import {
  CLINICAL_SCORE_IDS,
  CLINICAL_SCORE_LABELS,
  normalizeHiddenEntryIds,
  normalizeHiddenScoreIds,
  type ClinicalLibraryVisibility,
  type ClinicalLibraryVisibilitySnapshot,
  type ClinicalScoreId,
} from '../domain/libraryVisibility';
import { ClinicalLibraryVisibilityConflictError } from '../services/libraryVisibilityService';

interface LibraryVisibilitySettingsProps {
  editorRef: React.Ref<DismissEditor>;
  catalog?: LibraryDocumentCatalog;
  snapshot: ClinicalLibraryVisibilitySnapshot;
  isOnline: boolean;
  isMalformed: boolean;
  isLoading: boolean;
  onBack: () => void;
  onClose: () => void;
  onSave: (
    next: ClinicalLibraryVisibility,
    expectedRevision: number
  ) => Promise<ClinicalLibraryVisibilitySnapshot>;
}

const DOCUMENT_TOOL_ENTRIES = CLINICAL_LIBRARY_ENTRIES.filter(
  entry => entry.kind === 'tool' && !isIcuEntry(entry)
);
const ICU_TOOL_ENTRIES = CLINICAL_LIBRARY_ENTRIES.filter(entry => isIcuEntry(entry));

const sameList = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((item, index) => item === right[index]);

interface CheckboxSectionProps {
  title: string;
  items: ReadonlyArray<{ id: string; label: string }>;
  onEdit?: (id: string) => void;
  editDisabled?: boolean;
  hiddenSet: ReadonlySet<string>;
  disabled: boolean;
  onToggle: (id: string) => void;
}

const VisibilityCheckboxSection: React.FC<CheckboxSectionProps> = ({
  title,
  items,
  onEdit,
  editDisabled,
  hiddenSet,
  disabled,
  onToggle,
}) => (
  <section className="space-y-1">
    <h4 className="border-b border-slate-200 px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
      {title}
    </h4>
    <ul className="space-y-0.5">
      {items.map(item => {
        const visible = !hiddenSet.has(item.id);
        return (
          <li key={item.id} className="flex items-center">
            <label
              className={`flex min-h-9 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-1.5 text-[13px] transition-colors ${
                disabled
                  ? 'cursor-not-allowed text-slate-400'
                  : 'cursor-pointer text-slate-800 hover:bg-white'
              }`}
            >
              <input
                type="checkbox"
                checked={visible}
                disabled={disabled}
                onChange={() => onToggle(item.id)}
                className="size-4 shrink-0 rounded accent-medical-600"
              />
              <span
                className={
                  visible ? 'min-w-0 flex-1' : 'min-w-0 flex-1 text-slate-400 line-through'
                }
              >
                <span id={`label-${item.id}`} className="break-words">
                  {item.label}
                </span>
              </span>
            </label>
            {onEdit && (
              <button
                type="button"
                disabled={editDisabled}
                onClick={() => onEdit(item.id)}
                aria-label="Editar documento"
                aria-describedby={`label-${item.id}`}
                title="Editar o eliminar"
                className={buttonClassName('ghost', 'icon')}
              >
                <Pencil size={14} aria-hidden="true" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  </section>
);

export const LibraryVisibilitySettings: React.FC<LibraryVisibilitySettingsProps> = ({
  snapshot,
  editorRef,
  catalog,
  isOnline,
  isMalformed,
  isLoading,
  onBack,
  onClose,
  onSave,
}) => {
  const [editing, setEditing] = useState<LibraryDocumentEntry | 'new'>();
  const documents = (catalog?.entries ?? CLINICAL_LIBRARY_ENTRIES).filter(
    entry => entry.kind === 'document'
  );
  const [baseRevision, setBaseRevision] = useState(snapshot.revision);
  const [draftHiddenEntries, setDraftHiddenEntries] = useState<string[]>(() => [
    ...snapshot.hiddenEntryIds,
  ]);
  const [draftHiddenScores, setDraftHiddenScores] = useState<ClinicalScoreId[]>(() => [
    ...snapshot.hiddenScoreIds,
  ]);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hasConflict, setHasConflict] = useState(false);

  const hiddenEntrySet = useMemo(() => new Set(draftHiddenEntries), [draftHiddenEntries]);
  const hiddenScoreSet = useMemo(() => new Set(draftHiddenScores), [draftHiddenScores]);
  const remoteChanged = snapshot.revision !== baseRevision;
  const normalizedEntries = useMemo(
    () => normalizeHiddenEntryIds(draftHiddenEntries),
    [draftHiddenEntries]
  );
  const normalizedScores = useMemo(
    () => normalizeHiddenScoreIds(draftHiddenScores),
    [draftHiddenScores]
  );
  const hasChanges =
    !sameList(normalizedEntries, snapshot.hiddenEntryIds) ||
    !sameList(normalizedScores, snapshot.hiddenScoreIds);
  const totalHidden =
    normalizedEntries.length +
    normalizedScores.length +
    documents.filter(entry => entry.uploaded?.hidden).length;
  const controlsDisabled = !isOnline || isMalformed || isLoading || saving;

  const editDisabled =
    controlsDisabled || hasChanges || !catalog?.ready || remoteChanged || hasConflict;
  const toggleEntry = (id: string) => {
    setErrorMessage(null);
    setDraftHiddenEntries(prev =>
      prev.includes(id) ? prev.filter(item => item !== id) : normalizeHiddenEntryIds([...prev, id])
    );
  };

  const toggleScore = (id: string) => {
    const scoreId = id as ClinicalScoreId;
    setErrorMessage(null);
    setDraftHiddenScores(prev =>
      prev.includes(scoreId)
        ? prev.filter(item => item !== scoreId)
        : normalizeHiddenScoreIds([...prev, scoreId])
    );
  };

  const showAll = () => {
    setErrorMessage(null);
    setDraftHiddenEntries([]);
    setDraftHiddenScores([]);
  };

  const reloadLatest = () => {
    setBaseRevision(snapshot.revision);
    setDraftHiddenEntries([...snapshot.hiddenEntryIds]);
    setDraftHiddenScores([...snapshot.hiddenScoreIds]);
    setHasConflict(false);
    setErrorMessage(null);
  };

  const submitSave = async (expectedRevision: number) => {
    if (controlsDisabled) return;
    setSaving(true);
    setErrorMessage(null);
    try {
      const saved = await onSave(
        {
          hiddenEntryIds: normalizedEntries,
          hiddenScoreIds: normalizedScores,
        },
        expectedRevision
      );
      setBaseRevision(saved.revision);
      setHasConflict(false);
      onBack();
    } catch (error) {
      if (error instanceof ClinicalLibraryVisibilityConflictError) {
        setHasConflict(true);
        setErrorMessage(null);
      } else {
        setErrorMessage(
          error instanceof Error ? error.message : 'No se pudo guardar la visibilidad del hospital.'
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const scoreItems = useMemo(
    () =>
      CLINICAL_SCORE_IDS.map(id => ({
        id,
        label: CLINICAL_SCORE_LABELS[id],
      })),
    []
  );

  return (
    <section
      aria-label={catalog ? 'Documentos y visibilidad' : 'Visibilidad del hospital'}
      data-testid="clinical-library-visibility-settings"
      className="flex min-h-full flex-col"
    >
      <header className={PANEL_HEADER_CLASS}>
        <button
          type="button"
          onClick={onBack}
          aria-label="Volver al listado"
          title="Volver (Esc)"
          className={buttonClassName('ghost', 'icon', 'shrink-0')}
        >
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <span aria-hidden="true" className={`${PANEL_ICON_CLASS} text-medical-700`}>
          <Settings size={16} />
        </span>
        <h3 className={PANEL_TITLE_CLASS}>
          {catalog ? 'Documentos y visibilidad' : 'Visibilidad del hospital'}
        </h3>
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar panel"
          title="Cerrar"
          className={buttonClassName('ghost', 'icon', 'shrink-0')}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      {editing && catalog ? (
        <div className="mt-2">
          <LibraryDocumentEditor
            ref={editorRef}
            catalog={catalog}
            entry={editing === 'new' ? undefined : editing}
            onDone={() => setEditing(undefined)}
          />
        </div>
      ) : (
        <>
          <div className="mt-2.5 flex items-center justify-between gap-2 px-1">
            <p className="text-xs text-slate-500">
              Aplica a todos los usuarios del hospital.{' '}
              <span className="font-medium text-slate-700">
                {totalHidden === 0
                  ? 'Todo visible'
                  : totalHidden === 1
                    ? '1 elemento oculto'
                    : `${totalHidden} elementos ocultos`}
              </span>
            </p>
            <button
              type="button"
              disabled={
                controlsDisabled || normalizedEntries.length + normalizedScores.length === 0
              }
              onClick={showAll}
              className={buttonClassName('ghost', 'xs', 'shrink-0')}
            >
              <RotateCcw size={12} aria-hidden="true" />
              {documents.some(entry => entry.uploaded?.hidden)
                ? 'Mostrar originales y herramientas'
                : 'Mostrar todo'}
            </button>
          </div>

          {!isOnline && (
            <p
              role="status"
              className="mt-2 rounded-md border border-amber-200 bg-amber-50/80 px-2.5 py-2 text-xs text-amber-900"
            >
              Sin conexión · la visibilidad del hospital solo puede modificarse con internet.
            </p>
          )}
          {isMalformed && (
            <p
              role="alert"
              className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-800"
            >
              La configuración remota tiene un formato inválido; el guardado está bloqueado por
              seguridad.
            </p>
          )}
          {isLoading && isOnline && !isMalformed && (
            <p role="status" className="mt-2 text-xs text-slate-500">
              Cargando configuración actual del hospital…
            </p>
          )}
          {(hasConflict || remoteChanged) && (
            <div
              role="alert"
              data-testid="visibility-settings-conflict"
              className="mt-2 space-y-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-xs text-amber-950"
            >
              <p>
                {remoteChanged
                  ? `Otro administrador actualizó esta configuración (rev. ${snapshot.revision}). Tu selección actual se conservó.`
                  : 'La configuración cambió en otra sesión antes de guardar. Tu selección se conservó mientras llega la última versión.'}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!remoteChanged}
                  onClick={reloadLatest}
                  className={buttonClassName('outline', 'xs')}
                >
                  Recargar cambios actuales
                </button>
                <button
                  type="button"
                  disabled={controlsDisabled || !remoteChanged}
                  onClick={() => void submitSave(snapshot.revision)}
                  className={buttonClassName('primary', 'xs')}
                >
                  Guardar mi selección igualmente
                </button>
              </div>
            </div>
          )}
          {errorMessage && (
            <p
              role="alert"
              data-testid="visibility-settings-error"
              className="mt-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-2 text-xs text-rose-800"
            >
              {errorMessage}
            </p>
          )}

          <div className="mt-3 flex-1 space-y-4 pb-4">
            <div className="flex items-center justify-between gap-2">
              {catalog && (
                <button
                  type="button"
                  disabled={editDisabled}
                  onClick={() => setEditing('new')}
                  className={buttonClassName('outline', 'sm')}
                >
                  <Plus size={14} aria-hidden="true" /> Nuevo documento
                </button>
              )}
              {catalog && hasChanges && (
                <p className="text-xs text-slate-600">Guarda la visibilidad antes de editar.</p>
              )}
              {catalog?.error && (
                <p role="alert" className="text-xs text-rose-800">
                  {catalog.error}
                </p>
              )}
            </div>
            <VisibilityCheckboxSection
              title="Documentos"
              editDisabled={editDisabled}
              onEdit={
                catalog ? id => setEditing(documents.find(entry => entry.id === id)) : undefined
              }
              items={documents
                .filter(entry => !entry.uploaded)
                .map(entry => ({ id: entry.id, label: entry.title }))}
              hiddenSet={hiddenEntrySet}
              disabled={controlsDisabled}
              onToggle={toggleEntry}
            />
            {documents.some(entry => entry.uploaded) && (
              <section>
                <h4 className="border-b border-slate-200 px-2 pb-1 text-[11px] font-semibold uppercase text-slate-500">
                  Documentos subidos
                </h4>
                {documents
                  .filter(entry => entry.uploaded)
                  .map(entry => (
                    <button
                      key={entry.id}
                      type="button"
                      disabled={editDisabled}
                      aria-label={`Editar ${entry.title}`}
                      onClick={() => setEditing(entry)}
                      className="flex min-h-9 w-full items-center gap-2 px-2 text-left text-[13px] text-slate-800 hover:bg-white"
                    >
                      <span className="min-w-0 flex-1 break-words">{entry.title}</span>
                      {entry.uploaded?.hidden && (
                        <span className="text-xs text-slate-500">Oculto</span>
                      )}
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                  ))}
              </section>
            )}
            <VisibilityCheckboxSection
              title="Herramientas documentales"
              items={DOCUMENT_TOOL_ENTRIES.map(entry => ({ id: entry.id, label: entry.title }))}
              hiddenSet={hiddenEntrySet}
              disabled={controlsDisabled}
              onToggle={toggleEntry}
            />
            <VisibilityCheckboxSection
              title="Calculadoras y apoyo UCI"
              items={ICU_TOOL_ENTRIES.map(entry => ({ id: entry.id, label: entry.title }))}
              hiddenSet={hiddenEntrySet}
              disabled={controlsDisabled}
              onToggle={toggleEntry}
            />
            <VisibilityCheckboxSection
              title="Scores clínicos"
              items={scoreItems}
              hiddenSet={hiddenScoreSet}
              disabled={controlsDisabled}
              onToggle={toggleScore}
            />
          </div>

          <footer className="sticky bottom-0 -mx-3 flex items-center justify-end gap-2 border-t border-slate-200 bg-white/95 px-3 py-2.5 backdrop-blur-sm">
            <button
              type="button"
              onClick={onBack}
              disabled={saving}
              className={buttonClassName('outline', 'sm')}
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={controlsDisabled || !hasChanges || remoteChanged || hasConflict}
              onClick={() => void submitSave(baseRevision)}
              className={buttonClassName('primary', 'sm')}
            >
              {saving ? 'Guardando…' : 'Guardar'}
            </button>
          </footer>
        </>
      )}
    </section>
  );
};
