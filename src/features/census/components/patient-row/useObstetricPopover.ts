import { MouseEvent, useCallback, useRef, useState } from 'react';
import {
  resolveDeliveryRoutePopoverPosition,
  resolveDeliveryRoutePopoverToggle,
} from '@/features/census/controllers/deliveryRoutePopoverController';
import { usePortalPopoverRuntime } from '@/hooks/usePortalPopoverRuntime';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';

export const useObstetricPopover = ({
  disabled,
  panelWidth,
  offsetY,
  onOpen,
}: {
  disabled: boolean;
  panelWidth: number;
  offsetY?: number;
  onOpen?: () => void;
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const closePopover = useCallback(() => {
    setIsOpen(false);
  }, []);

  const resolvePopoverPosition = useCallback(() => {
    if (!buttonRef.current) {
      return null;
    }

    const rect = buttonRef.current.getBoundingClientRect();
    return resolveDeliveryRoutePopoverPosition({
      buttonRect: rect,
      panelWidth,
      offsetY,
      viewportWidth: defaultBrowserWindowRuntime.getViewportWidth(),
    });
  }, [panelWidth, offsetY]);

  const { position, updatePosition } = usePortalPopoverRuntime({
    isOpen,
    anchorRef: buttonRef,
    popoverRef,
    initialPosition: { top: 0, left: 0 },
    resolvePosition: resolvePopoverPosition,
    onClose: closePopover,
  });

  const togglePopover = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();

      const resolution = resolveDeliveryRoutePopoverToggle({ isOpen, disabled });
      if (resolution.shouldUpdatePosition) {
        onOpen?.();
        updatePosition();
      }
      setIsOpen(resolution.nextOpen);
    },
    [disabled, isOpen, onOpen, updatePosition]
  );

  return { isOpen, popoverRef, buttonRef, position, closePopover, togglePopover };
};
