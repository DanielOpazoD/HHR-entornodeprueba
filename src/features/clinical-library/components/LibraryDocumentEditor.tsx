import { useImperativeHandle, useState, type Ref } from 'react';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import type { LibraryDocumentEntry } from '../domain/libraryCatalogTypes';
import { MAX_TITLE_LENGTH, validTitle } from '../domain/libraryDocuments';
import { LIBRARY_DOCUMENT_GROUPS, type LibraryDocumentGroupId } from '../domain/libraryGroups';
import type { LibraryDocumentCatalog } from '../hooks/useLibraryDocuments';
import type { DocumentChange } from '../services/libraryDocumentsService';

export type DismissEditor = (exit?: () => void) => void;

interface Props {
  ref: Ref<DismissEditor>;
  catalog: LibraryDocumentCatalog;
  entry?: LibraryDocumentEntry;
  onDone: () => void;
}

export const LibraryDocumentEditor = ({ catalog, entry, onDone, ref }: Props) => {
  const [revision] = useState(catalog.revision);
  const [title, setTitle] = useState(entry?.title ?? '');
  const [file, setFile] = useState<File>();
  const [group, setGroup] = useState<LibraryDocumentGroupId>('exams');
  const [hidden, setHidden] = useState(entry?.uploaded?.hidden ?? false);
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const stale = revision !== catalog.revision;
  const disabled = !catalog.ready || stale || saving;

  const cancel: DismissEditor = (exit = onDone) => {
    if (saving) return;
    if (deleting) {
      setDeleting(false);
      return;
    }
    const changed =
      file ||
      title !== (entry?.title ?? '') ||
      hidden !== (entry?.uploaded?.hidden ?? false) ||
      group !== 'exams';
    if (!changed || defaultBrowserWindowRuntime.confirm('¿Descartar los cambios del documento?')) {
      exit();
    }
  };
  useImperativeHandle(ref, () => cancel);

  const submit = async (change: DocumentChange) => {
    if (disabled) return;
    setError('');
    setSaving(true);
    try {
      await catalog.save(revision, change);
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'No se pudo guardar el documento.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="space-y-3 rounded-lg border border-slate-200 bg-white p-3 text-[13px] text-slate-800"
      onSubmit={event => {
        event.preventDefault();
        if (deleting) return;
        if (entry) void submit({ operation: 'edit', id: entry.id, title: title.trim(), hidden });
        else if (file) void submit({ operation: 'add', file, group, title: title.trim() });
      }}
    >
      <h4 className="font-semibold">{entry ? 'Editar documento' : 'Nuevo documento'}</h4>
      {deleting && entry ? (
        <p role="alert" className="break-words text-rose-800">
          ¿Eliminar definitivamente «{entry.title}» para todo el hospital?{' '}
          {entry.uploaded
            ? 'Se borrará el archivo y su registro.'
            : 'Se retirará del catálogo. La plantilla original seguirá incluida en la aplicación.'}
        </p>
      ) : (
        <fieldset disabled={disabled} className="space-y-2">
          {!entry && (
            <label className="block">
              Plantilla sin datos de pacientes · PDF o Word (.docx), hasta 5 MB
              <input
                type="file"
                required
                accept=".pdf,.docx"
                className="hhr-field mt-1"
                onChange={event => {
                  const selected = event.target.files?.[0];
                  setFile(selected);
                  if (selected && !title.trim())
                    setTitle(selected.name.replace(/\.[^.]+$/, '').slice(0, MAX_TITLE_LENGTH));
                }}
              />
            </label>
          )}
          <label className="block">
            Título para todo el hospital
            <input
              className="hhr-field mt-1"
              autoFocus={Boolean(entry)}
              required
              maxLength={MAX_TITLE_LENGTH}
              value={title}
              onChange={event => setTitle(event.target.value)}
            />
          </label>
          {!entry && (
            <label className="block">
              Categoría
              <select
                className="hhr-field mt-1"
                value={group}
                onChange={event => setGroup(event.target.value as LibraryDocumentGroupId)}
              >
                {LIBRARY_DOCUMENT_GROUPS.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.heading}
                  </option>
                ))}
              </select>
            </label>
          )}
          {entry?.uploaded && (
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={!hidden}
                onChange={event => setHidden(!event.target.checked)}
              />
              Visible para todo el hospital
            </label>
          )}
        </fieldset>
      )}
      {(stale || error || !catalog.ready) && (
        <p role="alert" className="text-rose-800">
          {stale
            ? 'El catálogo cambió. Vuelve a abrir el documento para revisar la versión actual.'
            : error || 'Se necesita conexión para modificar el catálogo.'}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {entry && !deleting && (
          <button
            disabled={disabled}
            type="button"
            onClick={() => setDeleting(true)}
            className={buttonClassName('ghost', 'sm', 'mr-auto text-rose-700')}
          >
            Eliminar…
          </button>
        )}
        <button
          type="button"
          disabled={saving}
          className={buttonClassName('outline', 'sm')}
          onClick={() => cancel()}
        >
          Cancelar
        </button>
        {deleting && entry ? (
          <button
            type="button"
            disabled={disabled}
            className={buttonClassName('danger', 'sm')}
            onClick={() => void submit({ operation: 'delete', id: entry.id })}
          >
            {saving ? 'Eliminando…' : 'Eliminar definitivamente'}
          </button>
        ) : (
          <button
            type="submit"
            disabled={disabled || !validTitle(title) || (!entry && !file)}
            className={buttonClassName('primary', 'sm')}
          >
            {saving ? 'Guardando…' : entry ? 'Guardar documento' : 'Agregar documento'}
          </button>
        )}
      </div>
    </form>
  );
};
