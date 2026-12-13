import { useCallback, useEffect, useState } from 'react';
import type { RefObject } from 'react';

interface UsePortalPopoverRuntimeOptions<TPosition> {
  isOpen: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  popoverRef: RefObject<HTMLElement | null>;
  initialPosition: TPosition;
  resolvePosition: () => TPosition | null;
  onClose: () => void;
  closeOnOutsideClick?: boolean;
  closeOnScroll?: boolean | 'anchor-move';
  closeOnEscape?: boolean;
  repositionOnResize?: boolean;
}

interface UsePortalPopoverRuntimeResult<TPosition> {
  position: TPosition;
  updatePosition: () => void;
}

const containsTarget = (element: HTMLElement | null, target: EventTarget | null): boolean =>
  Boolean(element && target instanceof Node && element.contains(target));

export const usePortalPopoverRuntime = <TPosition>({
  isOpen,
  anchorRef,
  popoverRef,
  initialPosition,
  resolvePosition,
  onClose,
  closeOnOutsideClick = true,
  closeOnScroll = true,
  closeOnEscape = true,
  repositionOnResize = true,
}: UsePortalPopoverRuntimeOptions<TPosition>): UsePortalPopoverRuntimeResult<TPosition> => {
  const [position, setPosition] = useState<TPosition>(() => {
    if (!isOpen) {
      return initialPosition;
    }

    return resolvePosition() ?? initialPosition;
  });

  const updatePosition = useCallback(() => {
    const nextPosition = resolvePosition();
    if (nextPosition) {
      setPosition(nextPosition);
    }
  }, [resolvePosition]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    const frameId = window.requestAnimationFrame(updatePosition);

    if (!repositionOnResize) {
      return () => window.cancelAnimationFrame(frameId);
    }

    window.addEventListener('resize', updatePosition);
    return () => {
      window.cancelAnimationFrame(frameId);
      window.removeEventListener('resize', updatePosition);
    };
  }, [isOpen, repositionOnResize, updatePosition]);

  useEffect(() => {
    if (!isOpen || !closeOnOutsideClick) {
      return;
    }

    const handleClickOutside = (event: MouseEvent) => {
      if (
        containsTarget(popoverRef.current, event.target) ||
        containsTarget(anchorRef.current, event.target)
      ) {
        return;
      }
      onClose();
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [anchorRef, closeOnOutsideClick, isOpen, onClose, popoverRef]);

  useEffect(() => {
    if (!isOpen || !closeOnScroll) {
      return;
    }

    const openingRect =
      closeOnScroll === 'anchor-move' ? anchorRef.current?.getBoundingClientRect() : null;
    const handleScroll = (event: Event) => {
      if (containsTarget(popoverRef.current, event.target)) {
        return;
      }
      // Keyboard focus can scroll a table before opening and deliver the event afterwards.
      const anchor = anchorRef.current;
      if (
        openingRect &&
        anchor &&
        event.target instanceof Element &&
        event.target.contains(anchor)
      ) {
        const { left, top } = anchor.getBoundingClientRect();
        if (left === openingRect.left && top === openingRect.top) return;
      }
      onClose();
    };

    window.addEventListener('scroll', handleScroll, true);
    return () => window.removeEventListener('scroll', handleScroll, true);
  }, [anchorRef, closeOnScroll, isOpen, onClose, popoverRef]);

  useEffect(() => {
    if (!isOpen || !closeOnEscape) {
      return;
    }

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [closeOnEscape, isOpen, onClose]);

  return {
    position,
    updatePosition,
  };
};
