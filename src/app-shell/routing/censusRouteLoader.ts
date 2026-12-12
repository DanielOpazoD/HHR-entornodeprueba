import { createComponentLoader } from '@/components/ui/createComponentLoader';

export const { load: loadCensusRouteView, useLoaded: useLoadedCensusRouteView } =
  createComponentLoader(() => import('./CensusRouteView').then(module => module.CensusRouteView));
