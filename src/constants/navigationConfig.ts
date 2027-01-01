import { LayoutList, MessageSquare, SlidersHorizontal, LucideIcon } from 'lucide-react';

export type ModuleType =
  | 'CENSUS'
  | 'ANALYTICS'
  | 'CUDYR'
  | 'NURSING_HANDOFF'
  | 'MEDICAL_HANDOFF'
  | 'AUDIT'
  | 'PATIENT_MASTER_INDEX'
  | 'DATA_MAINTENANCE'
  | 'DIAGNOSTICS'
  | 'FUNCTIONS_TELEMETRY'
  | 'CONFIGURATION'
  | 'LOGIN_APPEARANCE'
  | 'DATA'
  | 'COMMUNICATIONS'
  | 'ROLE_MANAGEMENT'
  | 'REMINDERS'
  | 'AUDIT_DOCUMENTS'
  | 'ADMISSION_AUDIT';

export type NavActionType = 'MODULE_CHANGE';

export interface NavItemConfig {
  id: string;
  label: string;
  icon: LucideIcon;
  module?: ModuleType;
  actionType: NavActionType;
  isUtility?: boolean;
  isSystem?: boolean;
  isAdminWorkspace?: boolean;
  requiredModule?: ModuleType; // Checked against visibleModules from permissions.ts
  adminOnly?: boolean;
  excludeFromRoles?: string[];
  censusMode?: 'REGISTER' | 'ANALYTICS';
}

/**
 * Modules belonging to the unified administrative & management workspace («Gestión y Administración»).
 * Clinical modules (CENSUS, CUDYR, NURSING_HANDOFF, AUDIT_DOCUMENTS) stay outside it.
 */
export const ADMIN_WORKSPACE_MODULES: ReadonlySet<ModuleType> = new Set([
  'ANALYTICS',
  'ADMISSION_AUDIT',
  'REMINDERS',
  'COMMUNICATIONS',
  'AUDIT',
  'DIAGNOSTICS',
  'FUNCTIONS_TELEMETRY',
  'CONFIGURATION',
  'LOGIN_APPEARANCE',
  'ROLE_MANAGEMENT',
  'DATA',
  'DATA_MAINTENANCE',
  'PATIENT_MASTER_INDEX',
]);

export const isAdminWorkspaceModule = (module: ModuleType): boolean =>
  ADMIN_WORKSPACE_MODULES.has(module);

export const NAVIGATION_CONFIG: NavItemConfig[] = [
  // --- Main Clinical Tabs (NavbarTabs) ---
  {
    id: 'census',
    label: 'Censo Diario',
    icon: LayoutList,
    module: 'CENSUS',
    actionType: 'MODULE_CHANGE',
    censusMode: 'REGISTER',
    requiredModule: 'CENSUS',
  },
  {
    id: 'nursing-handoff',
    label: 'Entrega Turno Enfermería',
    icon: MessageSquare,
    module: 'NURSING_HANDOFF',
    actionType: 'MODULE_CHANGE',
    requiredModule: 'NURSING_HANDOFF',
  },
  // --- Single Admin & Management Workspace Entry (admin only) ---
  {
    id: 'admin-workspace',
    label: 'Administración',
    icon: SlidersHorizontal,
    module: 'ANALYTICS',
    actionType: 'MODULE_CHANGE',
    isAdminWorkspace: true,
    adminOnly: true,
  },
];
