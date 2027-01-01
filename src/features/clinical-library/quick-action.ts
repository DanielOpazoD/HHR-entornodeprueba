// Barrel liviano para el shell autenticado: el panel y las planillas se cargan al abrirlos.
export {
  ClinicalLibraryDrawerHost,
  ClinicalLibraryQuickAction,
} from './components/ClinicalLibraryQuickAction';

export const loadPatientCnafDialog = () => import('./PatientCnafDialog');
