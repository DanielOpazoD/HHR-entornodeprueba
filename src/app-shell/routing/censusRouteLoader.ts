import { createRouteLoader } from './createRouteLoader';

export const { load: loadCensusRouteView, useLoaded: useLoadedCensusRouteView } = createRouteLoader(
  () => import('./CensusRouteView').then(module => module.CensusRouteView)
);
