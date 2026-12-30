import React from 'react';
import { ChevronRight, Star } from 'lucide-react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import type {
  LibraryDocumentEntry,
  LibraryEntry,
  LibraryToolEntry,
  LibraryToolId,
} from '../domain/libraryCatalogTypes';
import type { LibraryDisplaySection } from '../domain/libraryGroups';
import { LibraryDocumentCard } from './LibraryDocumentCard';
import { TOOL_REGISTRY } from './toolRegistry';

const LibraryToolRow: React.FC<{
  entry: LibraryToolEntry;
  onOpen: (id: LibraryToolId) => void;
  isFavorite?: boolean;
  onToggleFavorite?: (entryId: string) => void;
}> = ({ entry, onOpen, isFavorite = false, onToggleFavorite }) => (
  <li className="flex min-h-11 items-center gap-1 rounded-md transition-colors hover:bg-slate-50 focus-within:bg-slate-50">
    <button
      type="button"
      data-testid={`library-tool-${entry.id}`}
      onClick={() => onOpen(entry.id)}
      className="group flex min-h-11 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-medical-500"
    >
      <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-medical-50 text-medical-700 [&>svg]:size-4">
        {TOOL_REGISTRY[entry.id].icon}
      </span>
      <span className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-slate-800 group-hover:text-medical-800">
        {entry.title}
      </span>
      <ChevronRight
        size={16}
        className="shrink-0 text-slate-300 transition-colors group-hover:text-medical-600"
        aria-hidden="true"
      />
    </button>
    {onToggleFavorite && (
      <button
        type="button"
        onClick={() => onToggleFavorite(entry.id)}
        aria-pressed={isFavorite}
        aria-label={
          isFavorite ? `Quitar de favoritos: ${entry.title}` : `Agregar a favoritos: ${entry.title}`
        }
        title={isFavorite ? 'Quitar de favoritos' : 'Agregar a favoritos'}
        data-testid={`library-favorite-${entry.id}`}
        className={buttonClassName(
          'ghost',
          'icon',
          isFavorite
            ? 'mr-1 shrink-0 text-amber-500 hover:text-amber-600'
            : 'mr-1 shrink-0 text-slate-300 hover:text-amber-500'
        )}
      >
        <Star size={15} aria-hidden="true" className={isFavorite ? 'fill-amber-400' : undefined} />
      </button>
    )}
  </li>
);

interface LibraryEntryListProps {
  entries: ReadonlyArray<LibraryEntry>;
  sections?: ReadonlyArray<LibraryDisplaySection>;
  query: string;
  flat?: boolean;
  emptyMessage?: string;
  favoriteIds?: ReadonlySet<string>;
  onToggleFavorite?: (entryId: string) => void;
  onOpenTool: (id: LibraryToolId) => void;
  onPrintDocument: (entry: LibraryDocumentEntry) => void;
  onFillDocument?: (entry: LibraryDocumentEntry) => void;
}

export const LibraryEntryList: React.FC<LibraryEntryListProps> = ({
  entries,
  sections,
  query,
  flat = false,
  emptyMessage = 'No hay documentos disponibles.',
  favoriteIds,
  onToggleFavorite,
  onOpenTool,
  onPrintDocument,
  onFillDocument,
}) => {
  const trimmedQuery = query.trim();
  const renderEntry = (entry: LibraryEntry) =>
    entry.kind === 'tool' ? (
      <LibraryToolRow
        key={entry.id}
        entry={entry}
        onOpen={onOpenTool}
        isFavorite={favoriteIds?.has(entry.id) ?? false}
        onToggleFavorite={onToggleFavorite}
      />
    ) : (
      <LibraryDocumentCard
        key={entry.id}
        entry={entry}
        onPrint={onPrintDocument}
        onFill={onFillDocument}
        isFavorite={favoriteIds?.has(entry.id) ?? false}
        onToggleFavorite={onToggleFavorite}
      />
    );

  if (flat) {
    if (entries.length === 0) {
      return (
        <p className="rounded-lg border border-dashed border-slate-200 bg-white px-4 py-8 text-center text-[13px] leading-relaxed text-slate-500">
          {emptyMessage}
        </p>
      );
    }
    return <ul className="space-y-0.5">{entries.map(renderEntry)}</ul>;
  }

  const visibleSections = (sections ?? []).filter(section => section.entries.length > 0);
  if (visibleSections.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-slate-200 bg-white px-4 py-8 text-center text-[13px] leading-relaxed text-slate-500">
        {trimmedQuery ? `Sin resultados para «${trimmedQuery}»` : emptyMessage}
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {visibleSections.map(section => {
        const headingId = `library-group-${section.id}`;
        return (
          <section key={section.id} aria-labelledby={headingId}>
            <h3
              id={headingId}
              className="mb-1.5 border-b border-slate-200 px-2 pb-2 text-xs font-semibold text-slate-500"
            >
              {section.heading}
            </h3>
            <ul className="space-y-0.5">{section.entries.map(renderEntry)}</ul>
          </section>
        );
      })}
    </div>
  );
};
