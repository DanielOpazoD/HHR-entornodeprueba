import React, { useEffect, useRef, useState } from 'react';
import type { CensusAccessProfile } from '@/shared/access/censusAccessProfile';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

/** Keep the page's sticky header when the table fits; preserve horizontal access on narrow screens. */
export const CensusTableViewport: React.FC<
  React.PropsWithChildren<{ accessProfile?: CensusAccessProfile }>
> = ({ children, accessProfile = 'default' }) => {
  const viewportRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(true);

  useEffect(() => {
    const viewport = viewportRef.current;
    const table = viewport?.querySelector('table');
    if (!viewport || !table) return;
    const measure = () => {
      if (viewport.clientWidth > 0) {
        setOverflows(table.getBoundingClientRect().width > viewport.clientWidth + 1);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(table);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      ref={viewportRef}
      className="census-table-scroll"
      // censusLayout.css fija con esta capa la cabecera cuando la tabla cabe y se pega a la página.
      style={{ '--census-header-layer': LAYER_Z_INDEX.censusHeader } as React.CSSProperties}
      data-access-profile={accessProfile}
      data-horizontal-overflow={overflows}
      role="region"
      aria-label="Censo de pacientes, tabla desplazable"
      tabIndex={0}
      onKeyDown={event => {
        if (event.target !== event.currentTarget || !overflows) return;
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.scrollBy({ left: event.key === 'ArrowRight' ? 240 : -240 });
      }}
    >
      {children}
    </div>
  );
};
