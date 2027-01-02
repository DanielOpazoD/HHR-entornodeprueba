/**
 * DeliveryRoutePopover - Registro de Vía del Parto
 * Shows a subtle icon next to diagnosis for Ginecobstetricia patients
 * that opens a popover to record delivery route (Vaginal/Cesárea) and date.
 * Uses React Portal to escape ANY parent clipping and transform constraints.
 */

import type { CesareanLabor, DeliveryRoute } from '@/types/domain/patient';
import { MouseEvent, Suspense, useCallback, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HeartPulse } from 'lucide-react';
import clsx from 'clsx';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import {
  buildCesareanLaborButtonModels,
  buildDeliveryRouteButtonModels,
  buildDeliveryRouteDraft,
  canSaveDeliveryRouteDraft,
  normalizeDeliveryCesareanLabor,
  normalizeDeliveryRouteDate,
  resolveDeliveryRouteIconColor,
  resolveDeliveryRoutePopoverPosition,
  resolveDeliveryRoutePopoverToggle,
  resolveDeliveryRouteTitle,
  resolveHasPersistedDeliveryRoute,
  type DeliveryRoutePopoverDraft,
} from '@/features/census/controllers/deliveryRoutePopoverController';
import { usePortalPopoverRuntime } from '@/hooks/usePortalPopoverRuntime';
import { defaultBrowserWindowRuntime } from '@/shared/runtime/browserWindowRuntimeCore';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

export interface DeliveryRouteFields {
  deliveryRoute?: DeliveryRoute;
  deliveryDate?: string;
  deliveryCesareanLabor?: CesareanLabor;
  onSave: (
    route: DeliveryRoute | undefined,
    date: string | undefined,
    cesareanLabor: CesareanLabor | undefined
  ) => void;
}

export const useDeliveryRoutePopoverState = ({
  deliveryRoute,
  deliveryDate,
  deliveryCesareanLabor,
  onSave,
}: DeliveryRouteFields) => {
  const persisted = buildDeliveryRouteDraft(deliveryRoute, deliveryDate, deliveryCesareanLabor);
  const [draft, setDraft] = useState<DeliveryRoutePopoverDraft | null>(null);
  const selected = draft ?? persisted;
  const { selectedRoute, selectedDate, selectedCesareanLabor } = selected;
  return {
    ...selected,
    canSave: canSaveDeliveryRouteDraft(selectedRoute, selectedCesareanLabor),
    setSelectedRoute(route?: DeliveryRoute) {
      setDraft(previous => {
        const base = previous ?? persisted;
        return buildDeliveryRouteDraft(route, base.selectedDate, base.selectedCesareanLabor);
      });
    },
    setSelectedDate(selectedDate: string) {
      setDraft(previous => ({ ...(previous ?? persisted), selectedDate }));
    },
    setSelectedCesareanLabor(selectedCesareanLabor?: CesareanLabor) {
      setDraft(previous => ({ ...(previous ?? persisted), selectedCesareanLabor }));
    },
    resetFromPersisted: () => setDraft(null),
    saveAndClose(close: () => void) {
      onSave(
        selectedRoute,
        normalizeDeliveryRouteDate(selectedDate),
        normalizeDeliveryCesareanLabor(selectedRoute, selectedCesareanLabor)
      );
      close();
    },
    clearAndClose(close: () => void) {
      setDraft(buildDeliveryRouteDraft());
      onSave(undefined, undefined, undefined);
      close();
    },
  };
};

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

const LazyDeliveryRoutePopoverPanel = lazyWithRetry(() =>
  import('@/features/census/components/patient-row/DeliveryRoutePopoverPanel').then(module => ({
    default: module.DeliveryRoutePopoverPanel,
  }))
);

export const DeliveryRoutePopover = ({
  disabled = false,
  ...fields
}: DeliveryRouteFields & { disabled?: boolean }) => {
  const { deliveryRoute, deliveryDate, deliveryCesareanLabor } = fields;
  const draft = useDeliveryRoutePopoverState(fields);
  const { isOpen, buttonRef, popoverRef, position, closePopover, togglePopover } =
    useObstetricPopover({ disabled, panelWidth: 224, onOpen: draft.resetFromPersisted });
  const hasPersistedData = resolveHasPersistedDeliveryRoute(deliveryRoute);

  return (
    <div className="inline-flex items-center">
      <button
        type="button"
        ref={buttonRef}
        onClick={togglePopover}
        disabled={disabled}
        className={clsx(
          'p-0.5 rounded transition-all duration-200',
          disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-slate-100',
          resolveDeliveryRouteIconColor(hasPersistedData, deliveryRoute)
        )}
        title={resolveDeliveryRouteTitle(deliveryRoute, deliveryDate, deliveryCesareanLabor)}
      >
        <HeartPulse size={14} />
      </button>

      {isOpen &&
        createPortal(
          <div
            ref={popoverRef}
            className="fixed"
            style={{
              top: position.top,
              left: position.left,
              zIndex: LAYER_Z_INDEX.pagePopover,
            }}
            onClick={e => e.stopPropagation()}
          >
            <Suspense fallback={null}>
              <LazyDeliveryRoutePopoverPanel
                selectedRoute={draft.selectedRoute}
                selectedDate={draft.selectedDate}
                canSave={draft.canSave}
                hasPersistedData={hasPersistedData}
                routeButtonModels={buildDeliveryRouteButtonModels(draft.selectedRoute)}
                cesareanLaborButtonModels={buildCesareanLaborButtonModels(
                  draft.selectedCesareanLabor
                )}
                onClose={closePopover}
                onRouteSelect={draft.setSelectedRoute}
                onCesareanLaborSelect={draft.setSelectedCesareanLabor}
                onDateChange={draft.setSelectedDate}
                onClear={() => draft.clearAndClose(closePopover)}
                onSave={() => draft.saveAndClose(closePopover)}
              />
            </Suspense>
          </div>,
          document.body
        )}
    </div>
  );
};
