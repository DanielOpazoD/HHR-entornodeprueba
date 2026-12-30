import { createContext, useContext } from 'react';

export const ClinicalDocumentsMinimizedContext = createContext(false);

export const useIsClinicalDocumentsMinimized = (): boolean =>
  useContext(ClinicalDocumentsMinimizedContext);
