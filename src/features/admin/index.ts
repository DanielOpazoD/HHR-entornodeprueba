/**
 * @module admin (public API)
 * @description Public entry point for the admin feature module.
 * Other modules should import from this file, not from internal paths.
 *
 * @example
 * ```ts
 * import { AuditView, evaluateSystemHealthState } from '@/features/admin/public';
 * ```
 */

export { default as LoginAppearanceView } from './loginAppearance/LoginAppearanceView';

// ── View components ─────────────────────────────────────────────────────────
export { AdminWorkspaceLayout } from './components/AdminWorkspaceLayout';
export { AuditView } from './components/AuditView';
export { ConfigurationView } from './components/ConfigurationView';
export { DataView } from './components/DataView';
export { FunctionsTelemetryView } from './components/FunctionsTelemetryView';
export { SystemDiagnosticsView } from './components/SystemDiagnosticsView';
export { PatientMasterView } from './components/PatientMasterView';
export { DataMaintenanceView } from './components/DataMaintenanceView';
export { default as RoleManagementView } from './components/RoleManagementView';

// ── System health utilities ─────────────────────────────────────────────────
export {
  evaluateSystemHealthState,
  DEFAULT_SYSTEM_HEALTH_THRESHOLDS,
} from './components/systemHealthStatusPolicy';
export type {
  SystemHealthState,
  SystemHealthThresholds,
} from './components/systemHealthStatusPolicy';
