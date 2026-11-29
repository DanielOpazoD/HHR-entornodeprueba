import { createCachedRuntimeLoader } from '@/services/runtime/createCachedRuntimeLoader';

export const loadCensusRouteView = createCachedRuntimeLoader(() =>
  import('./CensusRouteView').then(module => ({ default: module.CensusRouteView }))
);
