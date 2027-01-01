import React from 'react';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import { Download, Printer, Star } from 'lucide-react';
import type { LibraryDocumentEntry } from '../domain/libraryCatalogTypes';
import { toLibraryDocumentHref } from '../services/libraryDocumentActions';

interface LibraryDocumentCardProps {
  entry: LibraryDocumentEntry;
  onPrint: (entry: LibraryDocumentEntry) => void;
  onFill?: (entry: LibraryDocumentEntry) => void;
  isFavorite?: boolean;
  onToggleFavorite?: (entryId: string) => void;
}

/**
 * Fila compacta y minimalista: clic directo en el documento abre el editor;
 * a la derecha solo quedan favorito (★) y el único botón de impresora (🖨️)
 * para imprimir el PDF en blanco o descargar la plantilla Word original.
 */
export const LibraryDocumentCard: React.FC<LibraryDocumentCardProps> = ({
  entry,
  onPrint,
  onFill,
  isFavorite = false,
  onToggleFavorite,
}) => (
  <li
    data-testid={`library-document-${entry.id}`}
    className="group flex min-h-9 items-center gap-0.5 rounded-md px-1 transition-colors hover:bg-medical-50/50 focus-within:bg-medical-50/40"
  >
    {entry.editorId && onFill ? (
      <button
        type="button"
        onClick={() => onFill(entry)}
        aria-label={`Completar ${entry.title}`}
        title="Abrir formulario"
        className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded px-1.5 py-1 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-medical-500"
      >
        <span className="min-w-0 flex-1 break-words text-[13px] font-medium leading-snug text-slate-800 group-hover:text-medical-900">
          {entry.title}
        </span>
        {entry.format === 'docx' && (
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium leading-none text-slate-500">
            Word
          </span>
        )}
      </button>
    ) : (
      <div className="flex min-h-9 min-w-0 flex-1 items-center gap-2 px-1.5 py-1">
        <span className="min-w-0 flex-1 break-words text-[13px] font-medium leading-snug text-slate-800">
          {entry.title}
        </span>
        {entry.format === 'docx' && (
          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium leading-none text-slate-500">
            Word
          </span>
        )}
      </div>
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
            ? 'size-8 shrink-0 text-amber-500 hover:text-amber-600'
            : 'size-8 shrink-0 text-slate-400 hover:text-amber-500'
        )}
      >
        <Star size={14} aria-hidden="true" className={isFavorite ? 'fill-amber-400' : undefined} />
      </button>
    )}
    {entry.format === 'docx' && !entry.uploaded ? (
      <a
        href={toLibraryDocumentHref(entry.url)}
        download
        aria-label={`Descargar ${entry.title}`}
        title="Descargar Word en blanco para imprimir"
        className={buttonClassName(
          'ghost',
          'icon',
          'size-8 shrink-0 text-slate-500 hover:text-medical-700'
        )}
      >
        <Printer size={15} aria-hidden="true" />
      </a>
    ) : (
      <button
        type="button"
        onClick={() => onPrint(entry)}
        aria-label={`${entry.format === 'docx' ? 'Descargar' : 'Imprimir'} ${entry.title}`}
        title={entry.format === 'docx' ? 'Descargar Word' : 'Imprimir formulario en blanco'}
        className={buttonClassName(
          'ghost',
          'icon',
          'size-8 shrink-0 text-slate-500 hover:text-medical-700'
        )}
      >
        {entry.format === 'docx' ? (
          <Download size={15} aria-hidden="true" />
        ) : (
          <Printer size={15} aria-hidden="true" />
        )}
      </button>
    )}
  </li>
);
