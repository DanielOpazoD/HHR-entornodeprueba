import React, { useEffect, useState } from 'react';
import { Bookmark, BookmarkInput } from '@/features/bookmarks/types/bookmarks';
import { Plus, Edit2 } from 'lucide-react';
import { BookmarkEditorModal } from './BookmarkEditorModal';
import { BookmarkManagerModal } from './BookmarkManagerModal';
import { BookmarkBarActionsMenu } from './BookmarkBarActionsMenu';
import clsx from 'clsx';
import {
  subscribeToBookmarks,
  addBookmark,
  updateBookmark,
  exportBookmarksToJson,
} from '@/features/bookmarks/services/bookmarkService';
import { useBookmarkBarPreferences } from '@/features/bookmarks/hooks/useBookmarkBarPreferences';
import { useBookmarkImport } from '@/features/bookmarks/hooks/useBookmarkImport';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

export const BookmarkBar: React.FC = () => {
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  useEffect(() => subscribeToBookmarks(setBookmarks), []);
  const [panel, setPanel] = useState<'menu' | 'manager' | 'new' | Bookmark>();
  const editingBookmark = typeof panel === 'object' ? panel : undefined;
  const close = () => setPanel(undefined);
  const {
    alignment,
    customOffset,
    alignmentClass,
    customPaddingStyle,
    setAlignmentPreference,
    setCustomOffsetPreference,
  } = useBookmarkBarPreferences();
  const { fileInputRef, handleFileChange, openFilePicker } = useBookmarkImport();

  const handleSave = async (input: BookmarkInput) => {
    if (editingBookmark) await updateBookmark(editingBookmark.id, input);
    else await addBookmark(input, bookmarks.length);
  };

  return (
    <div
      className="w-full bg-white/95 backdrop-blur-md border-b border-slate-100 sticky top-[var(--hhr-view-sticky-top)] print:hidden h-9 flex items-center px-4 overflow-visible group"
      style={{ transform: 'translateZ(0)', zIndex: LAYER_Z_INDEX.stickyContent }}
    >
      <div
        className={clsx(
          'flex items-center gap-1 overflow-x-auto no-scrollbar flex-1 py-1',
          alignmentClass
        )}
        style={customPaddingStyle}
      >
        {bookmarks.map(bookmark => {
          const safeHref = /^https?:\/\/.+/i.test(bookmark.url) ? bookmark.url : undefined;
          return (
            <div key={bookmark.id} className="relative group/item shrink-0">
              <a
                href={safeHref}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 px-2 py-1 rounded-md hover:bg-slate-50 transition-all text-slate-600 text-[11px] font-medium border border-transparent hover:border-slate-100"
                title={bookmark.notes || bookmark.url}
              >
                <span className="text-sm leading-none">{bookmark.icon || '🔗'}</span>
                <span className="truncate max-w-[120px]">{bookmark.name}</span>
              </a>

              {/* Inline controls on hover */}
              <div className="absolute top-0 right-0 opacity-0 group-hover/item:opacity-100 transition-opacity flex">
                <button
                  aria-label={`Editar marcador ${bookmark.name}`}
                  onClick={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    setPanel(bookmark);
                  }}
                  className="p-0.5 text-slate-300 hover:text-medical-600 bg-white border border-slate-100 rounded-full -mt-1 -mr-1 shadow-sm"
                >
                  <Edit2 size={8} aria-hidden="true" />
                </button>
              </div>
            </div>
          );
        })}

        {bookmarks.length === 0 && <div className="w-4" />}
      </div>

      <div className="flex items-center gap-0.5 pl-4 border-l border-slate-100 ml-2">
        <button
          onClick={e => {
            e.stopPropagation();
            setPanel('new');
          }}
          className="p-1 text-slate-400 hover:text-medical-600 hover:bg-slate-50 rounded transition-all"
          title="Agregar"
        >
          <Plus size={14} />
        </button>

        <BookmarkBarActionsMenu
          bookmarksCount={bookmarks.length}
          alignment={alignment}
          customOffset={customOffset}
          isOpen={panel === 'menu'}
          onToggle={() => setPanel(panel === 'menu' ? undefined : 'menu')}
          onClose={close}
          onOpenManager={() => setPanel('manager')}
          onImport={openFilePicker}
          onExport={() => {
            void exportBookmarksToJson();
            close();
          }}
          onAlignmentChange={setAlignmentPreference}
          onCustomOffsetChange={setCustomOffsetPreference}
        />
      </div>

      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileChange}
        accept=".json"
        className="hidden"
      />

      {(panel === 'new' || editingBookmark) && (
        <BookmarkEditorModal
          isOpen
          onClose={close}
          onSave={handleSave}
          initialData={editingBookmark}
        />
      )}
      {panel === 'manager' && (
        <BookmarkManagerModal isOpen onClose={close} bookmarks={bookmarks} onEdit={setPanel} />
      )}
    </div>
  );
};
