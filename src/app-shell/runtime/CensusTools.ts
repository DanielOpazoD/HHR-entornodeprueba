import { createContext, useContext } from 'react';
import { lazyWithRetry } from '@/components/ui/lazyWithRetry';

export const createCensusTools = (
  loadComponents: () => Promise<typeof import('@/features/census/public-components')>,
  loadEmail: () => Promise<typeof import('./CensusEmailRuntimeBridge')>
) => ({
  views: {
    CensusEmailConfigModal: lazyWithRetry(async () => ({
      default: (await loadComponents()).CensusEmailConfigModal,
    })),
    CensusEmailPreSendModal: lazyWithRetry(async () => ({
      default: (await loadComponents()).CensusEmailPreSendModal,
    })),
    GlobalPatientSearchModal: lazyWithRetry(async () => ({
      default: (await loadComponents()).GlobalPatientSearchModal,
    })),
  },
  loadCensusEmailRuntimeBridge: async () => (await loadEmail()).CensusEmailRuntimeBridge,
});

export const CensusTools = createContext<ReturnType<typeof createCensusTools> | null>(null);

export const useCensusTools = () => {
  const tools = useContext(CensusTools);
  if (!tools) throw new Error('Missing CensusTools provider');
  return tools;
};
