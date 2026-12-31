import React from 'react';
import { Database, Users } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { AccessRestricted } from './internal/AccessRestricted';
import { AdminTabsShell } from './internal/AdminTabsShell';
import { DataMaintenanceView } from './DataMaintenanceView';
import { PatientMasterView } from './PatientMasterView';
import { canAccessAppModuleRoute } from '@/shared/access/operationalAccessPolicy';

export type DataTabId = 'MAINTENANCE' | 'PATIENTS';

interface DataViewProps {
  initialTabId?: DataTabId;
}

/**
 * Datos y recuperación: restauración de un día, respaldo/importación local JSON e índice maestro
 * de pacientes (acceso avanzado). Preserva compatibilidad con deep links directos.
 */
export const DataView: React.FC<DataViewProps> = ({ initialTabId }) => {
  const { role } = useAuth();

  if (!canAccessAppModuleRoute({ role, module: 'DATA' })) {
    return <AccessRestricted />;
  }

  return (
    <AdminTabsShell
      title="Datos y recuperación"
      icon={Database}
      initialTabId={initialTabId}
      tabs={[
        {
          id: 'MAINTENANCE',
          label: 'Restauración y JSON',
          icon: Database,
          content: <DataMaintenanceView />,
        },
        {
          id: 'PATIENTS',
          label: 'Base de pacientes',
          icon: Users,
          content: <PatientMasterView />,
        },
      ]}
    />
  );
};
