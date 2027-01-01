/**
 * The small ring that opens from the Eloísa mark in the census toolbar: Hospitalizados, Gestión
 * de camas, Ambulatoria and Urgencias around the mark, each opening Eloísa in a new tab. It follows
 * the mark while the page scrolls and closes on Escape, Tab, an outside click, a chosen link or
 * once the mark leaves the screen, handing focus back to the mark.
 */

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BedDouble, Hospital, Siren, Stethoscope, type LucideIcon } from 'lucide-react';
import { useAnchoredRadialRing } from '@/features/census/hooks/useAnchoredRadialRing';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

/** Eloísa's own pages, opened from the mark in the census toolbar. */

type EloisaLinkKey = 'hospitalized' | 'beds' | 'outpatient' | 'emergency';

interface EloisaLink {
  key: EloisaLinkKey;
  label: string;
  /** Written along the ring, where a long name does not fit. */
  ringLabel?: string;
  href: string;
}

const ELOISA_LINKS: readonly EloisaLink[] = [
  {
    key: 'hospitalized',
    label: 'Hospitalizados',
    href: 'https://fichamedico.rayensalud.cl/dashboard/encounter-list-nurse',
  },
  {
    key: 'beds',
    label: 'Gestión de camas',
    ringLabel: 'Camas',
    href: 'https://hospitalizado.rayensalud.cl/',
  },
  { key: 'outpatient', label: 'Ambulatoria', href: 'https://clinicohangaroa.eloisa.cl/' },
  { key: 'emergency', label: 'Urgencias', href: 'https://urgencia.saludenred.cl/' },
];

const VIEW_RADIUS = 66;
const RING_RADIUS = 88;
const OUTER_RADIUS = 60;
const INNER_RADIUS = 19;
const SECTOR_GAP = 2.5;
const ICON_RADIUS = 32;
const ICON_SIZE = 13;
const MARK_SIZE = 22;
const VIEWPORT_MARGIN = 8;

// Clockwise from the top, so each arrow key points at its sector.
const SECTORS: Record<EloisaLinkKey, { from: number; to: number; icon: LucideIcon }> = {
  hospitalized: { from: -135, to: -45, icon: Hospital },
  beds: { from: -45, to: 45, icon: BedDouble },
  outpatient: { from: 45, to: 135, icon: Stethoscope },
  emergency: { from: 135, to: 225, icon: Siren },
};

const ARROWS: Record<string, EloisaLinkKey> = {
  ArrowUp: 'hospitalized',
  ArrowRight: 'beds',
  ArrowDown: 'outpatient',
  ArrowLeft: 'emergency',
};

const point = (radius: number, degrees: number): string => {
  const radians = (degrees * Math.PI) / 180;
  return `${(radius * Math.cos(radians)).toFixed(2)} ${(radius * Math.sin(radians)).toFixed(2)}`;
};

// The angle that leaves half the gap at this radius, so the gap keeps one width end to end.
const halfGap = (radius: number): number => (Math.asin(SECTOR_GAP / 2 / radius) * 180) / Math.PI;

const sectorPath = (from: number, to: number): string =>
  [
    `M ${point(OUTER_RADIUS, from + halfGap(OUTER_RADIUS))}`,
    `A ${OUTER_RADIUS} ${OUTER_RADIUS} 0 0 1 ${point(OUTER_RADIUS, to - halfGap(OUTER_RADIUS))}`,
    `L ${point(INNER_RADIUS, to - halfGap(INNER_RADIUS))}`,
    `A ${INNER_RADIUS} ${INNER_RADIUS} 0 0 0 ${point(INNER_RADIUS, from + halfGap(INNER_RADIUS))}`,
    'Z',
  ].join(' ');

// Text runs clockwise except at the bottom, where it runs the other way so it is never upside
// down; that baseline sits further out because its letters grow towards the centre.
const labelPath = (key: EloisaLinkKey, from: number, to: number): string =>
  key === 'outpatient'
    ? `M ${point(53, to)} A 53 53 0 0 0 ${point(53, from)}`
    : `M ${point(48, from)} A 48 48 0 0 1 ${point(48, to)}`;

const clamp = (value: number, size: number): number => {
  const reach = RING_RADIUS + VIEWPORT_MARGIN;
  if (size < reach * 2) return size / 2;
  return Math.min(Math.max(value, reach), size - reach);
};

const measureCenter = (anchor: HTMLElement) => {
  const box = anchor.getBoundingClientRect();
  return {
    x: clamp(box.left + box.width / 2, window.innerWidth),
    y: clamp(box.top + box.height / 2, window.innerHeight),
  };
};

interface EloisaLinksRingProps {
  anchor: HTMLElement;
  /** Closes the ring and returns focus to the mark. */
  onClose: () => void;
}

export const EloisaLinksButton = () => {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const close = useCallback(() => {
    setAnchor(null);
    anchor?.focus({ preventScroll: true });
  }, [anchor]);

  return (
    <>
      <button
        type="button"
        aria-label="Accesos a Eloísa"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        title="Accesos rápidos de Eloísa"
        data-testid="eloisa-links-trigger"
        onClick={event => setAnchor(anchor ? null : event.currentTarget)}
        className="absolute left-2 top-1.5 z-[71] inline-flex size-8 items-center justify-center rounded-lg border border-teal-200 bg-teal-50 hover:bg-teal-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
      >
        <img
          src="/images/logos/rayen-mark.png"
          alt=""
          draggable={false}
          className="size-7 object-contain"
        />
      </button>
      {anchor && <EloisaLinksRing anchor={anchor} onClose={close} />}
    </>
  );
};

const EloisaLinksRing: React.FC<EloisaLinksRingProps> = ({ anchor, onClose }) => {
  const idPrefix = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const center = useAnchoredRadialRing(anchor, measureCenter, onClose);

  useEffect(() => {
    menuRef.current?.querySelector<SVGAElement>('a[href]')?.focus({ preventScroll: true });
  }, []);

  const handleKeyDown = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      onClose();
      return;
    }
    const key = ARROWS[event.key];
    if (!key) return;
    event.preventDefault();
    menuRef.current?.querySelector<SVGElement>(`[data-eloisa-link="${key}"]`)?.focus();
  };

  return createPortal(
    <div className="print:hidden" onKeyDown={handleKeyDown}>
      <div
        aria-hidden="true"
        className="fixed inset-0"
        style={{ zIndex: LAYER_Z_INDEX.pagePopover }}
        onClick={onClose}
      />
      <div
        ref={menuRef}
        role="menu"
        tabIndex={-1}
        aria-label="Accesos a Eloísa"
        data-testid="eloisa-links-menu"
        className="pointer-events-none fixed outline-none"
        style={{
          // Un paso sobre su velo transparente, que cierra el anillo al pulsar fuera.
          zIndex: LAYER_Z_INDEX.pagePopover + 1,
          left: center.x - RING_RADIUS,
          top: center.y - RING_RADIUS,
          width: RING_RADIUS * 2,
          height: RING_RADIUS * 2,
        }}
      >
        <svg
          viewBox={`${-VIEW_RADIUS} ${-VIEW_RADIUS} ${VIEW_RADIUS * 2} ${VIEW_RADIUS * 2}`}
          className="size-full overflow-visible"
        >
          <circle
            r={OUTER_RADIUS}
            className="fill-white [filter:drop-shadow(0_14px_22px_rgb(15_118_110/0.18))_drop-shadow(0_2px_4px_rgb(15_23_42/0.07))]"
          />
          {ELOISA_LINKS.map(link => {
            const { from, to, icon: Icon } = SECTORS[link.key];
            const middle = ((from + to) / 2) * (Math.PI / 180);
            const iconX = ICON_RADIUS * Math.cos(middle) - ICON_SIZE / 2;
            const iconY = ICON_RADIUS * Math.sin(middle) - ICON_SIZE / 2;
            const pathId = `${idPrefix}-${link.key}`;
            const body = (
              <>
                <path
                  d={sectorPath(from, to)}
                  className="fill-emerald-50 stroke-emerald-200 transition-colors duration-150 [stroke-width:1] group-hover:fill-emerald-100 group-hover:stroke-emerald-300 group-focus-visible:fill-emerald-100 group-focus-visible:stroke-emerald-300"
                />
                <path id={pathId} d={labelPath(link.key, from, to)} fill="none" />
                <g transform={`translate(${iconX} ${iconY})`}>
                  <Icon
                    width={ICON_SIZE}
                    height={ICON_SIZE}
                    strokeWidth={1.75}
                    aria-hidden="true"
                    className="text-emerald-700"
                  />
                </g>
                <text className="fill-emerald-700 text-[6.4px] font-bold uppercase tracking-[0.08em]">
                  <textPath href={`#${pathId}`} startOffset="50%" textAnchor="middle">
                    {link.ringLabel ?? link.label}
                  </textPath>
                </text>
              </>
            );
            return (
              <a
                key={link.key}
                href={link.href}
                target="_blank"
                rel="noopener noreferrer"
                role="menuitem"
                tabIndex={-1}
                aria-label={`${link.label} en Eloísa`}
                data-eloisa-link={link.key}
                data-testid={`eloisa-link-${link.key}`}
                className="group pointer-events-auto cursor-pointer outline-none"
                onClick={onClose}
              >
                {body}
              </a>
            );
          })}
          <circle r={INNER_RADIUS - 3} className="fill-white stroke-emerald-200 [stroke-width:1]" />
          <image
            href="/images/logos/rayen-mark.png"
            x={-MARK_SIZE / 2}
            y={-MARK_SIZE / 2}
            width={MARK_SIZE}
            height={MARK_SIZE}
          />
        </svg>
      </div>
    </div>,
    document.body
  );
};
