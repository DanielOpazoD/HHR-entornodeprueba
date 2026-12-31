// @vitest-environment jsdom
import { UserAvatarPanel } from '@/components/layout/UserAvatarPanel';
import { useAppContentEventBridge } from '@/components/layout/app-content/useAppContentEventBridge';
import { useDateStripWheelNavigation } from '@/components/layout/date-strip/useDateStripWheelNavigation';
import * as avatarImageController from '@/components/layout/userAvatarImageController';
import {
  DEFAULT_RECEIVING_CENTER,
  EVACUATION_METHOD_AEROCARDAL,
  EVACUATION_METHOD_COMMERCIAL,
} from '@/constants/clinicalMovementConstants';
import type { ModuleType } from '@/constants/navigationConfig';
import { TransferModal } from '@/features/census/components/movements/TransferModal';
import { useDropdownMenu } from '@/hooks/useDropdownMenu';
import { usePortalPopoverRuntime } from '@/hooks/usePortalPopoverRuntime';
import { USER_AVATAR_PRESETS } from '@/services/user-profile/userAvatarPresets';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { existsSync } from 'node:fs';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

describe('TransferModal', () => {
  describe('TransferModal', () => {
    it('shows the operational consequence before confirming a new transfer', () => {
      render(
        <TransferModal
          isOpen={true}
          isEditing={false}
          evacuationMethod={EVACUATION_METHOD_COMMERCIAL}
          evacuationMethodOther=""
          receivingCenter={DEFAULT_RECEIVING_CENTER}
          receivingCenterOther=""
          transferEscort="Enfermera"
          onUpdate={vi.fn()}
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />
      );

      expect(screen.getByText(/como egreso de esta cama/)).toBeInTheDocument();
      expect(screen.getByText(/traslado clínico/i)).toBeInTheDocument();
    });

    it('shows escort validation error and blocks confirm when escort is missing', () => {
      const onConfirm = vi.fn();
      const onUpdate = vi.fn();

      render(
        <TransferModal
          isOpen={true}
          isEditing={false}
          evacuationMethod={EVACUATION_METHOD_COMMERCIAL}
          evacuationMethodOther=""
          receivingCenter={DEFAULT_RECEIVING_CENTER}
          receivingCenterOther=""
          transferEscort=""
          onUpdate={onUpdate}
          onClose={vi.fn()}
          onConfirm={onConfirm}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /confirmar traslado/i }));

      expect(onConfirm).not.toHaveBeenCalled();
      expect(screen.getByText(/Debe indicar acompañante/i)).toBeInTheDocument();
    });

    it('applies method side effects when method changes to commercial', () => {
      const onUpdate = vi.fn();

      render(
        <TransferModal
          isOpen={true}
          isEditing={false}
          evacuationMethod={EVACUATION_METHOD_AEROCARDAL}
          evacuationMethodOther="tmp"
          receivingCenter={DEFAULT_RECEIVING_CENTER}
          receivingCenterOther=""
          transferEscort="TENS"
          onUpdate={onUpdate}
          onClose={vi.fn()}
          onConfirm={vi.fn()}
        />
      );

      fireEvent.change(screen.getByRole('combobox', { name: 'Medio de Evacuación' }), {
        target: { value: EVACUATION_METHOD_COMMERCIAL },
      });

      expect(onUpdate).toHaveBeenCalledWith('evacuationMethod', EVACUATION_METHOD_COMMERCIAL);
      expect(onUpdate).toHaveBeenCalledWith('transferEscort', 'Enfermera');
      expect(onUpdate).toHaveBeenCalledWith('evacuationMethodOther', '');
    });

    it('keeps discharge diagnosis in the confirm payload', () => {
      const onConfirm = vi.fn();

      render(
        <TransferModal
          isOpen={true}
          isEditing={true}
          evacuationMethod={EVACUATION_METHOD_COMMERCIAL}
          evacuationMethodOther=""
          receivingCenter={DEFAULT_RECEIVING_CENTER}
          receivingCenterOther=""
          transferEscort="Enfermera"
          diagnosis="Neumonía basal derecha"
          onUpdate={vi.fn()}
          onClose={vi.fn()}
          onConfirm={onConfirm}
        />
      );

      fireEvent.click(screen.getByRole('button', { name: /guardar cambios/i }));

      expect(onConfirm).toHaveBeenCalledWith(
        expect.objectContaining({ diagnosis: 'Neumonía basal derecha' })
      );
    });

    it('commits a shorthand time draft on Enter instead of submitting the previous time', () => {
      const onConfirm = vi.fn();

      render(
        <TransferModal
          isOpen={true}
          isEditing={false}
          evacuationMethod={EVACUATION_METHOD_COMMERCIAL}
          evacuationMethodOther=""
          receivingCenter={DEFAULT_RECEIVING_CENTER}
          receivingCenterOther=""
          transferEscort="Enfermera"
          initialTime="14:00"
          recordDate="2026-12-28"
          onUpdate={vi.fn()}
          onClose={vi.fn()}
          onConfirm={onConfirm}
        />
      );

      const timeInput = screen.getByLabelText('Hora') as HTMLInputElement;
      expect(timeInput.value).toBe('14:00');

      fireEvent.change(timeInput, { target: { value: '9' } });
      fireEvent.keyDown(timeInput, { key: 'Enter' });

      expect(timeInput.value).toBe('09:00');
      expect(onConfirm).not.toHaveBeenCalled();

      fireEvent.keyDown(timeInput, { key: 'Enter' });
      expect(onConfirm).toHaveBeenCalledWith(expect.objectContaining({ time: '09:00' }));
    });

    it('preserves unselected method and center when editing an incomplete transfer and requires explicit choices before saving', () => {
      const onConfirm = vi.fn();

      render(
        <TransferModal
          isOpen={true}
          isEditing={true}
          evacuationMethod=""
          evacuationMethodOther=""
          receivingCenter=""
          receivingCenterOther=""
          transferEscort=""
          initialTime="12:00"
          recordDate="2026-12-28"
          onUpdate={vi.fn()}
          onClose={vi.fn()}
          onConfirm={onConfirm}
        />
      );

      expect(screen.getByRole('combobox', { name: 'Centro que Recibe' })).toHaveValue('');
      expect(screen.getByRole('combobox', { name: 'Medio de Evacuación' })).toHaveValue('');

      fireEvent.click(screen.getByRole('button', { name: /guardar cambios/i }));

      expect(onConfirm).not.toHaveBeenCalled();
      expect(screen.getByText(/Debe seleccionar un centro receptor/i)).toBeInTheDocument();
      expect(screen.getByText(/Debe seleccionar un medio de evacuación/i)).toBeInTheDocument();
    });
  });
});

describe('useAppContentEventBridge', () => {
  const EventBridgeHarness = ({
    setCurrentModule,
    setSelectedShift,
  }: {
    setCurrentModule: (module: ModuleType) => void;
    setSelectedShift: (shift: 'day' | 'night') => void;
  }) => {
    useAppContentEventBridge({
      setCurrentModule,
      setSelectedShift,
    });

    return null;
  };

  describe('useAppContentEventBridge', () => {
    it('forwards navigate-module events', () => {
      const setCurrentModule = vi.fn();
      const setSelectedShift = vi.fn();
      render(
        <EventBridgeHarness
          setCurrentModule={setCurrentModule}
          setSelectedShift={setSelectedShift}
        />
      );

      window.dispatchEvent(new CustomEvent('navigate-module', { detail: 'CUDYR' }));

      expect(setCurrentModule).toHaveBeenCalledWith('CUDYR');
    });

    it('ignores invalid navigate-module payloads', () => {
      const setCurrentModule = vi.fn();
      const setSelectedShift = vi.fn();
      render(
        <EventBridgeHarness
          setCurrentModule={setCurrentModule}
          setSelectedShift={setSelectedShift}
        />
      );

      window.dispatchEvent(new CustomEvent('navigate-module', { detail: 'TRANSFER_MANAGEMENT' }));
      window.dispatchEvent(new CustomEvent('navigate-module', { detail: 'NOT_A_MODULE' }));
      window.dispatchEvent(new CustomEvent('navigate-module'));

      expect(setCurrentModule).not.toHaveBeenCalled();
    });

    it('forwards valid set-shift events and ignores invalid values', () => {
      const setCurrentModule = vi.fn();
      const setSelectedShift = vi.fn();
      render(
        <EventBridgeHarness
          setCurrentModule={setCurrentModule}
          setSelectedShift={setSelectedShift}
        />
      );

      window.dispatchEvent(new CustomEvent('set-shift', { detail: 'day' }));
      window.dispatchEvent(new CustomEvent('set-shift', { detail: 'night' }));
      window.dispatchEvent(new CustomEvent('set-shift', { detail: 'invalid' }));
      window.dispatchEvent(new CustomEvent('set-shift', { detail: null }));

      expect(setSelectedShift).toHaveBeenCalledTimes(2);
      expect(setSelectedShift).toHaveBeenNthCalledWith(1, 'day');
      expect(setSelectedShift).toHaveBeenNthCalledWith(2, 'night');
    });

    it('does not re-register window listeners across rerenders when callbacks stay stable', () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      const setCurrentModule = vi.fn();
      const setSelectedShift = vi.fn();

      const { rerender } = render(
        <EventBridgeHarness
          setCurrentModule={setCurrentModule}
          setSelectedShift={setSelectedShift}
        />
      );
      const bridgeRegistrations = () =>
        addSpy.mock.calls.filter(([name]) => name === 'navigate-module' || name === 'set-shift')
          .length;
      expect(bridgeRegistrations()).toBe(2);

      rerender(
        <EventBridgeHarness
          setCurrentModule={setCurrentModule}
          setSelectedShift={setSelectedShift}
        />
      );
      expect(bridgeRegistrations()).toBe(2);
      addSpy.mockRestore();
    });
  });
});

describe('useDateStripWheelNavigation', () => {
  const WheelHarness = ({ navigateDays }: { navigateDays: (delta: number) => void }) => {
    const containerRef = useRef<HTMLDivElement>(null);
    useDateStripWheelNavigation({ containerRef, navigateDays });

    return <div ref={containerRef} data-testid="wheel-area" />;
  };

  describe('useDateStripWheelNavigation', () => {
    it('navigates forward on positive wheel delta', () => {
      const navigateDays = vi.fn();
      render(<WheelHarness navigateDays={navigateDays} />);

      fireEvent.wheel(screen.getByTestId('wheel-area'), { deltaY: 100 });
      expect(navigateDays).toHaveBeenCalledWith(1);
    });

    it('navigates backward on negative wheel delta', () => {
      const navigateDays = vi.fn();
      render(<WheelHarness navigateDays={navigateDays} />);

      fireEvent.wheel(screen.getByTestId('wheel-area'), { deltaY: -100 });
      expect(navigateDays).toHaveBeenCalledWith(-1);
    });

    it.each([
      { deltaX: 100, deltaY: 5 },
      { deltaX: 0, deltaY: 100, shiftKey: true },
    ])('preserves native horizontal scrolling for %o', wheel => {
      const navigateDays = vi.fn();
      render(<WheelHarness navigateDays={navigateDays} />);
      const event = new WheelEvent('wheel', { ...wheel, bubbles: true, cancelable: true });
      fireEvent(screen.getByTestId('wheel-area'), event);
      expect(navigateDays).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
    });
  });
});

describe('useDropdownMenu', () => {
  const DropdownHarness = ({
    closeOnOutsideClick,
    closeOnEscape,
  }: {
    closeOnOutsideClick?: boolean;
    closeOnEscape?: boolean;
  }) => {
    const { isOpen, menuRef, toggle } = useDropdownMenu({ closeOnOutsideClick, closeOnEscape });

    return (
      <div>
        <button onClick={toggle}>toggle</button>
        <div ref={menuRef} data-testid="menu-root">
          {isOpen ? <span>open</span> : <span>closed</span>}
        </div>
        <button data-testid="outside">outside</button>
      </div>
    );
  };

  describe('useDropdownMenu', () => {
    it('toggles and closes on outside click', () => {
      render(<DropdownHarness />);

      expect(screen.getByText('closed')).toBeInTheDocument();

      fireEvent.click(screen.getByText('toggle'));
      expect(screen.getByText('open')).toBeInTheDocument();

      fireEvent.mouseDown(screen.getByTestId('outside'));
      expect(screen.getByText('closed')).toBeInTheDocument();
    });

    it('closes on Escape key', () => {
      render(<DropdownHarness />);

      fireEvent.click(screen.getByText('toggle'));
      expect(screen.getByText('open')).toBeInTheDocument();

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.getByText('closed')).toBeInTheDocument();
    });

    it('respects closeOnOutsideClick=false', () => {
      render(<DropdownHarness closeOnOutsideClick={false} />);

      fireEvent.click(screen.getByText('toggle'));
      expect(screen.getByText('open')).toBeInTheDocument();

      fireEvent.mouseDown(screen.getByTestId('outside'));
      expect(screen.getByText('open')).toBeInTheDocument();
    });
  });
});

describe('usePortalPopoverRuntime', () => {
  interface Position {
    top: number;
    left: number;
  }

  const createFixtureElements = () => {
    const anchor = document.createElement('button');
    const popover = document.createElement('div');
    document.body.appendChild(anchor);
    document.body.appendChild(popover);
    return { anchor, popover };
  };

  afterEach(() => {
    document.body.innerHTML = '';
  });

  describe('usePortalPopoverRuntime', () => {
    it('updates position on open and window resize', () => {
      const { anchor, popover } = createFixtureElements();
      const resolvePosition = vi.fn<() => Position | null>(() => ({ top: 12, left: 24 }));

      renderHook(() => {
        const anchorRef = useRef<HTMLElement | null>(anchor);
        const popoverRef = useRef<HTMLElement | null>(popover);
        return usePortalPopoverRuntime({
          isOpen: true,
          anchorRef,
          popoverRef,
          initialPosition: { top: 0, left: 0 },
          resolvePosition,
          onClose: vi.fn(),
        });
      });

      const initialCalls = resolvePosition.mock.calls.length;
      expect(initialCalls).toBeGreaterThan(0);

      act(() => {
        window.dispatchEvent(new Event('resize'));
      });

      expect(resolvePosition.mock.calls.length).toBeGreaterThan(initialCalls);
    });

    it('closes on outside click but not when clicking anchor or popover', () => {
      const { anchor, popover } = createFixtureElements();
      const onClose = vi.fn();
      const resolvePosition = vi.fn<() => Position | null>(() => ({ top: 1, left: 1 }));

      renderHook(() => {
        const anchorRef = useRef<HTMLElement | null>(anchor);
        const popoverRef = useRef<HTMLElement | null>(popover);
        return usePortalPopoverRuntime({
          isOpen: true,
          anchorRef,
          popoverRef,
          initialPosition: { top: 0, left: 0 },
          resolvePosition,
          onClose,
        });
      });

      fireEvent.mouseDown(anchor);
      fireEvent.mouseDown(popover);
      expect(onClose).not.toHaveBeenCalled();

      fireEvent.mouseDown(document.body);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('ignores scroll events inside popover and closes on outside scroll', () => {
      const { anchor, popover } = createFixtureElements();
      const onClose = vi.fn();
      const resolvePosition = vi.fn<() => Position | null>(() => ({ top: 1, left: 1 }));

      renderHook(() => {
        const anchorRef = useRef<HTMLElement | null>(anchor);
        const popoverRef = useRef<HTMLElement | null>(popover);
        return usePortalPopoverRuntime({
          isOpen: true,
          anchorRef,
          popoverRef,
          initialPosition: { top: 0, left: 0 },
          resolvePosition,
          onClose,
        });
      });

      act(() => {
        popover.dispatchEvent(new Event('scroll', { bubbles: true }));
      });
      expect(onClose).not.toHaveBeenCalled();

      act(() => {
        window.dispatchEvent(new Event('scroll'));
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it('closes on Escape key', () => {
      const { anchor, popover } = createFixtureElements();
      const onClose = vi.fn();
      const resolvePosition = vi.fn<() => Position | null>(() => ({ top: 1, left: 1 }));

      renderHook(() => {
        const anchorRef = useRef<HTMLElement | null>(anchor);
        const popoverRef = useRef<HTMLElement | null>(popover);
        return usePortalPopoverRuntime({
          isOpen: true,
          anchorRef,
          popoverRef,
          initialPosition: { top: 0, left: 0 },
          resolvePosition,
          onClose,
        });
      });

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });
});

describe('UserAvatarPanel', () => {
  const renderModal = () => {
    const onSelectPreset = vi.fn(async () => undefined);
    const onClose = vi.fn();
    render(
      <UserAvatarPanel
        userLabel="enfermera@hospital.cl"
        onClose={onClose}
        onUpload={vi.fn()}
        onSelectPreset={onSelectPreset}
        onRemove={vi.fn()}
      />
    );
    return { onSelectPreset, onClose };
  };

  describe('UserAvatarPanel preset icons', () => {
    it('saves the icon the person chose', async () => {
      const { onSelectPreset, onClose } = renderModal();
      const save = screen.getByRole('button', { name: 'Guardar' });
      expect(save).toBeDisabled();

      fireEvent.click(screen.getByRole('button', { name: 'Corazón' }));
      expect(screen.getByRole('button', { name: 'Corazón' })).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      fireEvent.click(save);

      await waitFor(() => expect(onSelectPreset).toHaveBeenCalledWith('corazon'));
      await waitFor(() => expect(onClose).toHaveBeenCalled());
    });

    it('keeps the modal open and explains when the icon cannot be saved', async () => {
      const { onSelectPreset, onClose } = renderModal();
      onSelectPreset.mockRejectedValueOnce(new Error('No se pudo guardar el ícono.'));

      fireEvent.click(screen.getByRole('button', { name: 'Sol' }));
      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));

      expect(await screen.findByText('No se pudo guardar el ícono.')).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('ships a file for every icon', () => {
      for (const preset of USER_AVATAR_PRESETS) {
        expect(existsSync(`public${preset.url}`)).toBe(true);
      }
    });

    it('ignores stale image preparation when the user switches to a preset before cropping finishes', async () => {
      let resolveCropped!: (file: File) => void;
      vi.spyOn(avatarImageController, 'createCenteredAvatarFile').mockReturnValueOnce(
        new Promise<File>(resolve => {
          resolveCropped = resolve;
        })
      );
      const createObjectUrlSpy = vi
        .spyOn(URL, 'createObjectURL')
        .mockReturnValue('blob:stale-avatar-preview');
      const revokeObjectUrlSpy = vi
        .spyOn(URL, 'revokeObjectURL')
        .mockImplementation(() => undefined);

      const { onSelectPreset } = renderModal();
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement;
      const rawFile = new File(['raw'], 'avatar.png', { type: 'image/png' });

      fireEvent.change(fileInput, { target: { files: [rawFile] } });
      fireEvent.click(screen.getByRole('button', { name: 'Corazón' }));

      await act(async () => {
        resolveCropped(new File(['cropped'], 'avatar-cropped.png', { type: 'image/png' }));
      });

      expect(createObjectUrlSpy).not.toHaveBeenCalled();
      expect(revokeObjectUrlSpy).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole('button', { name: 'Guardar' }));
      await waitFor(() => expect(onSelectPreset).toHaveBeenCalledWith('corazon'));
    });
  });
});
