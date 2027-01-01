/**
 * DeliveryRoutePopover - Registro de Vía del Parto
 * Shows a subtle icon next to diagnosis for Ginecobstetricia patients
 * that opens a popover to record delivery route (Vaginal/Cesárea) and date.
 * Uses React Portal to escape ANY parent clipping and transform constraints.
 */

import { Suspense } from 'react';
import { createPortal } from 'react-dom';
import { HeartPulse } from 'lucide-react';
import clsx from 'clsx';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';
import {
  buildCesareanLaborButtonModels,
  buildDeliveryRouteButtonModels,
  resolveHasPersistedDeliveryRoute,
  resolveDeliveryRouteIconColor,
  resolveDeliveryRouteTitle,
} from '@/features/census/controllers/deliveryRoutePopoverController';
import { useObstetricPopover } from './useObstetricPopover';
import {
  useDeliveryRoutePopoverState,
  type DeliveryRouteFields,
} from './useDeliveryRoutePopoverState';
import { LAYER_Z_INDEX } from '@/shared/ui/layering';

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
