import type { CesareanLabor, DeliveryRoute } from '@/types/domain/patient';

import { useState } from 'react';

import {
  buildDeliveryRouteDraft,
  type DeliveryRoutePopoverDraft,
  canSaveDeliveryRouteDraft,
  normalizeDeliveryCesareanLabor,
  normalizeDeliveryRouteDate,
} from '@/features/census/controllers/deliveryRoutePopoverController';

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
