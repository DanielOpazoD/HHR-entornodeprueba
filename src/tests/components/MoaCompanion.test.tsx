// @vitest-environment jsdom
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MoaCompanion from '@/features/census/components/moa/MoaCompanion';
import { moaScenes } from '@/features/census/components/moa/MoaSequence';
import {
  fitMoaPlacement,
  MOA_MAX_WIDTH,
  MOA_MIN_WIDTH,
  parseMoaPlacement,
  setMoaPlacement,
} from '@/features/census/components/moa/moaPlacement';
import { readMoaScene, setMoaVisible } from '@/hooks/useMoaVisibility';

vi.mock('@/features/census/components/moa/useMoaCatalog', () => ({ useMoaCatalog: () => null }));
vi.mock('@/features/census/components/moa/CensusEmptyMoa', () => ({ CensusEmptyMoa: () => null }));

const viewport = { width: 1200, height: 800 };
const character = () => screen.getByRole('button', { name: 'Jugar con Moa' });
const companion = () => screen.getByRole('region', { name: 'Moa' });
const resizeHandle = () => screen.getByRole('button', { name: 'Cambiar tamaño de Moa' });
const storedPlacement = () => parseMoaPlacement(localStorage.getItem('hhr_moa_placement_v1'));

/** jsdom has no layout: report the box Moa would have, docked or where the person left it. */
const stubLayout = () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    const x = Number.parseFloat(this.style.getPropertyValue('--moa-x')) || 1000;
    const y = Number.parseFloat(this.style.getPropertyValue('--moa-y')) || 100;
    const width = Number.parseFloat(this.style.getPropertyValue('--moa-w')) || 120;
    return new DOMRect(x, y, width, (width * 7) / 12);
  });
};

const drag = (target: HTMLElement, from: [number, number], to: [number, number]) => {
  fireEvent.pointerDown(target, { pointerId: 1, button: 0, clientX: from[0], clientY: from[1] });
  // The pointer is followed on the window, wherever it travels.
  fireEvent.pointerMove(window, { pointerId: 1, clientX: (from[0] + to[0]) / 2, clientY: to[1] });
  fireEvent.pointerMove(window, { pointerId: 1, clientX: to[0], clientY: to[1] });
  fireEvent.pointerUp(window, { pointerId: 1, clientX: to[0], clientY: to[1] });
};

describe('Moa: figura al azar, movible y redimensionable', () => {
  beforeEach(() => {
    localStorage.clear();
    act(() => setMoaPlacement(null));
    Object.defineProperty(window, 'innerHeight', { value: viewport.height, configurable: true });
    Object.defineProperty(document.documentElement, 'clientWidth', {
      value: viewport.width,
      configurable: true,
    });
    stubLayout();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('muestra una figura al azar al ponerlo y no la cambia hasta el siguiente clic', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.4);
    const expected = moaScenes[Math.floor(0.4 * moaScenes.length)];
    const { unmount } = render(<MoaCompanion />);
    expect(character()).toHaveAttribute('data-gesture', expected);
    expect(readMoaScene()).toBe(expected);

    // Ni el puntero, ni el foco, ni el fin de ciclo la cambian: queda en loop continuo.
    fireEvent.pointerEnter(character());
    fireEvent.focus(character());
    const sequence = companion().querySelector<HTMLElement>('.moa-sequence')!;
    const frames = companion().querySelector('.moa-scene-frames')!;
    expect(sequence.style.getPropertyValue('--scene-cycles')).toBe('infinite');
    expect(frames).toHaveAttribute('data-loop', 'true');
    fireEvent.load(frames);
    fireEvent.animationEnd(frames);
    expect(character()).toHaveAttribute('data-gesture', expected);
    expect(frames).toHaveAttribute('data-rested', 'false');

    // Volver a montar (cambio de día, recarga) conserva la misma figura.
    vi.mocked(Math.random).mockReturnValue(0.9);
    unmount();
    render(<MoaCompanion />);
    expect(character()).toHaveAttribute('data-gesture', expected);

    fireEvent.click(character());
    expect(character()).not.toHaveAttribute('data-gesture', expected);
    expect(readMoaScene()).toBe(character().getAttribute('data-gesture'));
  });

  it('sortea una figura nueva cada vez que se vuelve a poner', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { unmount } = render(<MoaCompanion />);
    expect(character()).toHaveAttribute('data-gesture', moaScenes[0]);
    unmount();

    act(() => setMoaVisible(true));
    vi.mocked(Math.random).mockReturnValue(0.99);
    render(<MoaCompanion />);
    expect(character()).toHaveAttribute('data-gesture', moaScenes[moaScenes.length - 1]);
  });

  it('se arrastra a otra posición sin cambiar de figura y la recuerda', () => {
    render(<MoaCompanion />);
    const figure = character().getAttribute('data-gesture');
    expect(companion()).not.toHaveAttribute('data-floating');

    drag(character(), [1050, 130], [450, 430]);

    expect(companion()).toHaveAttribute('data-floating', 'true');
    // Ya suelto, vive en su propia capa sobre la página, fuera de la barra del censo.
    expect(companion().parentElement).toBe(document.body);
    expect(storedPlacement()).toEqual({ x: 400, y: 400, width: 120 });
    expect(companion().style.getPropertyValue('--moa-x')).toBe('400px');
    expect(character()).toHaveAttribute('data-gesture', figure);

    // Un segundo arrastre termina con el clic del navegador: no cuenta como clic sobre Moa.
    drag(character(), [450, 430], [300, 300]);
    fireEvent.click(character());
    expect(storedPlacement()).toEqual({ x: 250, y: 270, width: 120 });
    expect(character()).toHaveAttribute('data-gesture', figure);

    fireEvent.pointerDown(character(), { pointerId: 2, button: 0, clientX: 300, clientY: 300 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 300, clientY: 300 });
    fireEvent.click(character());
    expect(character()).not.toHaveAttribute('data-gesture', figure);
  });

  it('un clic sin arrastre no lo mueve', () => {
    render(<MoaCompanion />);
    drag(character(), [1050, 130], [1052, 131]);
    expect(companion()).not.toHaveAttribute('data-floating');
    expect(storedPlacement()).toBeNull();
  });

  it('cambia de tamaño desde la esquina y con el teclado, dentro de límites', () => {
    render(<MoaCompanion />);
    drag(resizeHandle(), [1118, 168], [1198, 168]);
    expect(storedPlacement()).toEqual({ x: 1000, y: 100, width: 200 });

    fireEvent.keyDown(resizeHandle(), { key: 'ArrowLeft' });
    expect(storedPlacement()?.width).toBe(184);

    drag(resizeHandle(), [1100, 200], [100, 200]);
    expect(storedPlacement()?.width).toBe(MOA_MIN_WIDTH);
  });

  it('se mueve con las flechas y vuelve a su lugar con un botón', () => {
    render(<MoaCompanion />);
    fireEvent.keyDown(character(), { key: 'ArrowLeft' });
    fireEvent.keyDown(character(), { key: 'ArrowDown', shiftKey: true });
    expect(storedPlacement()).toEqual({ x: 984, y: 164, width: 120 });

    fireEvent.click(screen.getByRole('button', { name: 'Devolver Moa a su lugar' }));
    expect(companion()).not.toHaveAttribute('data-floating');
    expect(storedPlacement()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Devolver Moa a su lugar' })).toBeNull();
  });

  it('conserva el foco del teclado al salir de la barra y al volver a ella', () => {
    render(<MoaCompanion />);
    const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

    character().focus();
    press('ArrowRight');
    expect(companion()).toHaveAttribute('data-floating', 'true');
    expect(character()).toHaveFocus();
    press('ArrowRight');
    expect(storedPlacement()).toEqual({ x: 1032, y: 100, width: 120 });

    fireEvent.click(screen.getByRole('button', { name: 'Devolver Moa a su lugar' }));
    expect(character()).toHaveFocus();

    resizeHandle().focus();
    press('ArrowRight');
    expect(resizeHandle()).toHaveFocus();
    press('ArrowRight');
    expect(storedPlacement()?.width).toBe(152);
  });

  it('mantiene a Moa entero dentro de la ventana y descarta posiciones corruptas', () => {
    expect(fitMoaPlacement({ x: 5000, y: -40, width: 9000 }, viewport)).toEqual({
      x: viewport.width - MOA_MAX_WIDTH,
      y: 0,
      width: MOA_MAX_WIDTH,
    });
    expect(fitMoaPlacement({ x: 300, y: 790, width: 10 }, { width: 320, height: 800 })).toEqual({
      x: 320 - MOA_MIN_WIDTH,
      y: Math.round(800 - (MOA_MIN_WIDTH * 7) / 12),
      width: MOA_MIN_WIDTH,
    });
    expect(parseMoaPlacement('{"x":"1","y":2,"width":3}')).toBeNull();
    expect(parseMoaPlacement('null')).toBeNull();
    expect(parseMoaPlacement(null)).toBeNull();
  });
});
