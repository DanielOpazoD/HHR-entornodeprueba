import React from 'react';
import { Maximize2 } from 'lucide-react';
import { ReminderImageViewer } from '@/features/reminders/components/ReminderImageViewer';

interface ReminderImageProps {
  src: string;
  alt: string;
}

/** Imagen de un aviso: completa y sin recorte en la tarjeta, ampliable a ventana completa. */
export const ReminderImage: React.FC<ReminderImageProps> = ({ src, alt }) => {
  const [isViewerOpen, setIsViewerOpen] = React.useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setIsViewerOpen(true)}
        aria-label={`Ampliar imagen: ${alt}`}
        title="Ampliar imagen"
        className="relative block w-full cursor-zoom-in overflow-hidden rounded-[1.25rem] border border-slate-100 bg-slate-50 transition hover:border-slate-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-600"
      >
        <img
          src={src}
          alt={alt}
          className="mx-auto block max-h-[60vh] max-w-full object-contain"
          loading="lazy"
        />
        <span
          aria-hidden="true"
          className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white/90 px-1.5 py-1 text-[10px] font-semibold text-slate-600"
        >
          <Maximize2 size={11} />
          Ampliar
        </span>
      </button>
      {isViewerOpen && (
        <ReminderImageViewer src={src} alt={alt} onClose={() => setIsViewerOpen(false)} />
      )}
    </>
  );
};
