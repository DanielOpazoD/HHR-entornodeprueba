import type { ModuleType } from '@/constants/navigationConfig';
import type { UserRole } from '@/types/authRoleTypes';
import {
  ACTIONS,
  canDoAction,
  canEditModule,
  getRoleDisplayName,
  getVisibleModules,
  isAdmin,
} from '@/shared/access/rolePermissions';
import { canReadClinicalDocuments } from '@/shared/access/clinicalDocumentAccessPolicy';
import {
  isSpecialistCensusAccessProfile,
  type CensusAccessProfile,
} from '@/shared/access/censusAccessProfile';
import { isUserRole } from '@/shared/access/roleAccessMatrix';
import { isHistoricalWriteFrozenDate } from '@/shared/access/censusDayWriteAccessPolicy';
import { getPreviousDay, normalizeDateOnly } from '@/utils/clinicalDayUtils';

const ADMIN_MAINTENANCE_MODULES = new Set<ModuleType>([
  'ADMISSION_AUDIT',
  'DATA_MAINTENANCE',
  'DIAGNOSTICS',
  'PATIENT_MASTER_INDEX',
  'REMINDERS',
]);

export const canAccessSpecialAppModuleRoute = ({
  module,
  isAuditAllowed,
  canUseAdminMaintenance,
  allowRoleManagementBootstrap,
}: {
  module: ModuleType;
  isAuditAllowed: boolean;
  canUseAdminMaintenance: boolean;
  allowRoleManagementBootstrap: boolean;
}): boolean | null => {
  if (module === 'AUDIT') {
    return isAuditAllowed;
  }

  if (module === 'ROLE_MANAGEMENT') {
    return canUseAdminMaintenance || allowRoleManagementBootstrap;
  }

  if (ADMIN_MAINTENANCE_MODULES.has(module)) {
    return canUseAdminMaintenance;
  }

  return null;
};

/** The role as callers hold it, possibly free text from a stored profile. */
type SupportedRole = string | undefined;

/** Free text that is not a domain role carries no access of its own: it gets the default, like no role. */
const knownRole = (role: SupportedRole): UserRole | undefined =>
  isUserRole(role) ? role : undefined;

export const getVisibleAppModules = (role: SupportedRole): ModuleType[] =>
  getVisibleModules(knownRole(role));

export const getDefaultAppModuleForRole = (role: SupportedRole): ModuleType =>
  getVisibleAppModules(role)[0] || 'CENSUS';

export const sanitizeAppModuleForRole = (role: SupportedRole, module: ModuleType): ModuleType => {
  const visibleModules = getVisibleAppModules(role);
  return visibleModules.includes(module) ? module : getDefaultAppModuleForRole(role);
};

export const canEditAppModule = (role: SupportedRole, module: ModuleType): boolean =>
  canEditModule(knownRole(role), module);

export const canEditAnyAppModule = (role: SupportedRole): boolean =>
  getVisibleAppModules(role).some(module => canEditAppModule(role, module));

export const canAccessAppModuleRoute = ({
  role,
  module,
  visibleModules,
}: {
  role: SupportedRole;
  module: ModuleType;
  visibleModules?: readonly ModuleType[];
}): boolean => {
  const resolvedVisibleModules = visibleModules || getVisibleAppModules(role);
  if (!resolvedVisibleModules.includes(module)) {
    return false;
  }

  const specialAccess = canAccessSpecialAppModuleRoute({
    module,
    isAuditAllowed: canAccessAuditViewForRole(role),
    canUseAdminMaintenance: canUseAdminMaintenanceActions(role),
    allowRoleManagementBootstrap: role === undefined,
  });

  return specialAccess ?? true;
};

export const canReadGlobalCensusEmailRecipients = ({
  role,
  userId,
}: {
  role: SupportedRole;
  userId?: string | null;
}): boolean =>
  Boolean(userId) && (isAdmin(knownRole(role)) || role === 'nurse_hospital' || role === 'editor');

export const canManageGlobalCensusEmailRecipients = ({
  role,
  userId,
}: {
  role: SupportedRole;
  userId?: string | null;
}): boolean => Boolean(userId) && isAdmin(knownRole(role));

export const canUseAdminMaintenanceActions = (role: SupportedRole): boolean =>
  isAdmin(knownRole(role));

export const canTriggerCensusExports = ({
  role,
  accessProfile = 'default',
}: {
  role: SupportedRole;
  accessProfile?: CensusAccessProfile;
}): boolean => canEditAppModule(role, 'CENSUS') && !isSpecialistCensusAccessProfile(accessProfile);

export const canViewPatientHistoryFromRestrictedProfiles = ({
  accessProfile = 'default',
  hasRut,
}: {
  accessProfile?: CensusAccessProfile;
  hasRut: boolean;
}): boolean => !isSpecialistCensusAccessProfile(accessProfile) && hasRut;

export const canEditCudyrForDate = ({
  role,
  readOnly,
  recordDate,
  todayISO,
}: {
  role: SupportedRole;
  readOnly: boolean;
  recordDate?: string;
  todayISO?: string;
}): boolean => {
  if (readOnly) {
    return false;
  }

  const normalizedRecordDate = normalizeDateOnly(recordDate);
  const normalizedTodayISO = normalizeDateOnly(todayISO);

  if (
    normalizedRecordDate &&
    isHistoricalWriteFrozenDate(normalizedRecordDate, normalizedTodayISO)
  ) {
    return false;
  }

  if (role === 'admin') {
    return true;
  }

  if (!canDoAction(knownRole(role), ACTIONS.CUDYR_EDIT)) {
    return false;
  }

  if (!normalizedRecordDate || !normalizedTodayISO) {
    return false;
  }

  return (
    normalizedRecordDate === normalizedTodayISO ||
    normalizedRecordDate === getPreviousDay(normalizedTodayISO)
  );
};

/** Actual departure is an audited statistical correction; it does not edit the historical census. */
export const canCorrectCudyrDischarge = ({
  role,
  readOnly,
}: {
  role: SupportedRole;
  readOnly: boolean;
}): boolean => !readOnly && (role === 'admin' || role === 'nurse_hospital');

export const canOpenClinicalDocumentsFromCensus = ({
  role,
  isBlocked,
  isEmpty,
  hasPatientName,
}: {
  role: SupportedRole;
  isBlocked: boolean;
  isEmpty: boolean;
  hasPatientName: boolean;
}): boolean =>
  !isBlocked && !isEmpty && hasPatientName && canReadClinicalDocuments(knownRole(role));

export const canUseCensusUtilityActions = ({
  readOnly,
  accessProfile = 'default',
}: {
  readOnly: boolean;
  accessProfile?: CensusAccessProfile;
}): boolean => !readOnly && !isSpecialistCensusAccessProfile(accessProfile);

export const canDeleteTodayDailyRecord = (role: SupportedRole): boolean =>
  canDoAction(knownRole(role), ACTIONS.RECORD_DELETE);

export const isAdminAppRole = (role: SupportedRole): boolean => isAdmin(knownRole(role));

export const canResetOrDeleteDailyRecord = ({
  role,
  isToday,
}: {
  role: SupportedRole;
  isToday: boolean;
}): boolean => isAdminAppRole(role) || (isToday && canDeleteTodayDailyRecord(role));

export const canAccessAuditViewForRole = (role: SupportedRole): boolean =>
  getVisibleAppModules(role).includes('AUDIT') && canDoAction(knownRole(role), ACTIONS.AUDIT_READ);

export const canAccessAuditSensitivePanelsForRole = (role: SupportedRole): boolean =>
  isAdmin(knownRole(role));

export const canExportAuditDataForRole = (role: SupportedRole): boolean =>
  canDoAction(knownRole(role), ACTIONS.EXPORT_EXCEL) ||
  canDoAction(knownRole(role), ACTIONS.EXPORT_PDF);

export const getRoleDisplayLabel = (role?: UserRole): string => getRoleDisplayName(role);

/**
 * Functions telemetry is strictly admin-only: it can carry error messages, request context and
 * external service failure signatures, operational detail that non-admins must not see.
 */
export const canAccessFunctionsTelemetryView = (role: SupportedRole): boolean =>
  isAdmin(knownRole(role));

/**
 * An admin view that renders while the role is still loading: only a role known not to be admin
 * is turned away (role management and reminders).
 */
export const mayBeAdminRole = (role: SupportedRole): boolean =>
  role === undefined || isAdminAppRole(role);

/** The ward's own tools: the administrator and hospital nursing. */
const isAdminOrHospitalNurse = (role: SupportedRole): boolean =>
  isAdmin(knownRole(role)) || role === 'nurse_hospital';

/** The balance read from Eloísa is kept by whoever may write the census. */
export const canSaveFluidBalance = (role: SupportedRole): boolean => isAdminOrHospitalNurse(role);

export const canUseBookmarks = (role: SupportedRole): boolean => isAdminOrHospitalNurse(role);

/**
 * A personal signature and stamp go on the requests and documents a prescriber signs. Nursing
 * profiles do not sign them, so they get no signature option in their account or documents.
 */
export const canUsePersonalSignature = (role: SupportedRole): boolean => role !== 'nurse_hospital';

export const canReportSystemHealth = (role: SupportedRole): boolean => isAdminOrHospitalNurse(role);

export const canConnectNursingHandoff = (role: SupportedRole): boolean =>
  isAdminOrHospitalNurse(role);

/** Day actions (bookmarks, PDF, handoff) are hidden only from the read-only guest. */
export const canUseDayActions = (role: SupportedRole): boolean => role !== 'viewer';

export const canPublishSpecialtyDecision = (role: SupportedRole): boolean =>
  isAdmin(knownRole(role));

export const canSetArbitraryAdmissionDate = (role: SupportedRole): boolean =>
  isAdmin(knownRole(role));

export const canManageFugaNotification = (role: SupportedRole): boolean => isAdmin(knownRole(role));

/** The local error log of every person on this browser, not only one's own. */
export const canReadAllLocalDiagnostics = (role: SupportedRole): boolean =>
  isAdmin(knownRole(role));
