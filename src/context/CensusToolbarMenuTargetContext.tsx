import { createContext, useContext } from 'react';

// The census keeps ownership and context of the entries it portals into the date-bar «⋯» menu.
// Default target: «Herramientas del día».
export const CensusToolbarMenuTargetContext = createContext<HTMLElement | null>(null);

// «Vistas clínicas» in the same menu.
export const CensusToolbarMenuViewsTargetContext = createContext<HTMLElement | null>(null);

export const useCensusToolbarMenuTarget = () => useContext(CensusToolbarMenuTargetContext);

/** Without a views section, entries fall back to the menu's default target. */
export const useCensusToolbarMenuViewsTarget = () => {
  const views = useContext(CensusToolbarMenuViewsTargetContext);
  const fallback = useContext(CensusToolbarMenuTargetContext);
  return views ?? fallback;
};
