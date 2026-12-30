import React from 'react';
import { Activity, AlertTriangle, BarChart3, Radar, ShieldAlert } from 'lucide-react';
import { AdminTabsShell } from './internal/AdminTabsShell';
import { FunctionsTelemetryView } from './FunctionsTelemetryView';
import { LocalErrorLogsView } from './LocalErrorLogsView';
import { SyncIncidentsView } from './SyncIncidentsView';
import { SystemHealthDashboard } from './SystemHealthDashboard';

export type DiagnosticsTabId = 'SYNC_INCIDENTS' | 'USERS_HEALTH' | 'SERVICES' | 'LOCAL_ERRORS';

interface SystemDiagnosticsViewProps {
  initialTabId?: DiagnosticsTabId;
}

/**
 * Observabilidad y soporte técnico: incidentes de sincronización Eloísa–HHR, estado de equipos,
 * servicios externos y errores locales del navegador.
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
      {
        id: 'LOCAL_ERRORS',
        label: 'Errores locales',
        icon: AlertTriangle,
        content: <LocalErrorLogsView />,
      },
    ]}
  />
);
