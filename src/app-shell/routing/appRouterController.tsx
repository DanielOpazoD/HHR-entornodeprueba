import React from 'react';
import type { ModuleType } from '@/constants/navigationConfig';
import type { UserRole } from '@/context';
import type { UseUIStateReturn } from '@/hooks/useUIState';
import {
  AnalyticsView,
  AdmissionAuditView,
  AuditDocumentsView,
  AuditView,
  BackupFilesView,
  CensusView,
  CommunicationsView,
  ConfigurationView,
  CudyrView,
  DataMaintenanceView,
  DataView,
  FunctionsTelemetryView,
  HandoffView,
  PatientMasterView,
  ReminderAdminView,
  RoleManagementView,
  SystemDiagnosticsView,
} from '@/app-shell/routing/LazyViews';
import {
  canAccessAppModuleRoute,
  canEditAppModule,
  getVisibleAppModules,
} from '@/shared/access/operationalAccessPolicy';
import { resolveSpecialistCensusAccessProfile } from '@/shared/access/specialistAccessPolicy';
import { isE2EEditableRecordOverrideEnabled } from '@/shared/runtime/e2eRuntime';

export interface AppRouterResolvedContext {
  censusAccessProfile: ReturnType<typeof resolveSpecialistCensusAccessProfile>;
  visibleModules: ModuleType[];
  e2eEditableOverride: boolean;
}

export interface AppRouterShellState {
  selectedDay: number;
  selectedMonth: number;
  currentDateString: string;
  role: UserRole;
  showBedManagerModal: boolean;
  onCloseBedManagerModal: () => void;
  onOpenCensusDate?: (date: string) => void;
}

interface SimpleModuleRouteDefinition {
  module: ModuleType;
  sectionName: string;
  render: () => React.ReactNode;
}

export interface CoreModuleRouteRenderParams {
  ui: UseUIStateReturn;
  selectedDay: number;
  selectedMonth: number;
  currentDateString: string;
  showBedManagerModal: boolean;
  onCloseBedManagerModal: () => void;
  onOpenCensusDate?: (date: string) => void;
  resolveReadOnly: (module: ModuleType) => boolean;
  censusAccessProfile: AppRouterResolvedContext['censusAccessProfile'];
  canOpenMedicalHandoff: boolean;
}

export interface CoreModuleRouteDefinition {
  module: ModuleType;
  sectionName: string;
  render: (params: CoreModuleRouteRenderParams) => React.ReactNode;
}

const SIMPLE_MODULE_ROUTE_DEFINITIONS: readonly SimpleModuleRouteDefinition[] = [
  {
    module: 'ADMISSION_AUDIT',
    sectionName: 'Ingresos médicos',
    render: () => <AdmissionAuditView />,
  },
  {
    module: 'AUDIT',
    sectionName: 'Auditoría',
    render: () => <AuditView />,
  },
  {
    module: 'FUNCTIONS_TELEMETRY',
    sectionName: 'Telemetría de Servicios',
    render: () => <FunctionsTelemetryView />,
  },
  {
    module: 'CONFIGURATION',
    sectionName: 'Configuración',
    render: () => <ConfigurationView />,
  },
  {
    module: 'DATA',
    sectionName: 'Datos',
    render: () => <DataView />,
  },
  {
    module: 'COMMUNICATIONS',
    sectionName: 'Comunicación',
    render: () => <CommunicationsView />,
  },
  {
    module: 'DIAGNOSTICS',
    sectionName: 'Diagnóstico del Sistema',
    render: () => <SystemDiagnosticsView />,
  },
  {
    module: 'BACKUP_FILES',
    sectionName: 'Respaldos',
    render: () => <BackupFilesView backupType="handoff" />,
  },
  {
    module: 'PATIENT_MASTER_INDEX',
    sectionName: 'Base de Pacientes',
    render: () => <PatientMasterView />,
  },
  {
    module: 'DATA_MAINTENANCE',
    sectionName: 'Mantenimiento de Datos',
    render: () => <DataMaintenanceView />,
  },
  {
    module: 'ROLE_MANAGEMENT',
    sectionName: 'Gestión de Roles',
    render: () => <RoleManagementView />,
  },
  {
    module: 'REMINDERS',
    sectionName: 'Avisos al Personal',
    render: () => <ReminderAdminView />,
  },
  {
    module: 'AUDIT_DOCUMENTS',
    sectionName: 'Documentos para auditoría',
    render: () => <AuditDocumentsView />,
  },
];

export const CORE_MODULE_ROUTE_DEFINITIONS: readonly CoreModuleRouteDefinition[] = [
  {
    module: 'CENSUS',
    sectionName: 'Censo',
    render: ({
      selectedDay,
      selectedMonth,
      currentDateString,
      showBedManagerModal,
      onCloseBedManagerModal,
      onOpenCensusDate,
      resolveReadOnly,
      censusAccessProfile,
      canOpenMedicalHandoff,
    }) => (
      <CensusView
        selectedDay={selectedDay}
        selectedMonth={selectedMonth}
        currentDateString={currentDateString}
        showBedManagerModal={showBedManagerModal}
        onCloseBedManagerModal={onCloseBedManagerModal}
        onOpenCensusDate={onOpenCensusDate}
        canOpenMedicalHandoffSpreadsheet={canOpenMedicalHandoff}
        readOnly={resolveReadOnly('CENSUS')}
        accessProfile={censusAccessProfile}
      />
    ),
  },
  {
    module: 'ANALYTICS',
    sectionName: 'Estadísticas MINSAL/DEIS',
    render: ({ onOpenCensusDate }) => <AnalyticsView onOpenCensusDate={onOpenCensusDate} />,
  },
  {
    module: 'CUDYR',
    sectionName: 'CUDYR',
    render: ({ ui, resolveReadOnly, currentDateString }) => (
      <CudyrView ui={ui} readOnly={resolveReadOnly('CUDYR')} currentDate={currentDateString} />
    ),
  },
  {
    module: 'NURSING_HANDOFF',
    sectionName: 'Entrega Enfermería',
    render: ({ ui, resolveReadOnly }) => (
      <HandoffView ui={ui} readOnly={resolveReadOnly('NURSING_HANDOFF')} />
    ),
  },
];

export const resolveAppRouterContext = (role: UserRole): AppRouterResolvedContext => ({
  censusAccessProfile: resolveSpecialistCensusAccessProfile(role),
  visibleModules: getVisibleAppModules(role),
  e2eEditableOverride: isE2EEditableRecordOverrideEnabled(),
});

export const resolveModuleReadOnly = ({
  role,
  module,
  e2eEditableOverride,
}: {
  role: UserRole;
  module: ModuleType;
  e2eEditableOverride: boolean;
}): boolean => !canEditAppModule(role, module) && !e2eEditableOverride;

export const resolveCoreModuleRoute = (
  currentModule: ModuleType
): CoreModuleRouteDefinition | null =>
  CORE_MODULE_ROUTE_DEFINITIONS.find(route => route.module === currentModule) ?? null;

export const resolveSimpleModuleRoute = ({
  currentModule,
  role,
  visibleModules,
}: {
  currentModule: ModuleType;
  role: UserRole;
  visibleModules: readonly ModuleType[];
}): SimpleModuleRouteDefinition | null => {
  const route = SIMPLE_MODULE_ROUTE_DEFINITIONS.find(
    candidate => candidate.module === currentModule
  );
  if (!route || !canAccessAppModuleRoute({ role, module: currentModule, visibleModules })) {
    return null;
  }
  return route;
};
