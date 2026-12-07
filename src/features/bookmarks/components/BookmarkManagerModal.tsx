import React, { useState } from 'react';
import { Bookmark } from '@/features/bookmarks/types/bookmarks';
import { BaseModal } from '@/components/shared/BaseModal';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { ChevronUp, ChevronDown, Trash2, Edit2, GripVertical, Save } from 'lucide-react';
import { useBookmarkManagerActions } from '@/features/bookmarks/hooks/useBookmarkManagerActions';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { useOptionalUI } from '@/context/UIContext';
import { bookmarkLogger } from '@/features/bookmarks/services/bookmarkLoggers';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';

interface BookmarkManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  bookmarks: Bookmark[];
  onEdit: (bookmark: Bookmark) => void;
}

export const BookmarkManagerModal: React.FC<BookmarkManagerModalProps> = ({
  isOpen,
  onClose,
  bookmarks: initialBookmarks,
  onEdit,
}) => {
  const ui = useOptionalUI();
  const { saveBookmarkOrder, removeBookmark } = useBookmarkManagerActions();
  const [localBookmarks, setLocalBookmarks] = useState<Bookmark[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [hasChanges, setHasChanges] = useState(false);

  if (useChangedOnRender([isOpen, initialBookmarks]) && isOpen) {
    setLocalBookmarks([...initialBookmarks]);
    setHasChanges(false);
  }

  const handleMove = (index: number, direction: 'up' | 'down') => {
    const newBookmarks = [...localBookmarks];
    const newIndex = direction === 'up' ? index - 1 : index + 1;

    if (newIndex < 0 || newIndex >= newBookmarks.length) return;

    const current = newBookmarks[index];
    const target = newBookmarks[newIndex];
    if (!current || !target) return;

    newBookmarks[index] = target;
    newBookmarks[newIndex] = current;

    setLocalBookmarks(newBookmarks);
    setHasChanges(true);
  };

  const handleSaveOrder = async () => {
    setIsSaving(true);
    try {
      await saveBookmarkOrder(localBookmarks);
      setHasChanges(false);
      onClose();
    } catch (error) {
      bookmarkLogger.error('Error saving bookmark order', error);
      if (ui) {
        ui.error('Error al guardar el orden');
      } else {
        defaultBrowserWindowRuntime.alert('Error al guardar el orden');
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    const confirmed = ui
      ? await ui.confirm({
          title: 'Eliminar marcador',
          message: '¿Eliminar este marcador?',
          confirmText: 'Eliminar',
          cancelText: 'Cancelar',
          variant: 'danger',
        })
      : defaultBrowserWindowRuntime.confirm('¿Eliminar este marcador?');
    if (confirmed) {
      await removeBookmark(id);
    }
  };

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={onClose}
      title="Gestionar Marcadores"
      icon={<GripVertical size={16} />}
      headerIconColor="text-slate-500"
      variant="white"
      size="md"
      className="!rounded-xl"
    >
      <div className="space-y-4">
        <div className="bg-slate-50 border border-slate-100 rounded-lg overflow-hidden">
          <table className="w-full table-fixed text-xs">
            <thead>
              <tr className="bg-white border-b border-slate-100 text-xs font-semibold text-slate-500">
                <th className="px-2 py-2 text-left w-14">Orden</th>
                <th className="px-2 py-2 text-left">Nombre / URL</th>
                <th className="px-2 py-2 text-right w-20">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {localBookmarks.map((bookmark, index) => (
                <tr
                  key={bookmark.id}
                  className="hover:bg-white bg-slate-50/50 transition-colors group"
                >
                  <td className="px-2 py-2">
                    <div className="flex flex-col gap-0.5">
                      <button
                        aria-label={`Subir marcador ${bookmark.name}`}
                        disabled={index === 0}
                        onClick={e => {
                          e.stopPropagation();
                          handleMove(index, 'up');
                        }}
                        className="p-0.5 hover:bg-slate-100 rounded disabled:opacity-20 text-slate-400"
                      >
                        <ChevronUp size={12} aria-hidden="true" />
                      </button>
                      <button
                        aria-label={`Bajar marcador ${bookmark.name}`}
                        disabled={index === localBookmarks.length - 1}
                        onClick={e => {
                          e.stopPropagation();
                          handleMove(index, 'down');
                        }}
                        className="p-0.5 hover:bg-slate-100 rounded disabled:opacity-20 text-slate-400"
                      >
                        <ChevronDown size={12} aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                  <td className="px-2 py-2">
                    <div className="flex items-center gap-2">
                      <span className="text-base">{bookmark.icon}</span>
                      <div className="flex flex-col min-w-0">
                        <span className="font-bold text-slate-700 truncate">{bookmark.name}</span>
                        <span className="text-slate-400 truncate text-xs">{bookmark.url}</span>
                      </div>
                    </div>
                  </td>
                  <td className="px-2 py-2 text-right">
                    <div className="flex items-center justify-end gap-1 opacity-40 group-hover:opacity-100 transition-opacity">
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          onEdit(bookmark);
                        }}
                        className={buttonClassName(
                          'ghost',
                          'xs',
                          'min-h-0 p-1.5 text-slate-500 hover:text-sky-700'
                        )}
                        title="Editar"
                      >
                        <Edit2 size={12} />
                      </button>
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          handleDelete(bookmark.id);
                        }}
                        className={buttonClassName(
                          'ghost',
                          'xs',
                          'min-h-0 p-1.5 text-slate-500 hover:text-red-700'
                        )}
                        title="Eliminar"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {localBookmarks.length === 0 && (
          <div className="py-8 text-center text-slate-400 text-xs italic">
            No hay marcadores guardados
          </div>
        )}

        <div className="pt-2 flex gap-3">
          <button
            type="button"
            onClick={onClose}
            className={buttonClassName('secondary', 'sm', 'flex-1')}
          >
            {hasChanges ? 'Descartar Cambios' : 'Cerrar'}
          </button>
          {hasChanges && (
            <button
              type="button"
              onClick={handleSaveOrder}
              disabled={isSaving}
              className={buttonClassName('primary', 'sm', 'flex-1')}
            >
              {isSaving ? (
                'Guardando...'
              ) : (
                <>
                  <Save size={12} />
                  Guardar Orden
                </>
              )}
            </button>
          )}
        </div>
      </div>
    </BaseModal>
  );
};
