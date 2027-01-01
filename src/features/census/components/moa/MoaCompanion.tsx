import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { MoveDiagonal2, Undo2, X } from 'lucide-react';
import { hideMoaAndRestoreFocus, readMoaScene, rememberMoaScene } from '@/hooks/useMoaVisibility';
import { useChangedOnRender } from '@/hooks/useChangedOnRender';
import { MoaMascot } from './MoaMascot';
import { MoaSequence, moaScenes } from './MoaSequence';
import './moaCompanion.css';
import { useMoaCatalog } from './useMoaCatalog';
import { MoaCatalogSequence } from './MoaCatalogSequence';
import type { MoaCatalogScene } from './moaCatalog';
import {
  fitMoaPlacement,
  MOA_ASPECT,
  setMoaPlacement,
  useMoaPlacement,
  type MoaPlacement,
  type MoaViewport,
} from './moaPlacement';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

/** A press that travels less than this is a click on Moa, not a drag. */
const DRAG_THRESHOLD_PX = 5;
const KEY_STEP_PX = 16;

type GestureKind = 'move' | 'resize';
/** The two controls that move or resize Moa from the keyboard, by their class. */
type MoaControl = '.moa-character' | '.moa-resize';
interface Figure {
  id: string;
  catalogScene: MoaCatalogScene | null;
}
interface Gesture {
  kind: GestureKind;
  pointerId: number;
  startX: number;
  startY: number;
  origin: MoaPlacement;
  active: boolean;
  /** Stops following the pointer. */
  release: () => void;
}

const readViewport = (): MoaViewport => ({
  width: document.documentElement.clientWidth || window.innerWidth,
  height: window.innerHeight,
});

const pick = <T,>(items: readonly T[]): T | undefined =>
  items[Math.floor(Math.random() * items.length)];

/** Optional decoration. No clinical data, auth or patient context enters this component. */
const MoaCompanion = () => {
  const catalog = useMoaCatalog();
  const choices = useMemo<readonly string[]>(
    () => catalog?.scenes.map(scene => scene.id) ?? moaScenes,
    [catalog]
  );
  /** The figure as it was drawn: a catalog arriving later never swaps what is on screen. */
  const drawn = (id: string): Figure => ({
    id,
    catalogScene: catalog?.scenes.find(item => item.id === id) ?? null,
  });
  // A random figure each time Moa is brought out; after that only a click on Moa changes it.
  const [figure, setFigure] = useState<Figure>(() => {
    const remembered = readMoaScene();
    if (remembered && choices.includes(remembered)) return drawn(remembered);
    const first = pick(choices) ?? 'wave';
    rememberMoaScene(first);
    return drawn(first);
  });
  const sceneId = figure.id;
  const [playbackId, setPlaybackId] = useState(0);
  const [resting, setResting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState(() => document.hidden);
  const [viewport, setViewport] = useState(readViewport);
  const [live, setLive] = useState<MoaPlacement | null>(null);
  const stored = useMoaPlacement();
  const section = useRef<HTMLElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const dragged = useRef(false);
  const refocus = useRef<MoaControl | null>(null);

  const { catalogScene } = figure;
  const localScene = moaScenes.find(name => name === sceneId);
  const loose = live ?? stored;
  const placement = loose ? fitMoaPlacement(loose, viewport) : null;

  const floating = Boolean(placement);
  // Changing layer mounts the figure again: it replays once before it rests.
  if (useChangedOnRender([floating], 'updatesOnly')) setResting(false);

  // It also replaces the controls: the one driven from the keyboard keeps the focus.
  useLayoutEffect(() => {
    const control = refocus.current;
    refocus.current = null;
    if (control)
      section.current?.querySelector<HTMLElement>(control)?.focus({ preventScroll: true });
  }, [floating]);

  useEffect(() => {
    const updateVisibility = () => setHidden(document.hidden);
    const updateViewport = () => setViewport(readViewport());
    document.addEventListener('visibilitychange', updateVisibility);
    window.addEventListener('resize', updateViewport);
    return () => {
      document.removeEventListener('visibilitychange', updateVisibility);
      window.removeEventListener('resize', updateViewport);
      gesture.current?.release();
    };
  }, []);

  const play = () => {
    // The click that ends a drag belongs to the drag.
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    const alternatives = choices.filter(choice => choice !== sceneId);
    const next = pick(alternatives.length ? alternatives : choices);
    if (!next) return;
    rememberMoaScene(next);
    setFigure(drawn(next));
    setResting(false);
    setFailed(false);
    setPlaybackId(value => value + 1);
  };

  const currentPlacement = (): MoaPlacement | null => {
    const box = section.current?.getBoundingClientRect();
    return box ? { x: box.left, y: box.top, width: box.width } : null;
  };

  const resolve = (current: Gesture, event: PointerEvent): MoaPlacement => {
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    const { origin } = current;
    // The corner follows whichever axis the pointer travelled further along.
    const growth = Math.abs(dx) >= Math.abs(dy * MOA_ASPECT) ? dx : dy * MOA_ASPECT;
    return fitMoaPlacement(
      current.kind === 'move'
        ? { ...origin, x: origin.x + dx, y: origin.y + dy }
        : { ...origin, width: origin.width + growth },
      readViewport()
    );
  };

  const begin = (kind: GestureKind, event: React.PointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    gesture.current?.release();
    const origin = currentPlacement();
    if (event.button !== 0 || !origin) return;

    const track = (move: PointerEvent) => {
      const current = gesture.current;
      if (!current || current.pointerId !== move.pointerId) return;
      if (!current.active) {
        const travelled = Math.hypot(move.clientX - current.startX, move.clientY - current.startY);
        if (travelled < DRAG_THRESHOLD_PX) return;
        current.active = true;
      }
      setLive(resolve(current, move));
    };
    const finish = (end: PointerEvent) => {
      const current = gesture.current;
      if (!current || current.pointerId !== end.pointerId) return;
      current.release();
      if (!current.active) return;
      dragged.current = current.kind === 'move' && end.type === 'pointerup';
      setMoaPlacement(resolve(current, end));
      setLive(null);
    };
    // Followed on the window: the first drag lifts Moa out of the toolbar into its own layer,
    // which replaces the element the press started on.
    const release = () => {
      gesture.current = null;
      window.removeEventListener('pointermove', track);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
    };
    window.addEventListener('pointermove', track);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    gesture.current = {
      kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
      active: false,
      release,
    };
  };

  const nudge = (control: MoaControl, change: (from: MoaPlacement) => MoaPlacement) => {
    const from = currentPlacement();
    if (!from) return;
    if (!floating) refocus.current = control;
    setMoaPlacement(fitMoaPlacement(change(from), readViewport()));
  };

  const dock = () => {
    refocus.current = '.moa-character';
    setMoaPlacement(null);
  };

  const moveWithKeys = (event: React.KeyboardEvent) => {
    const step = event.shiftKey ? KEY_STEP_PX * 4 : KEY_STEP_PX;
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    nudge('.moa-character', from => ({ ...from, x: from.x + offset[0], y: from.y + offset[1] }));
  };

  const resizeWithKeys = (event: React.KeyboardEvent) => {
    const grow = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const shrink = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!grow && !shrink) return;
    event.preventDefault();
    nudge('.moa-resize', from => ({
      ...from,
      width: from.width + (grow ? KEY_STEP_PX : -KEY_STEP_PX),
    }));
  };

  const companion = (
    <section
      ref={section}
      id="census-moa"
      aria-label="Moa"
      className="moa-companion print:hidden"
      data-paused={hidden}
      data-floating={placement ? 'true' : undefined}
      data-moving={live ? 'true' : undefined}
      style={
        placement
          ? ({
              '--moa-x': `${placement.x}px`,
              '--moa-y': `${placement.y}px`,
              '--moa-w': `${placement.width}px`,
              '--moa-layer': LAYER_Z_INDEX.companion,
            } as CSSProperties)
          : undefined
      }
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          hideMoaAndRestoreFocus();
        }
      }}
    >
      <div className="moa-controls">
        {placement && (
          <button
            type="button"
            aria-label="Devolver Moa a su lugar"
            title="Devolver Moa a su lugar y tamaño"
            onClick={dock}
          >
            <Undo2 size={10} />
          </button>
        )}
        <button
          type="button"
          aria-label="Ocultar Moa"
          title="Ocultar Moa"
          onClick={hideMoaAndRestoreFocus}
        >
          <X size={8} />
        </button>
      </div>
      <button
        type="button"
        className="moa-character"
        aria-label="Jugar con Moa"
        title="Moa · Clic para cambiar de figura · Arrastra para moverme"
        data-gesture={sceneId}
        data-resting={resting}
        onClick={play}
        onKeyDown={moveWithKeys}
        onPointerDown={event => begin('move', event)}
      >
        {failed ? (
          <MoaMascot className="size-full" />
        ) : catalogScene ? (
          <MoaCatalogSequence
            key={`${sceneId}:${playbackId}`}
            scene={catalogScene}
            paused={hidden}
            holdStill
            onComplete={() => setResting(true)}
            onFail={() => setFailed(true)}
          />
        ) : localScene ? (
          <MoaSequence
            key={`${sceneId}:${playbackId}`}
            scene={localScene}
            holdStill
            onComplete={() => setResting(true)}
            onFail={() => setFailed(true)}
          />
        ) : (
          <MoaMascot className="size-full" />
        )}
      </button>
      <button
        type="button"
        className="moa-resize"
        aria-label="Cambiar tamaño de Moa"
        title="Arrastra para cambiar el tamaño"
        onKeyDown={resizeWithKeys}
        onPointerDown={event => begin('resize', event)}
      >
        <MoveDiagonal2 size={10} />
      </button>
    </section>
  );
  // Docked, Moa is part of the census toolbar. Once moved it gets its own layer above the page.
  return placement ? createPortal(companion, document.body) : companion;
};

export default MoaCompanion;

// Both decorative hosts share one on-demand module, never the clinical startup bundle.
export { CensusEmptyMoa } from './CensusEmptyMoa';
