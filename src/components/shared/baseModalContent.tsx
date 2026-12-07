import React from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import type { BaseModalProps } from '@/components/shared/baseModalContracts';
import { sizeClasses, type ModalSize } from '@/components/shared/baseModalStyles';
import {
  BaseModalBackdrop,
  BaseModalBody,
  BaseModalHeader,
} from '@/components/shared/baseModalLayout';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';

export const shouldCloseBaseModalFromBackdropClick = ({
  closeOnBackdrop,
  target,
  currentTarget,
}: {
  closeOnBackdrop: boolean;
  target: EventTarget | null;
  currentTarget: EventTarget | null;
}): boolean => closeOnBackdrop && target === currentTarget;

export const resolveBaseModalContainerClassName = ({
  scrollableBody,
  variant,
  size,
  className,
}: {
  scrollableBody: boolean;
  variant: 'glass' | 'white';
  size: ModalSize;
  className?: string;
}): string =>
  clsx(
    'rounded-2xl shadow-2xl w-full animate-scale-in overflow-hidden',
    !scrollableBody && 'mx-auto my-4',
    variant === 'white' ? 'bg-white border border-slate-200' : 'glass border border-white/40',
    sizeClasses[size],
    className
  );

export const BaseModalContent: React.FC<BaseModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  icon,
  size = 'md',
  children,
  className,
  closeOnBackdrop = true,
  showCloseButton = true,
  headerIconColor = 'text-accent-600',
  variant = 'white',
  printable = false,
  initialFocusRef,
  headerActions,
  bodyClassName,
  backdropZIndex,
  scrollableBody = true,
  dataModule,
  dataTestId,
}) => {
  const titleId = React.useId();
  const { modalRef } = useBaseModalLifecycle({ isOpen, onClose, onConfirm, initialFocusRef });

  if (!isOpen) return null;

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (
      shouldCloseBaseModalFromBackdropClick({
        closeOnBackdrop,
        target: e.target,
        currentTarget: e.currentTarget,
      })
    ) {
      onClose();
    }
  };

  const modalContent = (
    <BaseModalBackdrop
      printable={printable}
      scrollableBody={scrollableBody}
      zIndex={backdropZIndex}
      onClick={handleBackdropClick}
    >
      <div
        ref={modalRef}
        data-module={dataModule}
        data-testid={dataTestId}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={resolveBaseModalContainerClassName({
          scrollableBody,
          variant,
          size,
          className,
        })}
        onMouseDown={event => event.stopPropagation()}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Escape' && !event.defaultPrevented) {
            event.preventDefault();
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <BaseModalHeader
          titleId={titleId}
          title={title}
          icon={icon}
          onClose={onClose}
          showCloseButton={showCloseButton}
          headerIconColor={headerIconColor}
          variant={variant}
          headerActions={headerActions}
        />
        <BaseModalBody scrollableBody={scrollableBody} bodyClassName={bodyClassName}>
          {children}
        </BaseModalBody>
      </div>
    </BaseModalBackdrop>
  );

  if (typeof document === 'undefined' || !document.body) {
    return null;
  }

  return createPortal(modalContent, document.body);
};
