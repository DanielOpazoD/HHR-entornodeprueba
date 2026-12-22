import React from 'react';
import type { CensusOperationalState } from '@/features/census/controllers/censusOperationalStateController';
import { OperationalSyncBanner } from '@/components/ui/OperationalSyncBanner';

interface CensusOperationalStateBannerProps {
  state: CensusOperationalState;
  hasSyncIndicator?: boolean;
}

export const CensusOperationalStateBanner: React.FC<CensusOperationalStateBannerProps> = ({
  state,
  hasSyncIndicator = true,
}) => (
  <OperationalSyncBanner
    visible={state.shouldShowBanner && !(hasSyncIndicator && state.phase === 'error')}
    label={state.label}
    message={state.message}
    severity={state.severity}
    phase={state.phase}
    testId="census-operational-state-banner"
  />
);
