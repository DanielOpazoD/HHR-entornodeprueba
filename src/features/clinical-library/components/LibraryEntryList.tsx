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
  flat: boolean;
  onOpen: (id: LibraryToolId) => void;
  isFavorite?: boolean;
  onToggleFavorite?: (entryId: string) => void;
}> = ({ entry, flat, onOpen, isFavorite = false, onToggleFavorite }) => (
  <li className="group flex min-h-9 items-center gap-0.5 rounded-md px-1 transition-colors hover:bg-medical-50/50 focus-within:bg-medical-50/40">
    <button
      type="button"
      data-testid={`library-tool-${entry.id}`}
      onClick={() => onOpen(entry.id)}
      className={`flex min-w-0 flex-1 items-center gap-2.5 rounded px-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-medical-500 ${
        flat ? 'min-h-11 py-1.5' : 'min-h-9 py-1'
      }`}
    >
      {flat && (
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-medical-50 text-medical-700 [&>svg]:size-4">
          {TOOL_REGISTRY[entry.id].icon}
        </span>
      )}
      <span className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-slate-800 group-hover:text-medical-900">
        {entry.title}
      </span>
      {flat && (
        <ChevronRight
          size={15}
          className="shrink-0 text-slate-300 transition-colors group-hover:text-medical-600"
          aria-hidden="true"
        />
      )}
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
            ? 'size-8 shrink-0 text-amber-500 hover:text-amber-600'
            : 'size-8 shrink-0 text-slate-400 hover:text-amber-500'
        )}
      >
        <Star size={14} aria-hidden="true" className={isFavorite ? 'fill-amber-400' : undefined} />
      </button>
    )}
    {!flat && (
      <button
        type="button"
        onClick={() => onOpen(entry.id)}
        aria-label={`Abrir ${entry.title}`}
        title={`Abrir ${entry.title}`}
        className={buttonClassName(
          'ghost',
          'icon',
          'size-8 shrink-0 text-slate-500 group-hover:text-medical-600 hover:text-medical-700'
        )}
      >
        <ChevronRight size={15} aria-hidden="true" />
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
        flat={flat}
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
    <div className="space-y-2">
      {visibleSections.map(section => {
        const headingId = `library-group-${section.id}`;
        return (
          <section key={section.id} aria-labelledby={headingId}>
            <h3
              id={headingId}
              className="border-b border-slate-200/80 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500"
            >
              {section.heading}
            </h3>
            <ul className="divide-y divide-slate-100">{section.entries.map(renderEntry)}</ul>
          </section>
        );
      })}
    </div>
  );
};
