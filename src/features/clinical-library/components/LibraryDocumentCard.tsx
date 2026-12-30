import React from 'react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { Download, FilePenLine, FileText, Image, Printer, Star } from 'lucide-react';
import type { LibraryDocumentEntry, LibraryDocumentFormat } from '../domain/libraryCatalogTypes';
import { toLibraryDocumentHref } from '../services/libraryDocumentActions';
import { documentFormatLabel } from '../controllers/libraryPresentation';

const FORMAT_ICONS: Readonly<Record<LibraryDocumentFormat, React.ReactNode>> = {
  pdf: <FileText size={16} aria-hidden="true" />,
  docx: <FileText size={16} aria-hidden="true" />,
  image: <Image size={16} aria-hidden="true" />,
};

const ACTION_CLASS = buttonClassName('ghost', 'sm', 'shrink-0');

interface LibraryDocumentCardProps {
  entry: LibraryDocumentEntry;
  onPrint: (entry: LibraryDocumentEntry) => void;
  onFill?: (entry: LibraryDocumentEntry) => void;
  isFavorite?: boolean;
  onToggleFavorite?: (entryId: string) => void;
}

/** Fila plana: título completo, formato junto a él y una acción explícita. */
export const LibraryDocumentCard: React.FC<LibraryDocumentCardProps> = ({
  entry,
  onPrint,
  onFill,
  isFavorite = false,
  onToggleFavorite,
}) => (
  <li
    data-testid={`library-document-${entry.id}`}
    className="flex min-h-11 items-center gap-2 rounded-md px-2 py-2 transition-colors hover:bg-slate-50 focus-within:bg-slate-50"
  >
    <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-slate-100 text-slate-500">
      {FORMAT_ICONS[entry.format]}
    </span>
    <div className="min-w-0 flex-1">
      <p
        className="break-words text-[13px] font-medium leading-snug text-slate-800"
        title={entry.title}
      >
        {entry.title}
      </p>
      <p className="mt-0.5 text-xs text-slate-500">
        {documentFormatLabel(entry.format, entry.pages)}
      </p>
    </div>
    {entry.editorId && onFill && (
      <button
        type="button"
        className={buttonClassName('outline', 'sm', 'shrink-0')}
        onClick={() => onFill(entry)}
        aria-label={`Completar ${entry.title}`}
        title="Completar formulario"
      >
        <FilePenLine size={16} aria-hidden="true" />
        <span>Completar</span>
      </button>
    )}
    {entry.format === 'docx' ? (
      <a
        href={toLibraryDocumentHref(entry.url)}
        download
        aria-label={`Descargar ${entry.title}`}
        title="Descargar Word"
        className={ACTION_CLASS}
      >
        <Download size={16} aria-hidden="true" />
        {!entry.editorId && <span>Descargar</span>}
      </a>
    ) : (
      <>
        {entry.downloadable && (
          <a
            href={toLibraryDocumentHref(entry.url)}
            download
            aria-label={`Descargar ${entry.title}`}
            title="Descargar PDF"
            className={ACTION_CLASS}
          >
            <Download size={16} aria-hidden="true" />
          </a>
        )}
        <button
          type="button"
          onClick={() => onPrint(entry)}
          aria-label={`Imprimir ${entry.title}`}
          title="Imprimir"
          className={ACTION_CLASS}
        >
          <Printer size={16} aria-hidden="true" />
          {!entry.editorId && <span>Imprimir</span>}
        </button>
      </>
    )}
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
            ? 'shrink-0 text-amber-500 hover:text-amber-600'
            : 'shrink-0 text-slate-300 hover:text-amber-500'
        )}
      >
        <Star size={15} aria-hidden="true" className={isFavorite ? 'fill-amber-400' : undefined} />
      </button>
    )}
  </li>
);
