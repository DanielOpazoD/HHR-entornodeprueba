import React from 'react';
import type { CensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import { OperationalSyncBanner } from '@/components/ui/OperationalSyncBanner';

interface CensusOperationalStateBannerProps {
  state: CensusOperationalState;
}

export const CensusOperationalStateBanner: React.FC<CensusOperationalStateBannerProps> = ({
  state,
}) => (
  <OperationalSyncBanner
    visible={state.shouldShowBanner}
    label={state.label}
    message={state.message}
    severity={state.severity}
    phase={state.phase}
    showLocalQueueAction={state.phase === 'error'}
    testId="census-operational-state-banner"
  />
);
