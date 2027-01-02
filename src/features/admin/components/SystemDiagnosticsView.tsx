import React from 'react';
import { Activity, BarChart3, Radar, ShieldAlert } from 'lucide-react';
import { AdminTabsShell } from './internal/AdminTabsShell';
import { FunctionsTelemetryView } from './FunctionsTelemetryView';
import { SyncIncidentsView } from './SyncIncidentsView';
import { SystemHealthDashboard } from './SystemHealthDashboard';

export type DiagnosticsTabId = 'SYNC_INCIDENTS' | 'USERS_HEALTH' | 'SERVICES';

interface SystemDiagnosticsViewProps {
  initialTabId?: DiagnosticsTabId;
}

/**
 * Observabilidad y soporte técnico: incidentes de sincronización Eloísa–HHR, estado de equipos
 * y servicios externos.
 * La Auditoría clínica (Ley 20.584) vive ahora como sección principal independiente en el rail.
 */
export const SystemDiagnosticsView: React.FC<SystemDiagnosticsViewProps> = ({ initialTabId }) => (
  <AdminTabsShell
    title="Observabilidad"
    icon={Activity}
    initialTabId={initialTabId}
    tabs={[
      {
        id: 'SYNC_INCIDENTS',
        label: 'Incidentes de sync',
        icon: ShieldAlert,
        content: <SyncIncidentsView />,
      },
      {
        id: 'USERS_HEALTH',
        label: 'Estado de equipos',
        icon: BarChart3,
        content: <SystemHealthDashboard />,
      },
      {
        id: 'SERVICES',
        label: 'Servicios externos',
        icon: Radar,
        content: <FunctionsTelemetryView />,
      },
    ]}
  />
);
