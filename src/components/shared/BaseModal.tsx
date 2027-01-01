/**
 * BaseModal Component
 *
 * Reusable modal shell providing consistent styling, backdrop/Escape/Confirm
 * handling, header with title & close button, scrollable body, ModalSection and ModalFooter.
 */

import React from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import clsx from 'clsx';
import { buttonClassName } from '@/components/ui/base/buttonStyles';
import {
  PANEL_HEADER_CLASS,
  PANEL_ICON_CLASS,
  PANEL_TITLE_CLASS,
} from '@/components/ui/base/panelStyles';
import { useBaseModalLifecycle } from '@/hooks/useBaseModalLifecycle';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

export type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '5xl' | 'full';

const sizeClasses: Record<ModalSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '3xl': 'max-w-3xl',
  '5xl': 'max-w-5xl',
  full: 'max-w-[95vw]',
};

type ModalSectionVariant = 'default' | 'success' | 'warning' | 'info' | 'danger';

const modalSectionVariantClasses: Record<
  ModalSectionVariant,
  { border: string; title: string; desc: string }
> = {
  default: { border: 'border-slate-200', title: 'text-slate-800', desc: 'text-slate-500' },
  success: { border: 'border-emerald-200', title: 'text-emerald-800', desc: 'text-emerald-700/80' },
  warning: { border: 'border-amber-200', title: 'text-amber-800', desc: 'text-amber-700/80' },
  info: { border: 'border-teal-200', title: 'text-teal-800', desc: 'text-teal-700/80' },
  danger: { border: 'border-red-200', title: 'text-red-800', desc: 'text-red-700/80' },
};

export interface BaseModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Optional: Enter (outside a textarea/button/select) confirms — "grabar/aceptar". */
  onConfirm?: () => void;
  title: React.ReactNode;
  icon?: React.ReactNode;
  size?: ModalSize;
  children: React.ReactNode;
  className?: string;
  closeOnBackdrop?: boolean;
  showCloseButton?: boolean;
  headerIconColor?: string;
  printable?: boolean;
  initialFocusRef?: React.RefObject<HTMLElement | null>;
  headerActions?: React.ReactNode;
  bodyClassName?: string;
  /** Capa del velo; por defecto `LAYER_Z_INDEX.modal`, sobre paneles laterales y desplegables de página. */
  backdropZIndex?: number;
  scrollableBody?: boolean;
  /** Keeps dialog DOM mounted while hiding backdrop/surface and releasing scroll/focus lock. */
  minimized?: boolean;
  dataModule?: string;
  dataTestId?: string;
}

export interface ModalSectionProps {
  title: React.ReactNode;
  icon?: React.ReactNode;
  description?: React.ReactNode;
  children: React.ReactNode;
  variant?: ModalSectionVariant;
  className?: string;
}

export const ModalSection: React.FC<ModalSectionProps> = ({
  title,
  icon,
  description,
  children,
  variant = 'default',
  className,
}) => {
  const colors = modalSectionVariantClasses[variant];

  return (
    <div className={clsx('bg-slate-50/50 border p-3.5 rounded-lg', colors.border, className)}>
      <h4 className={clsx('text-xs font-semibold flex items-center gap-2 mb-1.5', colors.title)}>
        {icon}
        {title}
      </h4>
      {description && (
        <p className={clsx('text-xs mb-3 leading-relaxed', colors.desc)}>{description}</p>
      )}
      {children}
    </div>
  );
};

export interface ModalFooterProps {
  /** Shows «Cancelar» as a ghost button just left of the primary action. */
  onCancel?: () => void;
  cancelLabel?: React.ReactNode;
  cancelDisabled?: boolean;
  /** Optional destructive or secondary action, pinned to the left. */
  start?: React.ReactNode;
  /** The primary action, on the right. */
  children?: React.ReactNode;
  className?: string;
}

export const ModalFooter: React.FC<ModalFooterProps> = ({
  onCancel,
  cancelLabel = 'Cancelar',
  cancelDisabled = false,
  start,
  children,
  className,
}) => (
  <div
    className={clsx(
      'flex flex-wrap items-center justify-end gap-2 border-t border-slate-100 pt-3',
      className
    )}
  >
    {start && <div className="mr-auto flex flex-wrap items-center gap-2">{start}</div>}
    {onCancel && (
      <button
        type="button"
        onClick={onCancel}
        disabled={cancelDisabled}
        className={buttonClassName('ghost')}
      >
        {cancelLabel}
      </button>
    )}
    {children}
  </div>
);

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
  size,
  className,
}: {
  scrollableBody: boolean;
  size: ModalSize;
  className?: string;
}): string =>
  clsx(
    'rounded-xl shadow-[0_20px_50px_-12px_rgba(15,23,42,0.22)] ring-1 ring-slate-900/5 w-full animate-scale-in overflow-hidden bg-white border border-slate-200',
    !scrollableBody && 'mx-auto my-4',
    sizeClasses[size],
    className
  );

interface BaseModalBackdropProps {
  printable: boolean;
  scrollableBody: boolean;
  hidden?: boolean;
  zIndex?: number;
  onClick: (event: React.MouseEvent<HTMLDivElement>) => void;
  children: React.ReactNode;
}

export const BaseModalBackdrop: React.FC<BaseModalBackdropProps> = ({
  printable,
  scrollableBody,
  hidden = false,
  zIndex = LAYER_Z_INDEX.modal,
  onClick,
  children,
}) => (
  <div
    data-printable-modal-root={printable ? '' : undefined}
    hidden={hidden}
    inert={hidden || undefined}
    className={clsx(
      'fixed inset-0 bg-slate-900/30 backdrop-blur-[2px] animate-fade-in',
      hidden
        ? 'hidden'
        : scrollableBody
          ? 'flex items-center justify-center p-4'
          : 'overflow-y-auto p-4',
      !printable && 'print:hidden'
    )}
    style={{ isolation: 'isolate', zIndex }}
    onClick={onClick}
  >
    {children}
  </div>
);

export const BaseModal: React.FC<BaseModalProps> = ({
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
  printable = false,
  initialFocusRef,
  headerActions,
  bodyClassName,
  backdropZIndex,
  scrollableBody = true,
  minimized = false,
  dataModule,
  dataTestId,
}) => {
  const titleId = React.useId();
  const { modalRef } = useBaseModalLifecycle({
    isOpen: isOpen && !minimized,
    onClose,
    onConfirm,
    initialFocusRef,
  });

  if (!isOpen) return null;

  const handleBackdropClick = (e: React.MouseEvent<HTMLDivElement>) => {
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
      hidden={minimized}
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
        className={resolveBaseModalContainerClassName({ scrollableBody, size, className })}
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
        <div
          className={clsx(PANEL_HEADER_CLASS, 'px-4 sticky top-0 z-10 bg-white border-slate-100')}
        >
          <h3 id={titleId} className={`${PANEL_TITLE_CLASS} flex items-center gap-2`}>
            {/* One header pattern: the tool's icon, in its own colour, on a neutral badge. */}
            {icon && <span className={clsx(PANEL_ICON_CLASS, headerIconColor)}>{icon}</span>}
            <span className="min-w-0 break-words">{title}</span>
          </h3>
          <div className="ml-auto flex min-w-0 flex-wrap items-center gap-2">
            {headerActions && (
              <div className="flex min-w-0 flex-wrap items-center gap-2">{headerActions}</div>
            )}
            {showCloseButton && (
              <button
                onClick={onClose}
                type="button"
                className={buttonClassName('ghost', 'icon', 'shrink-0')}
                aria-label="Cerrar modal"
              >
                <X size={18} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        <div
          className={clsx(
            scrollableBody
              ? bodyClassName && /\bmax-h-/.test(bodyClassName)
                ? 'overflow-y-auto'
                : 'max-h-[75vh] overflow-y-auto'
              : 'overflow-visible',
            bodyClassName || 'px-5 py-4 space-y-4'
          )}
        >
          {children}
        </div>
      </div>
    </BaseModalBackdrop>
  );

  if (typeof document === 'undefined' || !document.body) {
    return null;
  }

  return createPortal(modalContent, document.body);
};

export default BaseModal;
