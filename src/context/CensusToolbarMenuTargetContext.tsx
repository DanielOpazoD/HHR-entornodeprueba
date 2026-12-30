import { createContext, useContext } from 'react';

// The census keeps ownership and context of the entries it portals into the date-bar «⋯» menu
// («Herramientas del día»).
export const CensusToolbarMenuTargetContext = createContext<HTMLElement | null>(null);

export const useCensusToolbarMenuTarget = () => useContext(CensusToolbarMenuTargetContext);
