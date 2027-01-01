import { lazyWithRetry } from '@/components/ui/lazyWithRetry';

export const PatientCnafDialog = lazyWithRetry(() =>
  import('./PatientCnafDialog').then(module => ({ default: module.PatientCnafDialog }))
);

// Barrel liviano para el shell autenticado: el panel y las planillas se cargan al abrirlos.
export {
  ClinicalLibraryDrawerHost,
  ClinicalLibraryQuickAction,
} from './components/ClinicalLibraryQuickAction';
